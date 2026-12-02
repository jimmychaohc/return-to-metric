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

    func testHeldDragsAcrossHandoffsDoNotActivateDates() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        XCTAssertTrue(dateButton(Date()).waitForExistence(timeout: 20))
        stateControl("Plan not in office").tap()
        let webview = app.webViews.firstMatch
        let lower = webview.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.85))
        let upper = webview.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.34))
        func anchor() -> (Date, CGFloat, CGFloat) {
            let dates = app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS 'Activate to'"))
            XCTAssertEqual(dates.count, 64 * 7)
            let top = app.webViews.buttons["Today"].frame.maxY + 72
            var low = 0
            var high = 63
            while low < high {
                let middle = (low + high) / 2
                if dates.element(boundBy: middle * 7).frame.minY < top { low = middle + 1 }
                else { high = middle }
            }
            let button = dates.element(boundBy: low * 7)
            let date = formatter.date(from: String(button.label.prefix(while: { $0 != ":" })))!
            return (date, button.frame.minY, dates.element(boundBy: (low + 1) * 7).frame.minY - button.frame.minY)
        }
        var previous = anchor()
        for direction in Array(repeating: true, count: 6) + Array(repeating: false, count: 8) {
            let start = direction ? lower : upper
            let end = direction ? upper : lower
            start.press(forDuration: 0.05, thenDragTo: end, withVelocity: XCUIGestureVelocity(rawValue: 160), thenHoldForDuration: 0.4)
            let exceptions = app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS ': Plan to not be in office.'")).count
            XCTAssertEqual(exceptions, 0)
            let next = anchor()
            let days = Calendar.current.dateComponents([.day], from: previous.0, to: next.0).day!
            let distance = CGFloat(days) / 7 * previous.2 - (next.1 - previous.1)
            let expected = abs(upper.screenPoint.y - lower.screenPoint.y)
            XCTAssertEqual(direction ? distance : -distance, expected, accuracy: 30,
                           "A finger-down drag must not be cut short by a calendar handoff")
            previous = next
        }
    }

    func testFreshTapsImmediatelyAfterDraggingStillApplyAndReset() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        XCTAssertTrue(dateButton(Date()).waitForExistence(timeout: 20))
        stateControl("Plan not in office").tap()
        let webview = app.webViews.firstMatch
        let lower = webview.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.85))
        let upper = webview.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.34))
        let middle = webview.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.55))
        for velocity in [XCUIGestureVelocity(rawValue: 160), .fast] {
            lower.press(forDuration: 0.05, thenDragTo: upper, withVelocity: velocity, thenHoldForDuration: 0)
            middle.tap()
            let plans = app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS ': Plan to not be in office.'"))
            XCTAssertEqual(plans.count, 1)
            middle.tap()
            XCTAssertEqual(plans.count, 0)
        }
    }

    func testPageZoomStaysFixedDuringPinchesDoubleTapsAndPolicyFocus() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        XCTAssertTrue(dateButton(Date()).waitForExistence(timeout: 20))
        let webview = app.webViews.firstMatch
        let height = dateButton(Date()).frame.height
        XCTAssertGreaterThan(height, 40)
        func expectUnscaled() {
            XCTAssertEqual(dateButton(Date()).frame.height, height, accuracy: 1)
            XCTAssertLessThanOrEqual(app.webViews.buttons["Today"].frame.maxX, app.frame.width)
        }
        for orientation in [UIDeviceOrientation.portrait, .landscapeLeft] {
            XCUIDevice.shared.orientation = orientation
            webview.pinch(withScale: 2, velocity: 1)
            expectUnscaled()
            webview.pinch(withScale: 0.5, velocity: -1)
            expectUnscaled()
            app.webViews.staticTexts.matching(NSPredicate(format: "label == %@", String(Calendar.current.component(.year, from: Date())))).firstMatch.doubleTap()
            expectUnscaled()
            let policy = app.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Policy:'")).firstMatch
            policy.tap()
            for label in ["Rolling window in weeks", "Lowest weeks to drop", "Expected office days per week"] {
                let input = app.webViews.textFields[label]
                XCTAssertTrue(input.waitForExistence(timeout: 5))
                input.tap()
                expectUnscaled()
            }
            policy.tap()
            app.webViews.buttons["Today"].tap()
            expectUnscaled()
        }
        XCUIDevice.shared.orientation = .portrait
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
        stateControl("Plan not in office").tap()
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
        XCTAssertEqual(calendar.buttons.matching(NSPredicate(format: "label CONTAINS ': Plan to not be in office.'")).count, 0,
                       "Scrolling must not activate a date")
    }

    func testNativeTapAgainResetsWeekdaysAndWeekendsAndPersistsAcrossRelaunch() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        let today = Date()
        let weekday = Calendar.current.component(.weekday, from: today)
        let sunday = Calendar.current.date(byAdding: .day, value: 1 - weekday, to: today)!
        let monday = Calendar.current.date(byAdding: .day, value: 1, to: sunday)!
        app.launch()
        XCTAssertTrue(dateButton(today).waitForExistence(timeout: 20))
        restoreDefaults.tap()
        dateButton(sunday).tap()
        dateButton(monday).tap()

        for (date, defaultState) in [(sunday, "Not in office"), (monday, "In office")] {
            stateControl("Plan not in office").tap()
            dateButton(date).tap()
            expectStatus("Plan to not be in office", on: date)
            app.terminate()
            app.launch()
            XCTAssertTrue(dateButton(date).waitForExistence(timeout: 20))
            expectStatus("Plan to not be in office", on: date)
            stateControl("Plan not in office").tap()
            dateButton(date).tap()
            expectStatus(defaultState, on: date)
            app.terminate()
            app.launch()
            XCTAssertTrue(dateButton(date).waitForExistence(timeout: 20))
            expectStatus(defaultState, on: date)
        }

        stateControl("Plan not in office").tap()
        dateButton(monday).tap()
        expectStatus("Plan to not be in office", on: monday)
        stateControl("Not in office").tap()
        dateButton(monday).tap()
        expectStatus("Not in office", on: monday)
        dateButton(monday).tap()
        expectStatus("In office", on: monday)

        stateControl("In office").tap()
        dateButton(monday).tap()
        dateButton(monday).tap()
        expectStatus("In office", on: monday)
        dateButton(sunday).tap()
        expectStatus("In office", on: sunday)
        dateButton(sunday).tap()
        expectStatus("Not in office", on: sunday)

        stateControl("Plan not in office").tap()
        dateButton(monday).tap()
        expectStatus("Plan to not be in office", on: monday)
        stateControl("Not in office").tap()
        dateButton(monday).press(forDuration: 0.8)
        XCTAssertFalse(dateButton(monday).label.hasPrefix("\(formatter.string(from: monday)): In office."),
                       "Holding must not restore the default")
        restoreDefaults.tap()
        dateButton(monday).tap()
        dateButton(monday).tap()
        expectStatus("In office", on: monday)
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
