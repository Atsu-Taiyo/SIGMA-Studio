import XCTest

/// Notes open side by side in tabs, in the app itself. An empty workspace of its own.
@MainActor
final class TabsTests: UXMeasure {
    func tab(_ name: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND elementType IN %@", name,
            [XCUIElement.ElementType.tab, .button, .radioButton].map { NSNumber(value: $0.rawValue) })).firstMatch
    }

    func testTwoNotesInTabsSwitchCloseAndComeBack() {
        app.launchEnvironment["SIGMA_UI_WORKSPACE"] = "yes"
        app.launchEnvironment["SIGMA_UI_WORKSPACE_FRESH"] = "yes"
        start()
        XCTAssertTrue(control("新しく作る").waitForExistence(timeout: 30))
        tap("新しく作る"); choose("ノート"); tap("作成", timeout: 10)
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        // One note has its tab as well.
        XCTAssertTrue(control("無題のノート のタブを閉じる").exists)
        tap("ホーム", timeout: 10)
        tap("新しく作る"); choose("ノート"); tap("作成", timeout: 10)
        XCTAssertTrue(control("無題のノート 2 のタブを閉じる").waitForExistence(timeout: 20))
        XCTAssertTrue(control("無題のノート のタブを閉じる").exists)
        shot("t-00-two-tabs")
        // Back to the first one, as it was.
        let began = Date()
        tab("無題のノート").tap()
        XCTAssertTrue(app.staticTexts["無題のノート"].waitForExistence(timeout: 5) || control("無題のノート").exists)
        record("switch-tab-seconds", Int(Date().timeIntervalSince(began)*1000), "ms until the tap returned, with the UI test's own wait")
        sleep(1); shot("t-01-switched")
        // Restarted: the same tabs come back, and the one in front opens.
        app.terminate()
        app.launchEnvironment["SIGMA_UI_WORKSPACE_FRESH"] = "no"
        app.launchEnvironment["SIGMA_UI_TABS"] = "yes"
        start()
        XCTAssertTrue(control("無題のノート 2 のタブを閉じる").waitForExistence(timeout: 30))
        XCTAssertTrue(control("無題のノート のタブを閉じる").exists)
        shot("t-02-restarted")
        // Closing one leaves the other, and closing that one leads home.
        tap("無題のノート 2 のタブを閉じる")
        XCTAssertTrue(control("無題のノート 2 のタブを閉じる").waitForNonExistence(timeout: 10))
        XCTAssertTrue(control("無題のノート のタブを閉じる").exists)
        XCTAssertTrue(control("書く").exists)
        shot("t-03-closed")
        tap("無題のノート のタブを閉じる")
        XCTAssertTrue(control("新しく作る").waitForExistence(timeout: 10))
        shot("t-03-home")
    }

    /// Written, switched at once, written, switched, written, and the app is ended at once: every line is in its own note.
    func testLinesStayInTheirNotesWhenTheAppEnds() {
        app.launchEnvironment["SIGMA_UI_WORKSPACE"] = "yes"
        app.launchEnvironment["SIGMA_UI_WORKSPACE_FRESH"] = "yes"
        start()
        XCTAssertTrue(control("新しく作る").waitForExistence(timeout: 30))
        for _ in 0..<2 {
            if !control("新しく作る").exists { tap("ホーム", timeout: 10) }
            tap("新しく作る", timeout: 10); choose("ノート"); tap("作成", timeout: 10)
            XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
            sleep(2)
        }
        func write(_ rows: ClosedRange<Int>) {
            for row in rows { pencil([(0...12).map { CGPoint(x: 160 + CGFloat($0)*30, y: 300 + CGFloat(row)*70) }]) }
        }
        func written() -> [Int] { (0...7).filter { ink(CGRect(x: 200, y: 285 + CGFloat($0)*70, width: 200, height: 30)) > 400 } }
        write(0...2)
        tab("無題のノート").tap()
        write(3...5)
        tab("無題のノート 2").tap()
        write(6...7)
        app.terminate()
        app.launchEnvironment["SIGMA_UI_WORKSPACE_FRESH"] = "no"
        app.launchEnvironment["SIGMA_UI_TABS"] = "yes"
        start()
        XCTAssertTrue(control("無題のノート 2 のタブを閉じる").waitForExistence(timeout: 30))
        sleep(3); shot("t-04-second-after-the-end")
        XCTAssertEqual(written(), [0, 1, 2, 6, 7])
        tab("無題のノート").tap()
        sleep(3); shot("t-05-first-after-the-end")
        XCTAssertEqual(written(), [3, 4, 5])
    }
}
