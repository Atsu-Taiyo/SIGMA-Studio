import XCTest

/// The path from the glass to the saved note. The app itself makes the touches of the pencil, as the simulator has none.
/// Use a simulator without other notes.
@MainActor
final class WritingTests: UXMeasure {
    func newNote() {
        start()
        makeNote()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(2)
        // The tool of the note before is still in the hand.
        take("ボールペン")
    }
    func testPencilWritesAndNothingIsLost() {
        newNote()
        let area = CGRect(x: 120, y: 380, width: 460, height: 80)
        XCTAssertEqual(ink(area), 0)
        pencil([line(150, 400, 520, 430)])
        XCTAssertGreaterThan(ink(area), 400, "the stroke is on the page")
        shot("n3-written")
        // Quit at once after the stroke, as when the app is swiped away.
        pencil([line(150, 420, 520, 450)])
        XCUIDevice.shared.press(.home)
        app.terminate()
        start()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(3)
        XCTAssertGreaterThan(ink(area), 800, "both strokes are there after a restart")
        shot("n3-restarted")
    }

    func testRestMakesMarkerStraight() {
        newNote()
        take("蛍光ペン")
        pencil([line(150, 500, 520, 512)])
        pencil([line(150, 600, 520, 612)], rest: 0.8)
        sleep(1)
        shot("n3-marker")
        take("ボールペン")
        pencil([line(150, 700, 520, 712)], rest: 0.8)
        sleep(1)
        // A level line covers few rows of the screen, the free one follows the pencil down.
        XCTAssertGreaterThan(ink(CGRect(x: 160, y: 696, width: 350, height: 8)), 600)
        XCTAssertEqual(ink(CGRect(x: 160, y: 706, width: 350, height: 12)), 0)
        shot("n3-straight")
    }

    func pencilTap(_ name: String) {
        let item = control(name)
        XCTAssertTrue(item.waitForExistence(timeout: 5), name)
        pencil([[CGPoint(x: item.frame.midX, y: item.frame.midY)]])
        usleep(400_000)
    }
    /// As `choose`, with the pencil.
    func pencilChoose(_ name: String) {
        let items = app.descendants(matching: .any).matching(Self.named(name))
        XCTAssertTrue(items.firstMatch.waitForExistence(timeout: 5), name)
        guard let item = items.allElementsBoundByIndex.last(where: \.isHittable) else { XCTFail(name); return }
        pencil([[CGPoint(x: item.frame.midX, y: item.frame.midY)]])
        usleep(400_000)
    }
    /// The pencil sets how the eraser works and erases with it, without a finger or a switch of tools in between. The settings
    /// are still open then: the first stroke closes them and is not lost.
    func testEraserDoesWhatIsChosenWithThePencil() {
        newNote()
        pencil([line(150, 400, 520, 400), line(150, 460, 520, 460)])
        pencilTap("消しゴム")
        pencilTap("消しゴムの設定"); pencilChoose("部分")
        pencil([line(330, 380, 330, 420)])
        sleep(1)
        shot("n4-partial")
        XCTAssertEqual(ink(CGRect(x: 326, y: 394, width: 8, height: 12)), 0)
        XCTAssertGreaterThan(ink(CGRect(x: 160, y: 394, width: 140, height: 12)), 400)
        XCTAssertGreaterThan(ink(CGRect(x: 360, y: 394, width: 140, height: 12)), 400)
        pencilTap("消しゴムの設定"); pencilChoose("線ごと")
        pencil([line(330, 440, 330, 480)])
        sleep(1)
        XCTAssertEqual(ink(CGRect(x: 140, y: 450, width: 400, height: 20)), 0)
        shot("n4-whole")
    }
    /// Back and forth over the integral sign and the first x of a formula. The rest of it stays.
    func testScribblingErasesAndTwoFingersBringItBack() throws {
        newNote()
        pencil(NotebookUITests.formula.map { $0.map { CGPoint(x: $0.x, y: $0.y+200) } })
        sleep(1)
        let under = CGRect(x: 275, y: 460, width: 110, height: 110), beside = CGRect(x: 396, y: 480, width: 75, height: 65), left = CGRect(x: 145, y: 485, width: 125, height: 75)
        let before = [under, beside, left].map(ink)
        shot("n4-scribble-1")
        pencil([(0...22).map { i -> CGPoint in
            let low = i % 2 == 0, x = 270 + CGFloat(i) * 5.3
            return low ? CGPoint(x: x, y: 572) : CGPoint(x: x + 8, y: 456)
        }])
        sleep(1)
        shot("n4-scribble-2")
        XCTAssertEqual(ink(under), 0, "neither the writing nor the scribble is left")
        XCTAssertEqual([beside, left].map(ink), Array(before.dropFirst()))
        try Fingers.tap(2, near: CGPoint(x: 300, y: 800))
        sleep(1)
        shot("n4-scribble-3")
        XCTAssertEqual([under, beside, left].map(ink), before, "one step brings all of it back")
    }
    /// Lying down, the pencil leaves a broad and pale strip. The nib of the fountain pen is broad one way and narrow the other.
    func testTiltShowsOnThePage() {
        newNote()
        defer { take("ボールペン") }
        pencilTap("書く"); pencilTap("鉛筆")
        pencil([line(150, 400, 520, 400)], altitude: 1.2, azimuth: 1.57)
        pencil([line(150, 480, 520, 480)], altitude: 0.42, azimuth: 1.57)
        sleep(1)
        let thin = ink(CGRect(x: 160, y: 370, width: 350, height: 60)), broad = ink(CGRect(x: 160, y: 450, width: 350, height: 60))
        XCTAssertGreaterThan(broad, thin*2)
        shot("n4-tilt")
    }
    func line(_ x: CGFloat, _ y: CGFloat, _ ex: CGFloat, _ ey: CGFloat) -> [CGPoint] { [CGPoint(x: x, y: y), CGPoint(x: ex, y: ey)] }

    func writeWithFinger(_ on: Bool) {
        tap("その他")
        let item = control("指で書く")
        XCTAssertTrue(item.waitForExistence(timeout: 5))
        if (item.value as? String == "1") != on { item.tap() }
        tap("その他")
    }

    func testFingersMoveAndNeverWrite() throws {
        newNote()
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
