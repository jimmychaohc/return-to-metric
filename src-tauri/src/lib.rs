mod storage;

use std::sync::Mutex;
use storage::{Bootstrap, Policy, Status, Storage, YearData};
use tauri::{Manager, State};

struct AppStorage(Mutex<Storage>);

fn with_storage<T>(
    state: State<'_, AppStorage>,
    operation: impl FnOnce(&Storage) -> Result<T, String>,
) -> Result<T, String> {
    let storage = state.0.lock().map_err(|_| {
        "Storage is unavailable after an internal error. Restart the application.".to_string()
    })?;
    operation(&storage)
}

#[tauri::command]
fn bootstrap(state: State<'_, AppStorage>) -> Result<Bootstrap, String> {
    with_storage(state, Storage::bootstrap)
}

#[tauri::command]
fn load_years(years: Vec<i32>, state: State<'_, AppStorage>) -> Result<Vec<YearData>, String> {
    with_storage(state, |storage| {
        years
            .into_iter()
            .map(|year| {
                storage
                    .load_year(year)
                    .map(|months| YearData { year, months })
            })
            .collect()
    })
}

#[tauri::command]
fn set_day(
    year: i32,
    month: u8,
    day: u8,
    status: Status,
    state: State<'_, AppStorage>,
) -> Result<(), String> {
    with_storage(state, |storage| storage.set_day(year, month, day, status))
}

#[tauri::command]
fn save_policy(policy: Policy, state: State<'_, AppStorage>) -> Result<(), String> {
    with_storage(state, |storage| storage.save_policy(&policy))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        if let Some(window) = app.get_webview_window("main") {
            if let Err(error) = window.set_focus() {
                eprintln!("Could not focus the existing calendar window: {error}");
            }
        }
    }));
    builder
        .setup(|app| {
            #[cfg(target_os = "ios")]
            let directory = app.path().app_data_dir()?.join("attendance-data");
            #[cfg(not(target_os = "ios"))]
            let directory = storage::application_directory().map_err(std::io::Error::other)?;
            app.manage(AppStorage(Mutex::new(Storage::new(directory))));
            #[cfg(target_os = "ios")]
            app.get_webview_window("main")
                .ok_or("The calendar webview is unavailable")?
                .with_webview(|webview| unsafe {
                    use objc2::{msg_send, runtime::AnyObject};
                    // Tauri supplies a live WKWebView on the main thread.
                    let view = &*webview.inner().cast::<AnyObject>();
                    let scroll: &AnyObject = msg_send![view, scrollView];
                    let pinch: Option<&AnyObject> = msg_send![scroll, pinchGestureRecognizer];
                    if let Some(pinch) = pinch {
                        let _: () = msg_send![pinch, setEnabled: false];
                    }
                })?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            bootstrap,
            load_years,
            set_day,
            save_policy
        ])
        .run(tauri::generate_context!())
        .expect("Unable to launch Return to Metric");
}
