import XCTest

/// The way from an empty app to a note, a board and a PDF, slow enough to be recorded.
/// Put `教材.pdf` into the folder of the app first. One finger writes, two fingers move and zoom.
@MainActor
final class TourTests: UXMeasure {
    private func curve(_ from: CGPoint, _ width: CGFloat, _ height: CGFloat, waves: CGFloat) -> [CGPoint] {
        (0...40).map { i in
            let t = CGFloat(i)/40
            return CGPoint(x: from.x+width*t, y: from.y+height*sin(t*waves * .pi*2))
        }
    }
    private func pinch(at p: CGPoint, from: CGFloat, to: CGFloat) throws {
        try Fingers.slide([-1, 1].map { side in
            (from: CGPoint(x: p.x+side*from/2, y: p.y+side*from/3), to: CGPoint(x: p.x+side*to/2, y: p.y+side*to/3))
        }, for: 1.1)
        sleep(1)
    }
    private func new(_ kind: String, _ choices: [String]) {
        tap("新しく作る", timeout: 20)
        sleep(1)
        choose(kind)
        for choice in choices { choose(choice) }
        sleep(1)
    }

    func testFromNothingToANoteABoardAndAPDF() throws {
        start()
        XCTAssertTrue(control("新しく作る").waitForExistence(timeout: 30))
        sleep(2)
        new("ノート", ["コーネル"])
        tap("作成")
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(1)
        writeWithFinger()
        try Fingers.write(NotebookUITests.formula.map { $0.map { CGPoint(x: $0.x*0.8+210, y: $0.y+50) } })
        tap("色 2")
        try Fingers.write([curve(CGPoint(x: 270, y: 480), 380, 46, waves: 2)])
        take("蛍光ペン")
        try Fingers.write([curve(CGPoint(x: 270, y: 620), 380, 12, waves: 1.5)])
        try Fingers.write([curve(CGPoint(x: 270, y: 690), 380, 5, waves: 1)], rest: 0.9)
        sleep(1); shot("v-1-note")
        // The page grows where the fingers are.
        try pinch(at: CGPoint(x: 330, y: 300), from: 110, to: 300)
        shot("v-2-zoomed")
        try pinch(at: CGPoint(x: 330, y: 300), from: 300, to: 110)
        // Writing on the paper after the last page makes it the next page.
        try Fingers.slide([(CGPoint(x: 330, y: 900), CGPoint(x: 330, y: 200)), (CGPoint(x: 480, y: 900), CGPoint(x: 480, y: 200))], for: 0.9)
        try Fingers.slide([(CGPoint(x: 330, y: 900), CGPoint(x: 330, y: 500)), (CGPoint(x: 480, y: 900), CGPoint(x: 480, y: 500))], for: 0.9)
        sleep(1)
        take("ボールペン")
        try Fingers.write([curve(CGPoint(x: 290, y: 760), 330, 40, waves: 2)])
        sleep(1); shot("v-3-next-page")

        tap("ホーム"); sleep(2)
        new("ホワイトボード", ["方眼"])
        tap("作成")
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(1)
        try Fingers.write([curve(CGPoint(x: 160, y: 420), 480, 90, waves: 1), curve(CGPoint(x: 160, y: 420), 480, -90, waves: 1)])
        try pinch(at: CGPoint(x: 400, y: 420), from: 320, to: 120)
        tap("色 3")
        try Fingers.write([curve(CGPoint(x: 90, y: 720), 640, 60, waves: 3)])
        sleep(1); shot("v-4-board")

        tap("ホーム"); sleep(2); shot("v-5-library")
        new("PDFに書き込む", ["右"])
        shot("v-6-pdf-dialog")
        tap("ファイルを選ぶ")
        let file = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "教材")).firstMatch
        for name in ["このiPad内", "sigma note"] where !file.waitForExistence(timeout: 4) {
            // The name also stands in the bar of the picker. The place to touch is the last one on the screen.
            let places = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", name)).allElementsBoundByIndex
            places.last(where: \.isHittable)?.tap()
            sleep(1)
        }
        shot("v-7-picker")
        XCTAssertTrue(file.waitForExistence(timeout: 5))
        file.tap()
        // The dialog shows what was chosen, and its button takes it in.
        XCTAssertTrue(control("別のファイルを選ぶ").waitForExistence(timeout: 30))
        shot("v-7-chosen")
        tap("取り込む")
        XCTAssertTrue(app.staticTexts["教材"].waitForExistence(timeout: 30) || control("教材").waitForExistence(timeout: 10))
        sleep(2)
        take("ボールペン"); tap("色 3")
        try Fingers.write([curve(CGPoint(x: 560, y: 330), 220, 26, waves: 2)])
        sleep(1); shot("v-8-pdf")
        tap("ホーム"); sleep(2); shot("v-9-library")
    }
}
