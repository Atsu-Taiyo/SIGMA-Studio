import XCTest

/// "挿入" puts a graph on the paper and opens the settings of the desktop app for it. Fingers press everything in the
/// panel, the keyboard of the screen leaves the field in sight, and the pencil picks the origin. Use a simulator
/// without other notes, with the keyboard of the Mac not connected, so that the keyboard of the screen comes up.
@MainActor
final class InsertTests: UXMeasure {
    var panel: XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "グラフの設定")).firstMatch }

    func newGraph() {
        start()
        makeNote()
        XCTAssertTrue(control("挿入").waitForExistence(timeout: 20))
        sleep(2)
        tap("挿入")
        shot("insert-1-list")
        XCTAssertTrue(tap("グラフ"))
        XCTAssertTrue(panel.waitForExistence(timeout: 6), "the settings of the graph are open")
        sleep(1)
        shot("insert-2-placed")
    }

    func testFingersFillInTheGraphAboveTheKeyboard() {
        newGraph()
        XCTAssertTrue(tap("関数を追加"))
        sleep(1)
        let field = control("関数 1 の式")
        XCTAssertTrue(field.waitForExistence(timeout: 6))
        XCTAssertGreaterThanOrEqual(field.frame.height, 44, "a finger can press the field")
        field.tap()
        let keyboard = app.keyboards.firstMatch
        if keyboard.waitForExistence(timeout: 6) {
            sleep(1)
            shot("insert-3-keyboard")
            let field = control("関数 1 の式")
            XCTAssertLessThanOrEqual(field.frame.maxY, keyboard.frame.minY + 1, "the field is above the keyboard")
            XCTAssertLessThanOrEqual(panel.frame.maxY, keyboard.frame.minY + 1, "the panel ends above the keyboard")
            app.typeText("^2")
            sleep(1)
            shot("insert-4-typed")
        } else {
            shot("insert-3-no-keyboard")
            XCTFail("the keyboard of the screen did not come up. Is the keyboard of the Mac connected?")
        }
    }

    func testThePencilPicksTheOriginAndAFingerMovesTheGraph() {
        newGraph()
        let window = app.frame
        // The graph lies at the middle of the paper in sight; the panel is beside or below it.
        let middle = CGPoint(x: window.midX, y: (50 + window.maxY) / 2)
        XCTAssertGreaterThan(ink(CGRect(x: middle.x - 2, y: middle.y - 100, width: 4, height: 200)), 0, "the y axis is at the middle")
        XCTAssertTrue(tap("原点をクリックで指定"))
        pencil([[CGPoint(x: middle.x - 60, y: middle.y + 60)]])
        sleep(1)
        shot("insert-5-origin")
        XCTAssertEqual(ink(CGRect(x: middle.x - 2, y: middle.y - 40, width: 4, height: 30)), 0, "the y axis is not at the middle any more")
        XCTAssertGreaterThan(ink(CGRect(x: middle.x - 62, y: middle.y - 40, width: 4, height: 30)), 0, "the y axis went where the pencil was")
        tap("閉じる")
        sleep(1)
        // A finger on the chosen graph moves it.
        drag(middle.x + 40, middle.y + 20, middle.x + 140, middle.y + 20)
        sleep(1)
        shot("insert-6-moved")
        XCTAssertGreaterThan(ink(CGRect(x: middle.x + 38, y: middle.y - 40, width: 4, height: 30)), 0, "the y axis moved with the finger")
        // Pressed again, it opens its settings.
        point(middle.x + 140, middle.y + 20).tap()
        XCTAssertTrue(panel.waitForExistence(timeout: 6), "a second press opens the settings")
    }

    func testAFingerTurnsThe3DFigureWhileItsSettingsAreOpen() {
        start()
        makeNote()
        XCTAssertTrue(control("挿入").waitForExistence(timeout: 20))
        sleep(2)
        tap("挿入")
        XCTAssertTrue(tap("3D教材"))
        let settings = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "3D教材の設定")).firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 6), "the settings of the 3D figure are open")
        sleep(3)
        shot("insert-7-graph3d")
        let window = app.frame
        // The figure lies at the middle of the paper in sight.
        let middle = CGPoint(x: window.midX, y: (50 + window.maxY) / 2)
        let before = app.screenshot().pngRepresentation
        drag(middle.x - 80, middle.y, middle.x + 80, middle.y + 20)
        sleep(2)
        shot("insert-8-graph3d-turned")
        XCTAssertNotEqual(app.screenshot().pngRepresentation, before, "the finger turned the figure")
        tap("閉じる")
        sleep(3)
        shot("insert-9-graph3d-closed")
        // Pressed again, it opens its settings.
        point(middle.x, middle.y).tap()
        XCTAssertTrue(settings.waitForExistence(timeout: 6), "a second press opens the settings")
    }
}
