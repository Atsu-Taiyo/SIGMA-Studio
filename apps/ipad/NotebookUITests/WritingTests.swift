import XCTest

/// The path from the glass through PencilKit to the saved note. One finger stands in for the
/// pencil where the test says so; the simulator has no pencil. Use a simulator without other notes.
@MainActor
final class WritingTests: UXMeasure {
    func newNote(pencil: Bool) {
        if pencil { app.launchEnvironment["SIGMA_UI_FINGER_PENCIL"] = "yes" }
        start()
        makeNote()
        XCTAssertTrue(control("ペン").waitForExistence(timeout: 20))
        sleep(2)
    }
    func testPencilWritesAndNothingIsLost() {
        newNote(pencil: true)
        let area = CGRect(x: 120, y: 380, width: 460, height: 80)
        XCTAssertEqual(ink(area), 0)
        drag(150, 400, 520, 430)
        XCTAssertGreaterThan(ink(area), 400, "the stroke is on the page")
        shot("n3-written")
        // Quit at once after the stroke, as when the app is swiped away.
        drag(150, 420, 520, 450)
        XCUIDevice.shared.press(.home)
        app.terminate()
        start()
        XCTAssertTrue(control("ペン").waitForExistence(timeout: 20))
        sleep(3)
        XCTAssertGreaterThan(ink(area), 800, "both strokes are there after a restart")
        shot("n3-restarted")
    }

    func testRestMakesMarkerStraight() {
        newNote(pencil: true)
        tap("蛍光ペン")
        drag(150, 500, 520, 512)
        drag(150, 600, 520, 612, hold: 1.0)
        sleep(1)
        shot("n3-marker")
        tap("ペン")
        drag(150, 700, 520, 712, hold: 1.0)
        sleep(1)
        // A level line covers few rows of the screen, the free one follows the finger down.
        XCTAssertGreaterThan(ink(CGRect(x: 160, y: 696, width: 350, height: 8)), 600)
        XCTAssertEqual(ink(CGRect(x: 160, y: 706, width: 350, height: 12)), 0)
        shot("n3-straight")
    }

    func writeWithFinger(_ on: Bool) {
        tap("その他")
        let item = control("指で書く")
        XCTAssertTrue(item.waitForExistence(timeout: 5))
        if (item.value as? String == "1") != on { item.tap() }
        tap("その他")
    }

    func testFingersMoveAndNeverWrite() throws {
        newNote(pencil: false)
        let before = app.screenshot().pngRepresentation
        drag(420, 800, 420, 420)
        sleep(1)
        let moved = app.screenshot().pngRepresentation
        XCTAssertNotEqual(before, moved, "one finger moves the page")
        shot("n3-moved")
        if control("閉じる").exists { tap("閉じる") }
        writeWithFinger(true)
        let area = CGRect(x: 120, y: 480, width: 460, height: 80)
        let blank = ink(area)
        drag(150, 500, 520, 530)
        sleep(1)
        XCTAssertGreaterThan(ink(area), blank+400)
        try Fingers.tap(2, near: CGPoint(x: 300, y: 700))
        sleep(1)
        XCTAssertLessThan(ink(area), blank+100, "two fingers take back the last stroke")
        try Fingers.tap(3, near: CGPoint(x: 300, y: 700))
        sleep(1)
        XCTAssertGreaterThan(ink(area), blank+400, "three fingers bring it back")
        // While one finger writes, two move the page and zoom it.
        let written = ink(area)
        try Fingers.slide([(CGPoint(x: 300, y: 600), CGPoint(x: 300, y: 760)), (CGPoint(x: 420, y: 600), CGPoint(x: 420, y: 760))])
        sleep(1)
        XCTAssertLessThan(ink(area), written, "two fingers moved the page away")
        shot("n3-two-fingers")
        try Fingers.slide([(CGPoint(x: 380, y: 640), CGPoint(x: 240, y: 640)), (CGPoint(x: 460, y: 640), CGPoint(x: 600, y: 640))])
        sleep(1)
        shot("n3-zoomed")
        writeWithFinger(false)
    }
}
