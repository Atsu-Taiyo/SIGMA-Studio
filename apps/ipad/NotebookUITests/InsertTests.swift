import XCTest

/// "挿入" puts a graph on the paper in the steps of the desktop app: a finger pulls its area and taps its origin. The
/// settings of the desktop app open for it. Fingers press everything in the panel, the keyboard of the screen leaves the
/// field in sight, and the pencil picks another origin. Use a simulator without other notes, with the keyboard of the Mac
/// not connected, so that the keyboard of the screen comes up.
@MainActor
final class InsertTests: UXMeasure {
    var panel: XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "グラフの設定")).firstMatch }

    /// The middle of the paper in sight. Everything here is put around it.
    var middle: CGPoint { CGPoint(x: app.frame.midX, y: (108 + app.frame.maxY) / 2) }
    /// The note asks for an area, and a finger pulls it. The paper stays where it is.
    func pullArea(_ part: String, asks words: String) {
        tap("挿入")
        XCTAssertTrue(tap(part))
        XCTAssertTrue(app.staticTexts[words].waitForExistence(timeout: 6), "the area is asked for")
        sleep(1)
        drag(middle.x - 180, middle.y - 140, middle.x + 180, middle.y + 140)
    }

    func newGraph(onItsSide: Bool = false) {
        start()
        makeNote()
        XCTAssertTrue(control("挿入").waitForExistence(timeout: 20))
        if onItsSide { XCUIDevice.shared.orientation = .landscapeLeft }
        sleep(2)
        pullArea("グラフ", asks: "ドラッグでグラフ領域を指定し、続けて原点をタップ")
        let origin = app.staticTexts["グラフ上をタップして原点を指定"]
        XCTAssertTrue(origin.waitForExistence(timeout: 6), "the origin is asked for")
        shot("insert-1-area")
        point(middle.x, middle.y).tap()
        XCTAssertTrue(origin.waitForNonExistence(timeout: 6), "the origin is where the finger was")
        XCTAssertTrue(tap("グラフの設定"))
        XCTAssertTrue(control("関数を追加").waitForExistence(timeout: 6), "the settings of the graph are open")
        sleep(1)
        shot("insert-2-placed")
    }

    func testFingersFillInTheGraphAboveTheKeyboard() {
        // On its side the panel stands beside the figure, and the keyboard covers half of the screen.
        defer { XCUIDevice.shared.orientation = .portrait }
        newGraph(onItsSide: true)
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
            XCTAssertTrue(app.keyboards.keys["q"].exists, "the formula opens with letters")
            // Its name has the formula in it while it is written.
            let field = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "関数 1 の式")).firstMatch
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

    /// A formula is typed with the keyboard of the screen, and is there again after a restart.
    func testAFormulaIsTypedWithTheKeyboardOfTheScreen() {
        start()
        makeNote()
        XCTAssertTrue(control("挿入").waitForExistence(timeout: 20))
        sleep(2)
        tap("挿入")
        XCTAssertTrue(tap("数式"))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 6), "the keyboard comes up")
        sleep(1)
        app.typeText("x^2")
        sleep(1)
        shot("insert-10-formula")
        point(app.frame.midX, 230).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 6), "the keyboard goes away")
        sleep(2)
        shot("insert-11-formula-written")
        let area = CGRect(x: 60, y: 190, width: app.frame.width - 120, height: app.frame.height - 260)
        let written = ink(area)
        XCTAssertGreaterThan(written, 100)
        app.terminate()
        app.launch()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(3)
        shot("insert-12-formula-again")
        XCTAssertEqual(Double(ink(area)), Double(written), accuracy: 60)
    }

    func testThePencilPicksTheOriginAndAFingerMovesTheGraph() {
        newGraph()
        // The panel is beside or below the graph.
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
        pullArea("3D教材", asks: "ドラッグで3D教材を配置")
        let settings = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "3D教材の設定")).firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 6), "the settings of the 3D figure are open")
        sleep(3)
        shot("insert-7-graph3d")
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
