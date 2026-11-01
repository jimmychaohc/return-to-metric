# Return to Metric

A local-first Tauri 2 desktop calendar for tracking office attendance. The frontend is plain TypeScript, CSS, and Vite; Rust owns all filesystem access. No account, network service, or localStorage is required.

## Calendar and policy

The calendar scrolls continuously in both directions through complete Sunday–Saturday weeks. The year heading follows the **Sunday of the topmost visible week**, including weeks that cross New Year. Weekday headings stay fixed, and the left gutter labels a month only when that row contains the month's first day. **Today** returns to the current week. Dates are local calendar dates, not UTC timestamps.

The calendar automatically fits the desktop window; it is the sole scrolling area, and its scrollbar is hidden. Use a mouse wheel, trackpad, or focus the calendar and use arrow/Page Up/Page Down keys. Policy controls and both footers remain visible when the window resizes (minimum desktop window: 780 × 700). There is no draggable divider.

Only a bounded neighborhood of weeks is rendered: at least 64 rows, or the visible row count plus 48 overscan rows on taller windows. Scrolling near either edge loads all newly needed years and shifts that window, preserving the same visible week and pixel offset. Reads that finish after direction changes or **Today** are re-planned/discarded rather than moving the viewport to an old location. Failed history loads leave the existing window intact with an explicit retry. Saved attendance remains cached across rendered-window changes; pending saves and reads use the same serialized queue. Calendar/date support remains years 1–9999 with full rolling history; reaching those bounds reports an error rather than fabricating missing history.

Choose one of the four checkbox-style state options above the calendar. They are a mutually exclusive, keyboard-operable radio group, with **In office** selected initially. Left-click/tap a date, or activate its button with Enter or Space, to apply that selected state:

| State | Muted color | Counts toward office attendance |
| --- | --- | --- |
| Not in office (default) | Transparent | No |
| In office | Blue | Yes |
| Plan to be in office | Orange | Yes |
| Plan to not be in office | Red | No |

Right-click a date to reset it to **Not in office**, regardless of the selected option; the date's context menu is suppressed. Repeatedly applying the current state is a no-op, not a cycle or a redundant disk write. Arrow keys change the focused state selector's option using native radio-group behavior.

For each row, the default rolling window is **12 weeks total: that row plus its preceding 11 weeks**. Count blue/orange days in each Sunday–Saturday week, drop the four lowest counts, sum the remaining eight counts, and divide by eight. Missing dates and weeks count as zero; the denominator never shrinks to the number of populated weeks.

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

**Release storage is application-adjacent, not OS app-data storage:**

| Application form | Data directory |
| --- | --- |
| macOS `/path/Return to Metric.app` | `/path/` (outside the bundle, not `Contents/MacOS`) |
| Unbundled executable `/path/return-to-metric` | `/path/` |
| Windows executable `C:\path\return-to-metric.exe` | `C:\path\` |
| Linux executable | Directory of the actual executable, not the AppImage file's enclosing folder if it runs from a mounted image |
| Debug/development build | This checkout's `attendance-data/`, independent of `target/` |

For Linux application-adjacent writable storage, use the unbundled executable rather than a read-only AppImage mount. Keep the app and JSON files together when moving or upgrading it. On macOS, drag the app off its read-only installer image into a **writable folder** before running it. Gatekeeper may translocate an untrusted downloaded app; approve/move it normally before use and check the displayed path. Application-adjacent storage may also require moving an app out of a protected system install directory. There is **no silent fallback** to another directory.

The footer shows the actual data directory. On first startup, a default `settings.json` is written there. Attendance files are created only for edited years; missing year files mean empty attendance. All years needed by visible complete weeks **and their full rolling history** are loaded, including year crossings and windows longer than a year.

## JSON files

Each `{year}.json` has a **root array of month objects** with explicit one-based month/day numbers. The writer emits all 12 months, ordered, with days ordered ascending. Empty months contain `[]`. The reader also accepts omitted months as empty. **Transparent days are omitted**, not stored as placeholders.

For example, `2026.json` can initially contain this sparse valid root array:

```json
[
  {
    "month": 1,
    "days": [
      { "day": 5, "status": "in-office" },
      { "day": 6, "status": "plan-in-office" },
      { "day": 7, "status": "plan-not-in-office" }
    ]
  }
]
```

After a save it includes all 12 month objects. The only persisted status strings are `in-office`, `plan-in-office`, and `plan-not-in-office`. Omitted days mean `not-in-office`.

`settings.json` is separate:

```json
{
  "windowWeeks": 12,
  "droppedWeeks": 4,
  "expectedDays": 3.0
}
```

Unknown fields/statuses, duplicate months/days, invalid dates (including non-leap February 29), explicit transparent entries, malformed JSON, and invalid settings are errors. An unreadable or invalid source file is **not overwritten**. Repair it or move it aside and retry loading; restart after externally editing files already loaded in the calendar.

## Save behavior and recovery

Each requested date state joins a serialized frontend queue; changing the selector afterward does not alter already queued actions. State changes become visible only after Rust acknowledges the save. Reapplying an unchanged state skips the write. Rust holds a storage mutex, re-reads the complete affected year, changes only that date, writes and flushes a temporary file in the same directory, then atomically replaces the year file. Other months, dates, and years are preserved. Right-click resets omit the day from the saved JSON. Temporary files are automatically cleaned up on a failed write. The single-instance plugin focuses the existing window rather than allowing two app processes to race writes. Do not externally edit data files while the app is running.

Permission errors, disk-full errors, and corrupted files appear in an actionable banner with their path. Failed changes remain unapplied; dismissing an error does not save or retry the failed click. Correct permissions/free space and activate the date again; for failed startup use **Retry loading**. Window close is prevented while changes are pending; wait for the saving indicator to finish before quitting or force-terminating the app. Keep backups of these plain JSON files; atomic replacement prevents partial-file saves but is not a backup or a guarantee against hardware/power failure.
