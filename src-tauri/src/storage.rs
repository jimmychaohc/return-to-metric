use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
// Mirror the public JSON status names rather than shortening their meaning.
#[allow(clippy::enum_variant_names)]
pub enum Status {
    NotInOffice,
    InOffice,
    PlanNotInOffice,
}
#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "kebab-case")]
#[allow(clippy::enum_variant_names)]
enum LegacyStatus {
    NotInOffice,
    InOffice,
    PlanInOffice,
    PlanNotInOffice,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyDay {
    day: u8,
    status: LegacyStatus,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyMonth {
    month: u8,
    days: Vec<LegacyDay>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct DayRecord {
    pub day: u8,
    pub status: Status,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct MonthRecord {
    pub month: u8,
    pub days: Vec<DayRecord>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct YearFile {
    version: u8,
    months: Vec<MonthRecord>,
}
impl YearFile {
    fn new(months: Vec<MonthRecord>) -> Self {
        Self { version: 2, months }
    }
}
#[derive(Debug, Serialize)]
pub struct YearData {
    pub year: i32,
    pub months: Vec<MonthRecord>,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub window_weeks: u32,
    pub dropped_weeks: u32,
    pub expected_days: f64,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            window_weeks: 12,
            dropped_weeks: 4,
            expected_days: 3.0,
        }
    }
}
impl Policy {
    fn validate(&self) -> Result<(), String> {
        if self.window_weeks == 0 || self.dropped_weeks >= self.window_weeks {
            return Err(
                "Rolling window must be positive, with 0 <= dropped weeks < window weeks.".into(),
            );
        }
        if !self.expected_days.is_finite() || !(0.0..=7.0).contains(&self.expected_days) {
            return Err("Expected office days must be a finite number between 0 and 7.".into());
        }
        Ok(())
    }
}
#[derive(Serialize)]
pub struct Bootstrap {
    pub directory: String,
    pub policy: Policy,
    #[serde(rename = "isIos")]
    pub is_ios: bool,
}
pub struct Storage {
    directory: PathBuf,
}
impl Storage {
    pub fn new(directory: PathBuf) -> Self {
        Self { directory }
    }

    pub fn bootstrap(&self) -> Result<Bootstrap, String> {
        fs::create_dir_all(&self.directory)
            .map_err(|error| file_error("create data directory", &self.directory, error))?;
        let path = self.directory.join("settings.json");
        let policy = self.load_policy()?;
        if !path.exists() {
            atomic_json(&path, &policy)?;
        }
        Ok(Bootstrap {
            directory: self.directory.to_string_lossy().into_owned(),
            policy,
            is_ios: cfg!(target_os = "ios"),
        })
    }
    fn year_path(&self, year: i32) -> Result<PathBuf, String> {
        if !(1..=9999).contains(&year) {
            return Err("Attendance year must be between 1 and 9999.".into());
        }
        Ok(self.directory.join(format!("{year}.json")))
    }
    pub fn load_year(&self, year: i32) -> Result<Vec<MonthRecord>, String> {
        let path = self.year_path(year)?;
        let source = match fs::read(&path) {
            Ok(source) => source,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(empty_year()),
            Err(error) => return Err(file_error("read", &path, error)),
        };
        let parsed: serde_json::Value =
            serde_json::from_slice(&source).map_err(|error| invalid_file(&path, error))?;
        if parsed.is_array() {
            let legacy: Vec<LegacyMonth> =
                serde_json::from_value(parsed).map_err(|error| invalid_file(&path, error))?;
            let months =
                migrate_legacy(year, legacy).map_err(|error| invalid_file(&path, error))?;
            preserve_legacy(
                &self.directory.join(format!("{year}.legacy-v1.json")),
                &source,
            )?;
            atomic_json(&path, &YearFile::new(months.clone()))?;
            Ok(months)
        } else {
            let data: YearFile =
                serde_json::from_value(parsed).map_err(|error| invalid_file(&path, error))?;
            if data.version != 2 {
                return Err(invalid_file(
                    &path,
                    format!("Unsupported attendance version {}.", data.version),
                ));
            }
            validate_year(year, &data.months).map_err(|error| invalid_file(&path, error))?;
            Ok(data.months)
        }
    }
    pub fn set_day(&self, year: i32, month: u8, day: u8, status: Status) -> Result<(), String> {
        let path = self.year_path(year)?;
        validate_date(year, month, day)?;
        // Re-read under the application's mutex to preserve every other date.
        let mut months = self.load_year(year)?;
        let current = months
            .iter()
            .find(|record| record.month == month)
            .and_then(|record| record.days.iter().find(|record| record.day == day))
            .map_or(default_status(year, month, day), |record| record.status);
        if current == status {
            return Ok(());
        }
        for month in 1..=12 {
            if !months.iter().any(|record| record.month == month) {
                months.push(MonthRecord {
                    month,
                    days: vec![],
                });
            }
        }
        let record = months
            .iter_mut()
            .find(|record| record.month == month)
            .unwrap();
        record.days.retain(|record| record.day != day);
        if status != default_status(year, month, day) {
            record.days.push(DayRecord { day, status });
        }
        record.days.sort_by_key(|record| record.day);
        months.sort_by_key(|record| record.month);
        atomic_json(&path, &YearFile::new(months))
    }
    fn load_policy(&self) -> Result<Policy, String> {
        let path = self.directory.join("settings.json");
        let policy: Policy = read_json(&path)?.unwrap_or_default();
        policy.validate().map_err(|error| {
            format!("Invalid settings file {}: {error} The file has not been changed. Repair it or move it aside, then retry.", path.display())
        })?;
        Ok(policy)
    }
    pub fn save_policy(&self, policy: &Policy) -> Result<(), String> {
        policy.validate()?;
        self.load_policy()?;
        atomic_json(&self.directory.join("settings.json"), policy)
    }
}
fn empty_year() -> Vec<MonthRecord> {
    (1..=12)
        .map(|month| MonthRecord {
            month,
            days: vec![],
        })
        .collect()
}
fn days_in_month(year: i32, month: u8) -> Option<u8> {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => Some(31),
        4 | 6 | 9 | 11 => Some(30),
        2 => Some(if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) {
            29
        } else {
            28
        }),
        _ => None,
    }
}
fn validate_date(year: i32, month: u8, day: u8) -> Result<(), String> {
    if !(1..=9999).contains(&year)
        || day == 0
        || days_in_month(year, month).map_or(true, |last| day > last)
    {
        return Err(format!("Invalid calendar date: {year}-{month}-{day}."));
    }
    Ok(())
}
fn validate_year(year: i32, months: &[MonthRecord]) -> Result<(), String> {
    let mut seen_months = HashSet::new();
    for month in months {
        if days_in_month(year, month.month).is_none() || !seen_months.insert(month.month) {
            return Err(format!("Invalid or duplicate month: {}.", month.month));
        }
        let mut seen_days = HashSet::new();
        for day in &month.days {
            validate_date(year, month.month, day.day)?;
            if !seen_days.insert(day.day) {
                return Err(format!(
                    "Duplicate day {} in month {}.",
                    day.day, month.month
                ));
            }
            if day.status == default_status(year, month.month, day.day) {
                return Err(format!(
                    "Day {} in month {} repeats its date default; omit default entries.",
                    day.day, month.month
                ));
            }
        }
    }
    Ok(())
}
fn default_status(year: i32, month: u8, day: u8) -> Status {
    let offsets = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4];
    let y = year - i32::from(month < 3);
    let weekday =
        (y + y / 4 - y / 100 + y / 400 + offsets[usize::from(month - 1)] + i32::from(day)) % 7;
    if weekday == 0 || weekday == 6 {
        Status::NotInOffice
    } else {
        Status::InOffice
    }
}
fn migrate_legacy(year: i32, legacy: Vec<LegacyMonth>) -> Result<Vec<MonthRecord>, String> {
    let mut months = empty_year();
    let mut seen_months = HashSet::new();
    for month in legacy {
        if days_in_month(year, month.month).is_none() || !seen_months.insert(month.month) {
            return Err(format!(
                "Invalid or duplicate legacy month: {}.",
                month.month
            ));
        }
        let mut seen_days = HashSet::new();
        for day in month.days {
            validate_date(year, month.month, day.day)?;
            if !seen_days.insert(day.day) {
                return Err(format!(
                    "Duplicate legacy day {} in month {}.",
                    day.day, month.month
                ));
            }
            let status = match day.status {
                LegacyStatus::InOffice | LegacyStatus::PlanInOffice => Status::InOffice,
                LegacyStatus::PlanNotInOffice => Status::PlanNotInOffice,
                LegacyStatus::NotInOffice => Status::NotInOffice,
            };
            if status != default_status(year, month.month, day.day) {
                months[usize::from(month.month - 1)].days.push(DayRecord {
                    day: day.day,
                    status,
                });
            }
        }
    }
    for month in &mut months {
        month.days.sort_by_key(|day| day.day);
    }
    Ok(months)
}
fn invalid_file(path: &Path, error: impl std::fmt::Display) -> String {
    format!("Invalid attendance file {}: {error} The file has not been changed. Repair it or move it aside, then retry.", path.display())
}
fn preserve_legacy(path: &Path, source: &[u8]) -> Result<(), String> {
    // A successful backup is immutable. A mismatching backup must never be replaced.
    match fs::read(path) {
        Ok(existing) if existing == source => return Ok(()),
        Ok(_) => {
            return Err(format!(
                "Legacy backup {} differs from the source. Preserve both files and resolve this conflict before retrying; neither has been changed.",
                path.display()
            ));
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(file_error("read legacy backup", path, error)),
    }
    let parent = path
        .parent()
        .ok_or("Legacy backup has no parent directory.")?;
    let mut temporary = NamedTempFile::new_in(parent)
        .map_err(|error| file_error("create legacy backup", path, error))?;
    temporary
        .write_all(source)
        .map_err(|error| file_error("write legacy backup", path, error))?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| file_error("flush legacy backup", path, error))?;
    temporary.persist_noclobber(path).map_err(|error| {
        file_error(
            "preserve legacy backup without replacing it",
            path,
            error.error,
        )
    })?;
    Ok(())
}
fn read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(file_error("read", path, error)),
    };
    serde_json::from_reader(file).map(Some).map_err(|error| {
        format!("Could not parse {}: {error}. The file has not been changed. Repair it or move it aside, then retry.", path.display())
    })
}
fn atomic_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or("The storage path has no parent directory.")?;
    let mut temporary = NamedTempFile::new_in(parent)
        .map_err(|error| file_error("create temporary file beside", path, error))?;
    serde_json::to_writer_pretty(temporary.as_file_mut(), value).map_err(|error| {
        format!(
            "Could not encode {}: {error}. Nothing was saved.",
            path.display()
        )
    })?;
    temporary
        .write_all(b"\n")
        .map_err(|error| file_error("write", path, error))?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| file_error("flush", path, error))?;
    temporary
        .persist(path)
        .map_err(|error| file_error("replace atomically", path, error.error))?;
    Ok(())
}
fn file_error(action: &str, path: &Path, error: impl std::fmt::Display) -> String {
    let guidance = if cfg!(target_os = "ios") {
        "The files remain inside this app's private storage; no fallback directory is used."
    } else {
        "Move the application and its JSON files to a writable folder if needed; no fallback directory is used."
    };
    format!("Could not {action} {}: {error}. Check file/directory permissions and free disk space. {guidance}", path.display())
}
#[cfg(not(target_os = "ios"))]
fn directory_for_executable(executable: &Path, macos: bool) -> Result<PathBuf, String> {
    if macos {
        if let Some(bundle) = executable
            .ancestors()
            .find(|path| path.extension().is_some_and(|extension| extension == "app"))
        {
            return bundle
                .parent()
                .map(Path::to_path_buf)
                .ok_or("Application bundle has no parent directory.".into());
        }
    }
    executable
        .parent()
        .map(Path::to_path_buf)
        .ok_or("Application executable has no parent directory.".into())
}
#[cfg(not(target_os = "ios"))]
pub fn application_directory() -> Result<PathBuf, String> {
    if cfg!(debug_assertions) {
        return Ok(Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .ok_or("Development project has no parent directory.")?
            .join("attendance-data"));
    }
    let executable = std::env::current_exe()
        .map_err(|error| format!("Could not locate the application executable: {error}"))?;
    directory_for_executable(&executable, cfg!(target_os = "macos"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (tempfile::TempDir, Storage) {
        let directory = tempfile::tempdir().unwrap();
        let storage = Storage::new(directory.path().to_path_buf());
        (directory, storage)
    }
    #[test]
    fn defaults_and_policy_validation() {
        let policy = Policy::default();
        assert_eq!(
            (
                policy.window_weeks,
                policy.dropped_weeks,
                policy.expected_days
            ),
            (12, 4, 3.0)
        );
        assert!(policy.validate().is_ok());
        for (window, dropped) in [(0, 0), (12, 12), (4, 5)] {
            assert!(Policy {
                window_weeks: window,
                dropped_weeks: dropped,
                expected_days: 3.0
            }
            .validate()
            .is_err());
        }
        for expected_days in [-1.0, 8.0, f64::NAN, f64::INFINITY] {
            assert!(Policy {
                expected_days,
                ..policy.clone()
            }
            .validate()
            .is_err());
        }
        assert!(Policy {
            window_weeks: 1,
            dropped_weeks: 0,
            expected_days: 0.0
        }
        .validate()
        .is_ok());
    }
    #[test]
    fn exceptions_round_trip_preserve_other_dates_and_reset_omits_defaults() {
        let (directory, storage) = fixture();
        for (month, day, status) in [
            (1, 1, Status::NotInOffice),
            (12, 31, Status::NotInOffice),
            (2, 29, Status::PlanNotInOffice),
        ] {
            storage.set_day(2024, month, day, status).unwrap();
        }
        storage.set_day(2023, 12, 31, Status::InOffice).unwrap();
        storage.set_day(2024, 1, 1, Status::InOffice).unwrap();
        let restarted = Storage::new(directory.path().to_path_buf());
        let months = restarted.load_year(2024).unwrap();
        assert!(months[0].days.is_empty());
        assert_eq!(
            months[1].days,
            vec![DayRecord {
                day: 29,
                status: Status::PlanNotInOffice
            }]
        );
        assert_eq!(
            months[11].days,
            vec![DayRecord {
                day: 31,
                status: Status::NotInOffice
            }]
        );
        assert_eq!(restarted.load_year(2023).unwrap()[11].days.len(), 1);
        let file: YearFile = read_json(&directory.path().join("2024.json"))
            .unwrap()
            .unwrap();
        assert_eq!(file.version, 2);
    }
    #[test]
    fn missing_files_are_empty_but_malformed_files_are_never_replaced() {
        let (directory, storage) = fixture();
        assert!(storage
            .load_year(2026)
            .unwrap()
            .iter()
            .all(|month| month.days.is_empty()));
        let path = directory.path().join("2026.json");
        for bad in [
            "broken json",
            r#"[{"month":1,"days":[{"day":1,"status":"unknown"}]}]"#,
            r#"[{"month":2,"days":[{"day":29,"status":"in-office"}]}]"#,
            r#"[{"month":1,"days":[]},{"month":1,"days":[]}]"#,
            r#"[{"month":1,"days":[{"day":1,"status":"in-office"},{"day":1,"status":"in-office"}]}]"#,
            r#"[{"month":13,"days":[]}]"#,
            r#"[{"month":1,"days":[],"unexpected":true}]"#,
            r#"{"version":1,"months":[]}"#,
            r#"{"version":3,"months":[]}"#,
            r#"{"version":2,"months":[{"month":1,"days":[{"day":1,"status":"plan-in-office"}]}]}"#,
            r#"{"version":2,"months":[{"month":1,"days":[{"day":1,"status":"in-office"}]}]}"#,
            r#"{"version":2,"months":[{"month":1,"days":[{"day":3,"status":"not-in-office"}]}]}"#,
            r#"{"months":[]}"#,
        ] {
            fs::write(&path, bad).unwrap();
            assert!(storage.load_year(2026).is_err(), "{bad}");
            assert!(
                storage.set_day(2026, 1, 2, Status::InOffice).is_err(),
                "{bad}"
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), bad);
            assert!(!directory.path().join("2026.legacy-v1.json").exists());
        }
    }
    #[test]
    fn leap_years_and_invalid_dates() {
        let (_directory, storage) = fixture();
        assert!(storage.set_day(2000, 2, 29, Status::NotInOffice).is_ok());
        for (year, month, day) in [
            (1900, 2, 29),
            (2026, 4, 31),
            (2026, 0, 1),
            (2026, 1, 0),
            (0, 1, 1),
            (10000, 1, 1),
        ] {
            assert!(storage.set_day(year, month, day, Status::InOffice).is_err());
        }
    }
    #[test]
    fn policy_round_trip_and_corruption_protection() {
        let (directory, storage) = fixture();
        assert_eq!(storage.bootstrap().unwrap().policy, Policy::default());
        let policy = Policy {
            window_weeks: 8,
            dropped_weeks: 2,
            expected_days: 2.5,
        };
        storage.save_policy(&policy).unwrap();
        assert_eq!(storage.bootstrap().unwrap().policy, policy);
        let path = directory.path().join("settings.json");
        fs::write(
            &path,
            r#"{"windowWeeks":0,"droppedWeeks":0,"expectedDays":3}"#,
        )
        .unwrap();
        let original = fs::read(&path).unwrap();
        assert!(storage.save_policy(&Policy::default()).is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        fs::write(&path, "{invalid").unwrap();
        assert!(storage.bootstrap().is_err());
        assert!(storage.save_policy(&Policy::default()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{invalid");
    }
    #[test]
    fn write_failure_is_visible_and_existing_file_survives() {
        let (directory, storage) = fixture();
        fs::create_dir(directory.path().join("2026.json")).unwrap();
        let error = storage.set_day(2026, 1, 1, Status::InOffice).unwrap_err();
        assert!(error.contains("2026.json"));
        assert!(directory.path().join("2026.json").is_dir());
        let blocked = directory.path().join("blocked");
        fs::write(&blocked, "not a directory").unwrap();
        assert!(atomic_json(&blocked.join("2026.json"), &empty_year())
            .unwrap_err()
            .contains("permissions"));
        assert_eq!(fs::read_to_string(blocked).unwrap(), "not a directory");
    }
    #[cfg(unix)]
    #[test]
    fn read_only_directory_does_not_replace_valid_source_or_leave_temporary_files() {
        use std::os::unix::fs::PermissionsExt;
        let (directory, storage) = fixture();
        storage.set_day(2026, 1, 1, Status::NotInOffice).unwrap();
        let path = directory.path().join("2026.json");
        let original = fs::read(&path).unwrap();
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o500)).unwrap();
        let result = storage.set_day(2026, 1, 2, Status::PlanNotInOffice);
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
        assert!(result.unwrap_err().contains("permissions"));
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }
    #[test]
    fn sparse_months_are_preserved_and_normalized_without_changing_other_dates() {
        let (directory, storage) = fixture();
        fs::write(
            directory.path().join("2026.json"),
            r#"{"version":2,"months":[{"month":12,"days":[{"day":31,"status":"plan-not-in-office"}]}]}"#,
        )
        .unwrap();
        storage.set_day(2026, 1, 1, Status::NotInOffice).unwrap();
        let months = storage.load_year(2026).unwrap();
        assert_eq!(months.len(), 12);
        assert_eq!(months[0].days[0].status, Status::NotInOffice);
        assert_eq!(months[11].days[0].day, 31);
        assert_eq!(months[11].days[0].status, Status::PlanNotInOffice);
    }
    #[test]
    fn reapplying_states_is_idempotent_and_reset_omits_the_day() {
        let (directory, storage) = fixture();
        storage.set_day(2026, 1, 1, Status::InOffice).unwrap();
        assert!(!directory.path().join("2026.json").exists());
        for status in [Status::NotInOffice, Status::PlanNotInOffice] {
            storage.set_day(2026, 1, 1, status).unwrap();
            let first = fs::read(directory.path().join("2026.json")).unwrap();
            storage.set_day(2026, 1, 1, status).unwrap();
            assert_eq!(fs::read(directory.path().join("2026.json")).unwrap(), first);
            assert_eq!(storage.load_year(2026).unwrap()[0].days[0].status, status);
        }
        storage.set_day(2026, 1, 1, Status::InOffice).unwrap();
        assert!(storage.load_year(2026).unwrap()[0].days.is_empty());
        assert!(!fs::read_to_string(directory.path().join("2026.json"))
            .unwrap()
            .contains("\"status\""));
    }
    #[cfg(unix)]
    #[test]
    fn same_state_skips_writing_even_in_a_read_only_directory() {
        use std::os::unix::fs::PermissionsExt;
        let (directory, storage) = fixture();
        storage.set_day(2026, 1, 1, Status::NotInOffice).unwrap();
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o500)).unwrap();
        let result = storage.set_day(2026, 1, 1, Status::NotInOffice);
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
        assert!(result.is_ok());
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }
    #[test]
    fn serialized_rapid_writes_do_not_lose_days() {
        use std::sync::{Arc, Mutex};
        let (directory, storage) = fixture();
        let shared = Arc::new(Mutex::new(storage));
        let threads: Vec<_> = (1..=31)
            .map(|day| {
                let shared = Arc::clone(&shared);
                std::thread::spawn(move || {
                    shared
                        .lock()
                        .unwrap()
                        .set_day(2026, 1, day, Status::PlanNotInOffice)
                        .unwrap()
                })
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
        assert_eq!(
            Storage::new(directory.path().to_path_buf())
                .load_year(2026)
                .unwrap()[0]
                .days
                .len(),
            31
        );
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }
    #[test]
    fn application_adjacent_directory_resolution() {
        assert_eq!(
            directory_for_executable(
                Path::new("/Applications/Return to Metric.app/Contents/MacOS/return-to-metric"),
                true
            )
            .unwrap(),
            PathBuf::from("/Applications")
        );
        assert_eq!(
            directory_for_executable(Path::new("/home/user/return-to-metric"), false).unwrap(),
            PathBuf::from("/home/user")
        );
        assert_eq!(
            directory_for_executable(Path::new("/home/user/return-to-metric"), true).unwrap(),
            PathBuf::from("/home/user")
        );
    }
    #[test]
    fn historical_and_future_defaults_follow_gregorian_weekdays() {
        for (year, month, day, expected) in [
            (1, 1, 1, Status::InOffice),
            (1900, 2, 28, Status::InOffice),
            (2000, 2, 29, Status::InOffice),
            (2026, 1, 2, Status::InOffice),
            (2026, 1, 3, Status::NotInOffice),
            (2026, 1, 4, Status::NotInOffice),
            (2040, 1, 1, Status::NotInOffice),
        ] {
            assert_eq!(
                default_status(year, month, day),
                expected,
                "{year}-{month}-{day}"
            );
        }
    }
    #[test]
    fn weekend_white_and_orange_overrides_round_trip_and_reset_removes_exception() {
        let (directory, storage) = fixture();
        storage.set_day(2026, 1, 3, Status::InOffice).unwrap();
        storage
            .set_day(2026, 1, 4, Status::PlanNotInOffice)
            .unwrap();
        let restarted = Storage::new(directory.path().to_path_buf());
        assert_eq!(
            restarted.load_year(2026).unwrap()[0].days,
            vec![
                DayRecord {
                    day: 3,
                    status: Status::InOffice
                },
                DayRecord {
                    day: 4,
                    status: Status::PlanNotInOffice
                },
            ]
        );
        restarted.set_day(2026, 1, 3, Status::NotInOffice).unwrap();
        restarted.set_day(2026, 1, 4, Status::NotInOffice).unwrap();
        assert!(restarted.load_year(2026).unwrap()[0].days.is_empty());
    }
    #[test]
    fn legacy_migration_maps_all_explicit_states_preserves_exact_source_and_is_idempotent() {
        let (directory, storage) = fixture();
        let path = directory.path().join("2026.json");
        let backup = directory.path().join("2026.legacy-v1.json");
        let source = br#"[
          {"month":1,"days":[
            {"day":1,"status":"in-office"},
            {"day":2,"status":"plan-in-office"},
            {"day":3,"status":"in-office"},
            {"day":4,"status":"plan-in-office"},
            {"day":5,"status":"plan-not-in-office"},
            {"day":6,"status":"not-in-office"}
          ]}
        ]
        "#;
        fs::write(&path, source).unwrap();
        let months = storage.load_year(2026).unwrap();
        assert_eq!(
            months[0].days,
            vec![
                DayRecord {
                    day: 3,
                    status: Status::InOffice
                },
                DayRecord {
                    day: 4,
                    status: Status::InOffice
                },
                DayRecord {
                    day: 5,
                    status: Status::PlanNotInOffice
                },
                DayRecord {
                    day: 6,
                    status: Status::NotInOffice
                },
            ]
        );
        assert_eq!(fs::read(&backup).unwrap(), source);
        let migrated = fs::read(&path).unwrap();
        assert_eq!(read_json::<YearFile>(&path).unwrap().unwrap().version, 2);
        for _ in 0..3 {
            assert_eq!(storage.load_year(2026).unwrap(), months);
            assert_eq!(fs::read(&path).unwrap(), migrated);
            assert_eq!(fs::read(&backup).unwrap(), source);
        }
        storage.set_day(2026, 1, 6, Status::InOffice).unwrap();
        assert_eq!(fs::read(&backup).unwrap(), source);
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 2);
    }
    #[test]
    fn matching_backup_allows_interrupted_migration_to_retry_but_conflicting_backup_blocks_it() {
        let (directory, storage) = fixture();
        let path = directory.path().join("2026.json");
        let backup = directory.path().join("2026.legacy-v1.json");
        let source = r#"[{"month":1,"days":[{"day":3,"status":"plan-in-office"}]}]"#;
        fs::write(&path, source).unwrap();
        fs::write(&backup, "another source").unwrap();
        assert!(storage.load_year(2026).unwrap_err().contains("differs"));
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
        assert_eq!(fs::read_to_string(&backup).unwrap(), "another source");
        fs::write(&backup, source).unwrap();
        assert_eq!(
            storage.load_year(2026).unwrap()[0].days[0].status,
            Status::InOffice
        );
        assert_eq!(fs::read_to_string(&backup).unwrap(), source);
    }
    #[cfg(unix)]
    #[test]
    fn migration_failure_preserves_original_and_successful_backup() {
        use std::os::unix::fs::PermissionsExt;
        let (directory, storage) = fixture();
        let path = directory.path().join("2026.json");
        let backup = directory.path().join("2026.legacy-v1.json");
        let source = r#"[{"month":1,"days":[{"day":3,"status":"plan-in-office"}]}]"#;
        fs::write(&path, source).unwrap();
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o500)).unwrap();
        let failed_backup = storage.load_year(2026);
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
        assert!(failed_backup.unwrap_err().contains("permissions"));
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
        assert!(!backup.exists());
        preserve_legacy(&backup, source.as_bytes()).unwrap();
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o500)).unwrap();
        let failed_replace = storage.load_year(2026);
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
        assert!(failed_replace.unwrap_err().contains("permissions"));
        assert_eq!(fs::read_to_string(&path).unwrap(), source);
        assert_eq!(fs::read_to_string(&backup).unwrap(), source);
        assert!(storage.load_year(2026).is_ok());
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 2);
    }
    #[test]
    fn rapid_changes_during_legacy_migration_preserve_records_and_a_single_backup() {
        use std::sync::{Arc, Mutex};
        let (directory, storage) = fixture();
        let source = r#"[{"month":12,"days":[{"day":31,"status":"plan-not-in-office"}]}]"#;
        fs::write(directory.path().join("2026.json"), source).unwrap();
        let shared = Arc::new(Mutex::new(storage));
        let threads: Vec<_> = (1..=7)
            .map(|day| {
                let shared = Arc::clone(&shared);
                std::thread::spawn(move || {
                    shared
                        .lock()
                        .unwrap()
                        .set_day(2026, 1, day, Status::PlanNotInOffice)
                        .unwrap();
                })
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
        let months = shared.lock().unwrap().load_year(2026).unwrap();
        assert_eq!(months[0].days.len(), 7);
        assert_eq!(months[11].days[0].status, Status::PlanNotInOffice);
        assert_eq!(
            fs::read_to_string(directory.path().join("2026.legacy-v1.json")).unwrap(),
            source
        );
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 2);
    }
}
