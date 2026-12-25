import XCTest

/// A formula opens with the letters of English on the keyboard of the screen, and text with the keyboard it had.
/// Use a simulator with Japanese and English keyboards, where text opens with Japanese.
@MainActor
final class KeyboardTests: UXMeasure {
    var texts = 0
    var keyboard: XCUIElement { app.keyboards.firstMatch }
    /// The letters are there: the keyboard is the one of English.
    var letters: Bool { app.keyboards.keys["q"].exists || app.keyboards.keys["Q"].exists }

    func newNote() {
        start()
        makeNote()
        XCTAssertTrue(control("挿入").waitForExistence(timeout: 20))
        sleep(2)
    }

    func insert(_ name: String) {
        tap("挿入")
        XCTAssertTrue(tap(name))
        XCTAssertTrue(keyboard.waitForExistence(timeout: 6))
        sleep(1)
    }

    /// A text box on the paper, below everything these tests put there.
    func text() {
        tap("テキスト・数式")
        point(300, 420 + CGFloat(texts) * 60).tap()
        texts += 1
        XCTAssertTrue(keyboard.waitForExistence(timeout: 6))
        sleep(1)
    }

    func leave() {
        tap("書く")
        point(app.frame.midX, 230).tap()
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 6), "the keyboard goes away")
        sleep(1)
    }

    /// Goes to the next keyboard until it is the one of English, or that of kana. One without letters may be that of emoji, which
    /// is on the way between them.
    func change(toLetters: Bool) {
        let wanted = app.keyboards.keys[toLetters ? "q" : "さ"]
        for _ in 0..<6 where !(wanted.waitForExistence(timeout: 1) || toLetters && letters) {
            let next = keyboard.buttons.matching(NSPredicate(format: "label IN %@", ["次のキーボード", "Next keyboard"])).firstMatch
            XCTAssertTrue(next.exists, "the key for the other keyboards is there")
            next.tap()
            sleep(1)
            // The system explains the key once.
            let explained = app.buttons.matching(NSPredicate(format: "label IN %@", ["Continue", "続ける"])).firstMatch
            if explained.exists { explained.tap(); sleep(1) }
        }
        XCTAssertTrue(wanted.exists || toLetters && letters, "the person takes another keyboard")
    }

    func testAFormulaOpensWithLettersAndTextWithTheKeyboardItHad() {
        newNote()
        text()
        // The simulator remembers the keyboard of the run before.
        change(toLetters: false)
        shot("keyboard-1-text")
        leave()
        insert("数式")
        shot("keyboard-2-formula")
        XCTAssertTrue(letters, "a formula opens with letters")
        app.typeText("x^2")
        sleep(1)
        XCTAssertTrue(letters, "and keeps them while it is written")
        leave()
        text()
        shot("keyboard-3-text-again")
        XCTAssertFalse(letters, "text has the keyboard it had")
        leave()
        insert("数式")
        XCTAssertTrue(letters, "the next formula opens with letters")
        change(toLetters: false)
        app.typeText("y")
        sleep(2)
        shot("keyboard-4-formula-japanese")
        XCTAssertFalse(letters, "the formula goes on with the keyboard which was taken")
        leave()
        text()
        change(toLetters: true)
        leave()
        insert("数式")
        change(toLetters: false)
        leave()
        text()
        XCTAssertTrue(letters, "text has the keyboard which was taken for it, whatever the formula had")
        change(toLetters: false)
    }

    /// Two lines of text in the body, far enough from each other to press one of them.
    private let lines = #"""
    {"version":"2.1","docId":"doc_ui_lines","metadata":{"title":"本文に打つ","styleUnits":{"fontSize":"pt"}},"outputProfiles":{"student":{},"teacher":{"showSolutions":true,"showHints":true},"answerBook":{"includeAnswers":true,"onlySolutions":true}},"content":[{"type":"paragraph","id":"p_1","children":[{"type":"text","text":"放物線","fontSize":24}]},{"type":"paragraph","id":"p_2","children":[{"type":"text","text":"","fontSize":24}]},{"type":"paragraph","id":"p_3","children":[{"type":"text","text":"直線","fontSize":24}]}]}
    """#
    private func openLines() {
        app.launchEnvironment["SIGMA_UI_FIXTURE"] = lines.replacingOccurrences(of: "doc_ui_lines", with: "doc_ui_lines_\(Int(Date().timeIntervalSince1970))")
        start()
        XCTAssertTrue(control("テキスト・数式").waitForExistence(timeout: 20))
        sleep(2)
        tap("テキスト・数式")
    }
    /// Where these letters stand on the paper now. The keyboard shows the same letters among its words, and moves the paper.
    private func place(_ part: String) -> CGRect? {
        let found = app.webViews.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", part, part)).firstMatch
        return found.waitForExistence(timeout: 4) ? found.frame : nil
    }
    /// Puts the caret behind the text.
    private func press(_ text: String, line: UInt = #line) {
        guard let there = place(text) else { return XCTFail("\(text) is not on the paper", line: line) }
        point(there.maxX - 3, there.midY).tap()
    }
    private func type(_ kana: String, line: UInt = #line) {
        guard app.keyboards.keys["さ"].waitForExistence(timeout: 6) else { return XCTFail("the kana keyboard is not there for \(kana)", line: line) }
        for key in kana { app.keyboards.keys[String(key)].tap() }
        usleep(600_000)
    }
    /// The keyboard is there now, and does not go away a moment later.
    private func keeps(_ what: String, line: UInt = #line) {
        XCTAssertTrue(keyboard.waitForExistence(timeout: 6), what, line: line)
        sleep(1)
        XCTAssertTrue(keyboard.exists, "\(what): it stays", line: line)
    }
    /// The text of a line or of a box, as a whole.
    private func expect(_ text: String, line: UInt = #line) {
        let found = app.webViews.staticTexts.matching(NSPredicate(format: "label == %@", text)).firstMatch
        XCTAssertTrue(found.waitForExistence(timeout: 4), "\(text) is there", line: line)
    }

    /// A box which was let go has no name for the test: its letters are seen on the paper.
    private func sees(_ box: CGRect, _ what: String, line: UInt = #line) {
        XCTAssertGreaterThan(ink(box), 60, "\(what) is seen", line: line)
    }
    private let firstBox = CGRect(x: 280, y: 680, width: 140, height: 80), secondBox = CGRect(x: 580, y: 540, width: 140, height: 80)

    /// From the tool to a line, and from a box which is being written to a line: the keyboard is there and the letters arrive.
    func testTheBodyTakesTheKeyboardWhereItIsPressed() {
        openLines()
        press("放物線"); keeps("a line of the body")
        change(toLetters: false)
        type("さくら"); shot("body-1-line")
        tap("書く"); expect("放物線さくら"); tap("テキスト・数式")
        point(300, 700).tap(); keeps("a box")
        type("かわ")
        press("直線"); XCTAssertTrue(keyboard.exists, "the keyboard does not go away between them"); shot("body-2-pressed")
        keeps("from the box to a line")
        type("うみ"); shot("body-3-from-the-box")
        tap("書く"); expect("直線うみ"); sees(firstBox, "かわ")
    }

    /// The letters are still being made into words when another place is pressed. They stay, and the next ones are where it was pressed.
    /// One finger along the glass moves the page, from the text of the body and from the free paper, and the writing goes on.
    func testAPullMovesThePageAndTheWritingGoesOn() {
        openLines()
        point(300, 700).tap(); keeps("a box")
        change(toLetters: false)
        type("さくら"); shot("pull-1-making")
        let line = app.webViews.staticTexts.matching(NSPredicate(format: "label == %@", "直線")).firstMatch
        // The finger rests before it lifts, so that the page does not glide on. The line is in sight, below the island.
        let there = line.frame
        XCTAssertGreaterThan(there.minY, 180)
        drag(there.midX, there.midY, there.midX, there.midY + 90, hold: 0.4); sleep(1); shot("pull-2-body")
        let down = line.frame.minY
        XCTAssertGreaterThan(down, there.minY + 40, "the page went along from the body")
        drag(600, 560, 600, 480, hold: 0.4); sleep(1); shot("pull-3-free-paper")
        XCTAssertLessThan(line.frame.minY, down - 40, "the page went along from the free paper")
        keeps("a pull")
        type("もり"); tap("書く"); expect("さくらもり"); expect("直線")
        shot("pull-4-written")
    }
    func testLettersInTheMakingStayWhenAnotherPlaceIsPressed() {
        openLines()
        point(300, 700).tap(); keeps("a box")
        change(toLetters: false)
        // From a box to a line, to another line, to free paper, and to a box from before.
        type("さくら"); shot("making-1-box")
        press("放物線"); type("うみ"); sees(firstBox, "さくら"); shot("making-2-line")
        press("直線"); type("そら"); expect("放物線うみ"); shot("making-3-other-line")
        point(600, 560).tap(); type("かわ"); expect("直線そら"); shot("making-4-free-paper")
        point(330, 716).tap(); type("もり"); sees(secondBox, "かわ"); shot("making-5-other-box")
        tap("書く"); expect("さくらもり"); sleep(3)
        app.launchEnvironment["SIGMA_UI_FIXTURE"] = nil
        app.terminate(); app.launch()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 30)); sleep(2)
        shot("making-6-again")
        for text in ["放物線うみ", "直線そら"] { expect(text) }
        // Boxes which nobody writes in have no names for the test.
        XCTAssertGreaterThan(ink(CGRect(x: 280, y: 660, width: 120, height: 200)), 100, "the first box")
        XCTAssertGreaterThan(ink(CGRect(x: 560, y: 520, width: 160, height: 200)), 60, "the second box")
    }

    /// The one press after which the letters can be typed, as on an iPad in the hand (`SimulatorPencil.inHand`).
    private func opens(_ what: String, pencil by: Bool, _ place: CGPoint, line: UInt = #line) {
        if by { pencil([[place]]) } else { point(place.x, place.y).tap() }
        keeps(what, line: line)
    }
    private func opens(_ name: String, pencil by: Bool, line: UInt = #line) {
        let items = app.descendants(matching: .any).matching(Self.named(name))
        guard items.firstMatch.waitForExistence(timeout: 5), let item = items.allElementsBoundByIndex.last(where: \.isHittable) else { return XCTFail(name, line: line) }
        opens(name, pencil: by, CGPoint(x: item.frame.midX, y: item.frame.midY), line: line)
    }
    private func gone(_ what: String, line: UInt = #line) {
        sleep(2)
        XCTAssertFalse(keyboard.exists, what, line: line)
    }
    private func onePressOpens(pencil by: Bool) {
        app.launchEnvironment["SIGMA_IN_HAND"] = "yes"
        openLines()
        gone("the tool alone brings no keyboard")
        // The pencil has written before: the system expects it from then on, also when a finger presses.
        tap("書く"); pencil([(0...20).map { CGPoint(x: 500 + $0 * 6, y: 800) }]); gone("the pencil writes by hand")
        tap("テキスト・数式")
        guard let body = place("直線") else { return XCTFail("直線 is not on the paper") }
        opens("the body", pencil: by, CGPoint(x: body.maxX - 3, y: body.midY)); app.typeText("a"); leave()
        tap("入力した文字を戻す"); gone("undo brings no keyboard")
        tap("テキスト・数式"); opens("a new box", pencil: by, CGPoint(x: 300, y: 560)); app.typeText("box"); leave()
        tap("テキスト・数式"); opens("the box again", pencil: by, CGPoint(x: 310, y: 572)); leave()
        choose("その他"); opens("名前を変更", pencil: by); choose("閉じる"); gone("the dialog is closed")
    }
    func testOnePressOfAFingerBringsTheKeyboard() { onePressOpens(pencil: false) }
    func testOnePressOfThePencilBringsTheKeyboard() { onePressOpens(pencil: true) }

    /// The name of a new note stands low in its dialog. With the keyboard on the screen the whole dialog is above it: the way
    /// out at its top, and the field. The page is not pushed up on top of that.
    func testTheDialogOfANewNoteStaysWholeAboveTheKeyboard() {
        app.launchEnvironment["SIGMA_IN_HAND"] = "yes"
        start()
        for (way, name) in [(UIDeviceOrientation.portrait, "portrait"), (.landscapeLeft, "landscape")] {
            XCUIDevice.shared.orientation = way
            XCTAssertTrue(control("新しく作る").waitForExistence(timeout: 30)); sleep(2)
            choose("新しく作る"); choose("ノート")
            let field = app.textFields.firstMatch, close = control("閉じる")
            XCTAssertTrue(field.waitForExistence(timeout: 6)); sleep(1)
            field.tap(); keeps("the name, \(name)"); sleep(1); shot("dialog-\(name)")
            let keys = keyboard.frame.minY
            XCTAssertGreaterThan(close.frame.minY, 0, "the way out is on the screen, \(name)")
            XCTAssertGreaterThan(field.frame.minY, close.frame.maxY, "the field is below the head, \(name)")
            XCTAssertLessThan(field.frame.maxY, keys, "and above the keyboard, \(name)")
            app.typeText("abc")
            XCTAssertEqual(field.value as? String, "abc", name)
            XCTAssertTrue(close.isHittable, "the way out can be pressed, \(name)")
            close.tap(); gone("the dialog is closed, \(name)"); shot("dialog-\(name)-closed")
        }
        XCUIDevice.shared.orientation = .portrait
    }

    /// The settings become lower some frames after the page does. A number which stands low in them is in sight then too.
    func testANumberLowInTheSettingsStaysInSightAboveTheKeyboard() {
        app.launchEnvironment["SIGMA_IN_HAND"] = "yes"
        newNote()
        for (way, part, name) in [(UIDeviceOrientation.landscapeLeft, "用紙と余白", "landscape"), (.portrait, "新規ノート", "portrait")] {
            XCUIDevice.shared.orientation = way; sleep(3)
            choose("その他"); choose("設定"); choose(part)
            let field = app.textFields["左"].firstMatch, close = control("閉じる")
            XCTAssertTrue(field.waitForExistence(timeout: 6)); sleep(1)
            field.tap(); keeps("the number, \(name)"); sleep(1); shot("settings-\(name)")
            XCTAssertGreaterThan(field.frame.minY, close.frame.maxY, "the field is below the head, \(name)")
            XCTAssertLessThan(field.frame.maxY, keyboard.frame.minY, "and above the keyboard, \(name)")
            app.typeText("25")
            XCTAssertEqual(field.value as? String, "25", name)
            close.tap(); gone("the settings are closed, \(name)")
        }
        XCUIDevice.shared.orientation = .portrait
    }

    /// The field of a comment and that of an answer are written in at once, without another press.
    func testACommentIsWrittenAtOnce() {
        app.launchEnvironment["SIGMA_IN_HAND"] = "yes"
        newNote()
        choose("その他")
        let menu = point(650, 640); menu.press(forDuration: 0.05, thenDragTo: point(650, 380)); sleep(1)
        choose("コメント")
        opens("コメントを追加", pencil: false); app.typeText("abc"); choose("追加"); gone("the comment is sent")
        opens("返信する", pencil: true); app.typeText("re"); shot("comment-answer")
    }
}
