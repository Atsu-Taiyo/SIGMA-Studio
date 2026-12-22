import XCTest

/// The way to Google's sign-in, in a build with the settings of the shared service (`release.mjs`). It looks at
/// the page which asks who signs in, and closes it. No account is used. Set `SIGMA_SIGN_IN_CHECK=yes` to run it.
@MainActor
final class SignInTests: UXMeasure {
    func testGoogleAsksWhoSignsIn() throws {
        try XCTSkipIf(ProcessInfo.processInfo.environment["SIGMA_SIGN_IN_CHECK"] == nil, "Reaches the real sign-in")
        app.launch()
        XCTAssertTrue(control("SIGMAにログイン").waitForExistence(timeout: 30))
        shot("g-1-library")
        tap("SIGMAにログイン")
        let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCTAssertTrue(system.alerts.firstMatch.waitForExistence(timeout: 15)); shot("g-2-asked")
        system.alerts.firstMatch.buttons.element(boundBy: 1).tap()
        let pages = [app, XCUIApplication(bundleIdentifier: "com.apple.SafariViewService")]
        func text(_ part: String) -> Bool {
            pages.contains { $0.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@ OR value CONTAINS[c] %@", part, part)).firstMatch.exists }
        }
        let end = Date().addingTimeInterval(40)
        while !text("Google"), Date() < end { usleep(500_000) }
        sleep(3); shot("g-3-google")
        XCTAssertTrue(text("Google"), "the page of Google")
        for sign in ["redirect_uri", "mismatch", "requested path is invalid", "エラー", "Error 4"] { XCTAssertFalse(text(sign), sign) }
        for name in ["キャンセル", "Cancel", "閉じる"] {
            guard let button = pages.map({ $0.buttons[name].firstMatch }).first(where: { $0.exists && $0.isHittable }) else { continue }
            button.tap(); break
        }
        sleep(2)
        XCTAssertTrue(control("SIGMAにログイン").waitForExistence(timeout: 10), "nothing has changed")
        XCTAssertTrue(control("新しく作る").isHittable); shot("g-4-back")
    }
}
