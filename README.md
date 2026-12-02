# Return to Metric

A local-first Tauri 2 desktop and iOS calendar for tracking office attendance. The frontend is plain TypeScript, CSS, and Vite; Rust owns all filesystem access. No account, network service, iCloud integration, or localStorage is required.

## Calendar and policy

The calendar scrolls continuously in both directions through complete Sunday–Saturday weeks. The year heading follows the **Sunday of the topmost visible week**, including weeks that cross New Year. Weekday headings stay fixed, and the left gutter labels a month only when that row contains the month's first day. **Today** returns to the current week. Dates are local calendar dates, not UTC timestamps.

The calendar automatically fits the desktop window; it is the sole scrolling area, and its scrollbar is hidden. Use a mouse wheel, trackpad, or focus the calendar and use arrow/Page Up/Page Down keys. Policy controls and both footers remain visible when the window resizes (minimum desktop window: 780 × 700). There is no draggable divider.

On iOS, rendered-window handoffs wait until all fingers leave the calendar, including when a history read finishes mid-drag. Acknowledged-save redraws also wait for release, so removing the touched date cannot cut a finger-down drag short. A handoff still ends any remaining momentum animation before repositioning the bounded rows; it does not preserve continuous inertia across handoffs. This prevents WebKit from replaying an obsolete offset and cascading into distant years. The visible week and fractional row offset stay anchored; the next swipe continues normally.

Only a bounded neighborhood of weeks is rendered: at least 64 rows, or the visible row count plus 48 overscan rows on taller windows. Scrolling near either edge loads all newly needed years and shifts that window, preserving the same visible week and pixel offset. Reads that finish after direction changes or **Today** are re-planned/discarded rather than moving the viewport to an old location. Failed history loads leave the existing window intact with an explicit retry. Saved attendance remains cached across rendered-window changes; pending saves and reads use the same serialized queue. Calendar/date support remains years 1–9999 with full rolling history; reaching those bounds reports an error rather than fabricating missing history.

Choose one of the three checkbox-style state options above the calendar. They are a mutually exclusive, keyboard-operable radio group, with **In office** selected initially. Left-click/tap a date, or activate its button with Enter or Space, to apply that selected state (iOS also supports tap-again reset, described below):

| State | Muted color | Counts toward office attendance |
| --- | --- | --- |
| In office | White/uncolored | Yes (including explicit weekends) |
| Plan to not be in office | Muted orange | No |
| Not in office | Muted red | No |

**Every Monday–Friday defaults to white/In office; every Saturday–Sunday defaults to red/Not in office. These defaults apply to all dates, past and future**, including years with no attendance file. Historical statistics intentionally change: an omitted historical weekday now counts as attendance. White weekend overrides count too; orange never counts.

On desktop, right-click a date to restore its **weekday/weekend default**, regardless of the selected option; the date's context menu is suppressed and its stored exception is removed. Enable **Restore defaults**, then tap/click dates to reset them explicitly on either platform. Its pressed appearance indicates reset mode; select any state (even the already-checked option) or press Restore defaults again to finish resetting. Repeatedly applying the current state on desktop is a no-op, not a cycle or a redundant disk write. Arrow keys change the focused state selector's option using native radio-group behavior.

On phones, the same seven-day calendar fits without horizontal or outer scrolling, uses short weekday headings, respects safe areas, and keeps its header and footers visible. **Policy** expands the settings without navigating away. Portrait/landscape changes retain the visible week. The calendar remains the only scrolling area; no long-press gesture is required to reset a date.

On **iOS only**, the year, Today, three state selectors and Restore button share one compact row, even on narrow phones. `In`, orange `Plan`, and red `Out` retain their full accessible state names. The instruction line is hidden; the month heading is visually empty and the statistics heading is `~`, with accessible names retained.

An iOS date activation applies the selected state if it differs from the date's current effective state; if it already matches, activation restores that date's weekday/weekend default and removes its saved exception. This is a state-based tap/apply/tap/reset toggle, **not a double-tap gesture**: no timing window applies, and changing the selection lets the next tap apply that new state. Selecting the date's default leaves repeated taps at default without disk writes. Enter/Space activation follows the same rule, while Restore mode always resets. There is no app-defined long-press action or timer; holding alone does not reset a date. Ordinary native scrolling does not activate dates. Desktop labels, instruction line, left-click and right-click behavior are unchanged.

Touch activation requires a stationary, uncancelled single-finger gesture without intervening calendar scrolling. Movement beyond 10 CSS pixels, native pointer/touch cancellation, multiple touches, or a redraw invalidates that gesture's subsequent click, even when it targets a replacement row. The next fresh stationary tap works immediately: there is no delay-based suppression. Keyboard/accessibility activation remains available. Hover highlighting is limited to fine pointing devices rather than leaving a touched date looking selected after scrolling.

iOS page zoom is disabled: the native WKWebView scroll view's pinch recognizer is disabled, the iOS viewport is constrained to 1x, and touch actions permit panning rather than pinch/double-tap zoom. Policy inputs use 16px text to avoid automatic focus zoom. No scrolling gestures are cancelled with `touchmove` handlers, and normal calendar taps/panning remain available. This does not disable iOS system accessibility Zoom or change desktop zoom behavior.

For each row, the default rolling window is **12 weeks total: that row plus its preceding 11 weeks**. Count white/In office days in each Sunday–Saturday week, drop the four lowest counts, sum the remaining eight counts, and divide by eight. Missing records use the date-dependent defaults; a week without exceptions has five office days. The denominator never shrinks to the number of populated weeks. Failed or malformed file loads remain errors, not default-shaped successes.

Policy controls let you change window weeks, lowest weeks dropped, and expected days/week. Window and dropped values must be integers with `window > 0` and `0 <= dropped < window`; targets may be fractional, from 0 to 7. The initial **3-day target is only an editable starting value**, not a claim about your company's policy. Apply commits settings only after all newly required history has loaded.

The right gutter displays one decimal place. Its muted red warning uses the **unrounded** average strictly below the target; equality or above is uncolored. Thus an average of 2.99 can display `3.0` but still warn against a target of 3. Hover a statistic for its unrounded value.

## Development

Install **Node.js 22.12+** (or a newer supported LTS), npm, a current stable Rust toolchain, and the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/).

- macOS: Xcode Command Line Tools (`xcode-select --install`).
- Windows: Microsoft C++ Build Tools and WebView2.
- Linux: the WebKitGTK 4.1/GTK development packages listed in the Tauri prerequisites.

```sh
npm ci
npm run tauri dev
```

`npm run dev` alone serves the frontend but intentionally displays a native-backend error in an ordinary browser; it is not an alternative persistence mode. Development uses port 5173 and fails explicitly if it is occupied.

```sh
npm test
npx playwright install webkit
npm run test:layout
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
npm run tauri build
```

Run the frontend build before standalone release Rust builds so the embedded `dist/` exists. Frontend tests cover calculations, local-date boundaries, queued writes, errors, and DOM interactions. Rust tests exercise real temporary files, validation, preservation, atomic replacement, and concurrent serialized writes.

WebKit layout tests use an explicitly test-only mock of Tauri IPC to check real scrolling, fractional anchoring, year transitions, keyboard scrolling, fixed headers/footers, and resizing. They do not claim browser filesystem support: production still requires the native backend, and the Rust suite verifies actual persistence.

If Finder automation prevents DMG creation on macOS, `npm run tauri build -- --bundles app` still produces a usable `.app` without a disk image. The source icon is `src-tauri/icons/source.svg`; regenerate platform icons with `npm run tauri icon src-tauri/icons/source.svg -- --output src-tauri/icons`.

## Packaging and data location

`npm run tauri build` produces the executable and platform installers in `src-tauri/target/release/bundle/` (on macOS, `.app` under `macos/` and `.dmg` under `dmg/`). Distribution signing/notarization requires your own platform credentials and is not configured. For macOS development builds, ad-hoc signing is sufficient for local use.

**Desktop release storage remains application-adjacent. iOS uses private persistent app storage instead:**

| Application form | Data directory |
| --- | --- |
| macOS `/path/Return to Metric.app` | `/path/` (outside the bundle, not `Contents/MacOS`) |
| Unbundled executable `/path/return-to-metric` | `/path/` |
| Windows executable `C:\path\return-to-metric.exe` | `C:\path\` |
| Linux executable | Directory of the actual executable, not the AppImage file's enclosing folder if it runs from a mounted image |
| Desktop debug/development build | This checkout's `attendance-data/`, independent of `target/` |
| iOS (device or simulator, debug or release) | `<app data container>/Library/Application Support/com.return-to-metric.ios/attendance-data/` |

For Linux application-adjacent writable storage, use the unbundled executable rather than a read-only AppImage mount. Keep the app and JSON files together when moving or upgrading it. On macOS, drag the app off its read-only installer image into a **writable folder** before running it. Gatekeeper may translocate an untrusted downloaded app; approve/move it normally before use and check the displayed path. Application-adjacent storage may also require moving an app out of a protected system install directory. There is **no silent fallback** to another directory.

The footer shows the actual data directory. On first startup, a default `settings.json` is written there. Missing year files mean no exceptions (weekdays in office, weekends absent). Attendance files are created for edited years or migrated when a legacy year is loaded. All years needed by visible complete weeks **and their full rolling history** are loaded, including year crossings and windows longer than a year.

iOS resolves its path through Tauri's native app-data API, never the read-only executable bundle or a cache directory. It uses the same yearly schema, migration backups, policy file and atomic writes as desktop. Files are private, not exposed through Files/file sharing, and do not sync with the Mac app or iCloud. iOS may include app data in normal device backups according to your device settings. **Deleting the iOS app deletes these local JSON files.** Retain the same bundle identifier when upgrading; changing it creates a separate app/container. Back up through Xcode's device-container tools before deleting/re-signing/replacing an installation whose data you need.

## iOS build and sideloading

The generated Xcode project, native entry point, icons and native UI regression test are checked in under `src-tauri/gen/apple/`. iOS-specific configuration is in `src-tauri/tauri.ios.conf.json`; macOS configuration/storage is unchanged. Builds require **full Xcode**, an installed iOS SDK/simulator runtime, stable Rust with mobile targets, Node/npm, CocoaPods and XcodeGen. Command Line Tools alone are insufficient.

```sh
# Per-shell selection: does not change the machine's shared xcode-select setting.
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
brew install cocoapods xcodegen libimobiledevice
npm ci
npm run build
```

If your desktop Rust came from Homebrew without mobile standard libraries, use Homebrew's keg-only Rustup **per shell**, without changing the shared desktop toolchain. The validation build used:

```sh
brew install rustup
export PATH="$(brew --prefix rustup)/bin:$PATH"
export RUSTUP_HOME="$PWD/src-tauri/target/rustup"
export RUSTUP_TOOLCHAIN=stable
rustup toolchain install stable --profile minimal \
  --target aarch64-apple-ios,aarch64-apple-ios-sim
export RUSTC="$(rustup which --toolchain stable rustc)"
export PATH="$(dirname "$RUSTC"):$PATH"
```

Use the matching Rustup `RUSTC` and toolchain `PATH` in **both** terminals below. If a Tauri options process was started with Homebrew Rust or a different environment, stop and restart that process with these exports; changing only the Xcode build terminal leaves the Rust build phase using stale CLI/toolchain options.

Use `npm run tauri ios init -- --skip-targets-install` only if re-initializing the Apple target. Keep the checked-in `project.yml` customizations; `xcodegen generate --spec src-tauri/gen/apple/project.yml` regenerates the Xcode project from them.

For normal simulator development, run `npm run tauri ios dev -- "Your simulator name"`. For a standalone, offline simulator build:

```sh
npm run tauri ios build -- --target aarch64-sim --no-sign --ci
```

On a physical iPhone, **signing and provisioning are your responsibility**. In Xcode, select your own account/team and valid provisioning for the app, or use your own compatible re-signing/sideload workflow. No signing credentials are stored in this repository. Open a production-configured Xcode session with:

```sh
npm run tauri ios build -- --open
```

Keep that CLI process running while building in Xcode: the generated Rust build phase obtains its options from the CLI's local server. Build/archive the `return-to-metric_iOS` scheme, sign/export it for your device, then install with your chosen sideload method. Account/profile restrictions and expiration still apply. No App Store submission is necessary.

**An unsigned device IPA is not directly installable as-is and is not universally accepted by sideload tools.** It is an input to a re-signing/provisioning workflow; build and sign from source in Xcode if your tool does not support it. An ARM64 **simulator** `.app` is not an iPhone binary despite sharing the CPU architecture; install it only with `xcrun simctl install <simulator-id> "/path/Return to Metric.app"`. Standalone builds embed the frontend and do not require Vite, a server, or a network connection.

### SDK-detection workaround and native tests

On the validation machine, the Tauri CLI reported “Xcode Simulator SDK 27.2 is not installed” even though full Xcode and `xcrun --sdk iphonesimulator --show-sdk-path` resolved it. Production builds succeeded through a generic Xcode destination while the CLI options server stayed running:

```sh
# Terminal 1: leave running; unsigned simulator validation only.
npm run tauri ios build -- --open --target aarch64-sim --no-sign --ci

# Terminal 2: same DEVELOPER_DIR/Rust environment.
xcodebuild -project src-tauri/gen/apple/return-to-metric.xcodeproj \
  -scheme return-to-metric_iOS -configuration release \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath src-tauri/target/ios-production CODE_SIGNING_ALLOWED=NO build
```

The simulator app is `src-tauri/target/ios-production/Build/Products/release-iphonesimulator/Return to Metric.app`. For an **unsigned device build**, substitute `-sdk iphoneos`, `-destination 'generic/platform=iOS'` and a separate derived-data directory; it still requires your signing/provisioning before device installation.

Run the native UI test on a simulator you own (not an unrelated user's running simulator):

```sh
xcodebuild -project src-tauri/gen/apple/return-to-metric.xcodeproj \
  -scheme return-to-metric_iOS -configuration release \
  -sdk iphonesimulator -destination 'platform=iOS Simulator,id=YOUR_SIMULATOR_ID' \
  -derivedDataPath src-tauri/target/ios-production CODE_SIGNING_ALLOWED=NO test
```

WebKit tests separately exercise real taps and narrow portrait/landscape layout; their IPC mock is test-only. Native simulator execution exercises the actual Rust backend and private storage, not that mock.

## JSON files

Each current `{year}.json` is a **version 2 object containing a `months` array** with explicit one-based month/day numbers. The writer emits all 12 months, ordered, with days ordered ascending. Months without exceptions contain `[]`. The reader also accepts omitted months as having no exceptions.

**Only exceptions to each date's default are stored.** Red/orange weekdays and white/orange weekends are explicit records. White weekdays and red weekends are omitted. Resetting removes the record, so a red weekday absence cannot disappear as an ambiguous missing day.

For example, this sparse valid `2026.json` records a white Saturday override and two weekday absences:

```json
{
  "version": 2,
  "months": [
    {
      "month": 1,
      "days": [
        { "day": 3, "status": "in-office" },
        { "day": 5, "status": "plan-not-in-office" },
        { "day": 6, "status": "not-in-office" }
      ]
    }
  ]
}
```

The only current status strings are `in-office`, `plan-not-in-office`, and `not-in-office`. An unknown version or the removed `plan-in-office` string in a version 2 file is an error, never interpreted as orange absence.

### Legacy migration and recovery

Older year files used a root array with no version. On first load, the app validates the **whole** legacy year and maps explicit records:

| Legacy status | Current meaning |
| --- | --- |
| `in-office` (blue) | White/In office |
| `plan-in-office` (old orange) | White/In office |
| `plan-not-in-office` (old red) | Orange/Plan not in office |
| `not-in-office` (explicit record, if present) | Red/Not in office |

Previously omitted dates receive the new weekday/weekend defaults. Explicit values equal to the new default become omitted exceptions; their original records remain recoverable in the backup. Explicit white weekends and red weekdays are retained as exceptions.

Before atomically replacing `{year}.json` with version 2, the app preserves the **exact original bytes** in `{year}.legacy-v1.json` beside it. Existing backups are never overwritten: an identical backup permits retry after interrupted migration, while a differing backup blocks migration and asks you to preserve/resolve both files. Malformed data is never migrated or replaced. Backup/write permission failures remain visible, leaving the original unchanged. Reloading a migrated year does not migrate again or alter its backup.

Migration is lazy per loaded year, including rolling-window history. Keep backups and `settings.json` with your year files when moving the app. **Do not use the older application on version 2 files**: it does not understand the new schema/defaults. To roll back deliberately, close the app, preserve the current version 2 file elsewhere, then restore the legacy backup under `{year}.json` before using the old app. New exceptions made after migration are not in the legacy backup.

`settings.json` is separate:

```json
{
  "windowWeeks": 12,
  "droppedWeeks": 4,
  "expectedDays": 3.0
}
```

Unknown fields/statuses/versions, duplicate months/days, invalid dates (including non-leap February 29), version 2 entries that repeat the date's default, malformed JSON, and invalid settings are errors. An unreadable or invalid source file is **not overwritten**. Repair it or move it aside and retry loading; restart after externally editing files already loaded in the calendar.

## Save behavior and recovery

Each requested date action captures the selected state and reset mode and joins a serialized frontend queue; changing the selector/reset mode afterward does not alter already queued actions. The iOS toggle compares against the latest acknowledged state **inside that queue**, so rapid taps apply/reset in order instead of using stale pre-save UI. State changes become visible only after Rust acknowledges the save. An unchanged resulting state skips the write. Rust holds a storage mutex, re-reads the complete affected year, changes only that date, writes and flushes a temporary file in the same directory, then atomically replaces the year file. Other months, dates, and years are preserved. Right-click and touch resets omit the day from the saved JSON. Temporary files are automatically cleaned up on a failed write. On desktop, the single-instance plugin focuses the existing window rather than allowing two app processes to race writes; it is not loaded on iOS. Do not externally edit data files while the app is running.

Permission errors, disk-full errors, and corrupted files appear in an actionable banner with their path. Failed changes remain unapplied; dismissing an error does not save or retry the failed click. Correct permissions/free space and activate the date again; for failed startup use **Retry loading**. Desktop window close is prevented while changes are pending. iOS suspension/force-termination cannot be prevented: wait for **All changes saved** before leaving/force-quitting the app. Keep backups of these plain JSON files; atomic replacement prevents partial-file saves but is not a backup or a guarantee against hardware/power failure.
