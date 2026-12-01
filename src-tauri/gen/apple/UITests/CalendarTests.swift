import XCTest

final class CalendarTests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.return-to-metric.ios")
    private let formatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateStyle = .full
        return formatter
    }()

    private func dateButton(_ date: Date) -> XCUIElement {
        app.webViews.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", "\(formatter.string(from: date)):")
        ).firstMatch
    }
    private var restoreDefaults: XCUIElement {
        app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", "Restore defaults")).firstMatch
    }
    private func stateControl(_ name: String) -> XCUIElement {
        app.webViews.descendants(matching: .any)
            .matching(NSPredicate(format: "label == %@", name)).firstMatch
    }

    private func expectStatus(_ status: String, on date: Date) {
        let prefix = "\(formatter.string(from: date)): \(status)."
        let predicate = NSPredicate(format: "label BEGINSWITH %@", prefix)
        expectation(for: predicate, evaluatedWith: dateButton(date))
        waitForExpectations(timeout: 15)
    }

    func testSustainedScrollingDoesNotJumpYearsAtWindowEdges() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        XCTAssertTrue(dateButton(Date()).waitForExistence(timeout: 20))
        let calendar = app.webViews
        let minimumY = calendar.buttons["Today"].frame.maxY + 72
        func firstVisibleDate() -> Date {
            let dates = calendar.buttons.matching(NSPredicate(format: "label CONTAINS 'Activate to'"))
            let count = dates.count
            XCTAssertEqual(count, 64 * 7)
            var low = 0
            var high = count / 7
            while low < high {
                let middle = (low + high) / 2
                if dates.element(boundBy: middle * 7).frame.minY < minimumY {
                    low = middle + 1
                } else {
                    high = middle
                }
            }
            let label = dates.element(boundBy: low * 7).label
            return formatter.date(from: String(label.prefix(while: { $0 != ":" })))!
        }
        let start = calendar.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75))
        let end = calendar.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
        var previous = firstVisibleDate()
        var earliest = previous
        var latest = previous
        for direction in Array(repeating: true, count: 12) + Array(repeating: false, count: 24) + Array(repeating: true, count: 12) {
            if direction { start.press(forDuration: 0.05, thenDragTo: end) }
            else { end.press(forDuration: 0.05, thenDragTo: start) }
            let next = firstVisibleDate()
            let days = Calendar.current.dateComponents([.day], from: previous, to: next).day!
            XCTAssertLessThan(abs(days), 100, "Unexpected calendar jump from \(previous) to \(next)")
            XCTAssertGreaterThanOrEqual(direction ? days : -days, -7, "Calendar moved against the gesture")
            earliest = min(earliest, next)
            latest = max(latest, next)
            previous = next
        }
        XCTAssertGreaterThan(Calendar.current.dateComponents([.day], from: earliest, to: latest).day!, 365)
        for _ in 0..<4 {
            start.press(forDuration: 0.05, thenDragTo: end)
            end.press(forDuration: 0.05, thenDragTo: start)
        }
        let afterReversals = firstVisibleDate()
        XCTAssertLessThan(abs(Calendar.current.dateComponents([.day], from: previous, to: afterReversals).day!), 100)
        calendar.buttons["Today"].tap()
        XCTAssertTrue(dateButton(Date()).isHittable)
    }

    func testNativeSavesSurviveRelaunchAndTouchResetRestoresDateDefaults() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let today = Date()
        let weekday = Calendar.current.component(.weekday, from: today)
        let defaultStatus = weekday == 1 || weekday == 7 ? "Not in office" : "In office"
        app.launch()
        XCTAssertTrue(dateButton(today).waitForExistence(timeout: 20))
        restoreDefaults.tap()
        dateButton(today).tap()
        expectStatus(defaultStatus, on: today)

        stateControl("Plan not in office").tap()
        dateButton(today).tap()
        expectStatus("Plan to not be in office", on: today)
        dateButton(today).press(forDuration: 0.8)
        expectStatus(defaultStatus, on: today)
        app.terminate()
        app.launch()
        XCTAssertTrue(dateButton(today).waitForExistence(timeout: 20))
        expectStatus(defaultStatus, on: today)
        stateControl("Plan not in office").tap()
        dateButton(today).tap()
        expectStatus("Plan to not be in office", on: today)
        app.terminate()
        app.launch()
        XCTAssertTrue(dateButton(today).waitForExistence(timeout: 20))
        expectStatus("Plan to not be in office", on: today)

        stateControl("Not in office").tap()
        dateButton(today).tap()
        expectStatus("Not in office", on: today)
        restoreDefaults.tap()
        dateButton(today).tap()
        expectStatus(defaultStatus, on: today)

        let sunday = Calendar.current.date(byAdding: .day, value: 1 - weekday, to: today)!
        stateControl("In office").tap()
        dateButton(sunday).tap()
        expectStatus("In office", on: sunday)
        app.terminate()
        app.launch()
        XCTAssertTrue(dateButton(sunday).waitForExistence(timeout: 20))
        expectStatus("In office", on: sunday)
        restoreDefaults.tap()
        dateButton(sunday).tap()
        expectStatus("Not in office", on: sunday)
    }

    func testCompactToolbarStaysOnOneRowInPortraitAndLandscape() {
        app.launch()
        XCTAssertTrue(dateButton(Date()).waitForExistence(timeout: 20))
        for orientation in [UIDeviceOrientation.portrait, .landscapeLeft] {
            XCUIDevice.shared.orientation = orientation
            // XCTest's application frame can stay portrait while web element coordinates rotate.
            let screenWidth = orientation == .portrait
                ? min(app.frame.width, app.frame.height) : max(app.frame.width, app.frame.height)
            let controls = [app.webViews.buttons["Today"], restoreDefaults,
                            stateControl("In office"),
                            stateControl("Plan not in office"),
                            stateControl("Not in office")]
            for control in controls {
                XCTAssertTrue(control.waitForExistence(timeout: 5))
                XCTAssertLessThanOrEqual(control.frame.maxX, screenWidth)
                XCTAssertGreaterThanOrEqual(control.frame.minX, 0)
                XCTAssertLessThan(control.frame.minY, controls[0].frame.maxY)
                XCTAssertGreaterThan(control.frame.maxY, controls[0].frame.minY)
            }
            XCTAssertFalse(app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Tap/click applies")).firstMatch.exists)
        }
        XCUIDevice.shared.orientation = .portrait
    }
}
