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

        app.webViews.staticTexts["Plan not in office"].firstMatch.tap()
        dateButton(today).tap()
        expectStatus("Plan to not be in office", on: today)
        app.terminate()
        app.launch()
        XCTAssertTrue(dateButton(today).waitForExistence(timeout: 20))
        expectStatus("Plan to not be in office", on: today)

        app.webViews.staticTexts["Not in office"].firstMatch.tap()
        dateButton(today).tap()
        expectStatus("Not in office", on: today)
        restoreDefaults.tap()
        dateButton(today).tap()
        expectStatus(defaultStatus, on: today)

        let sunday = Calendar.current.date(byAdding: .day, value: 1 - weekday, to: today)!
        app.webViews.staticTexts["In office"].firstMatch.tap()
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
}
