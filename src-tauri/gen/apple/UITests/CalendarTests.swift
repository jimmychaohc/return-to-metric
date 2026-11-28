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
