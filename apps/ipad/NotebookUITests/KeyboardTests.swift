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

    /// Goes to the next keyboard until it is the one of English, or another.
    func change(toLetters: Bool) {
        for _ in 0..<4 where letters != toLetters {
            let next = keyboard.buttons.matching(NSPredicate(format: "label IN %@", ["次のキーボード", "Next keyboard"])).firstMatch
            XCTAssertTrue(next.exists, "the key for the other keyboards is there")
            next.tap()
            sleep(1)
            // The system explains the key once.
            let explained = app.buttons.matching(NSPredicate(format: "label IN %@", ["Continue", "続ける"])).firstMatch
            if explained.exists { explained.tap(); sleep(1) }
        }
        XCTAssertEqual(letters, toLetters, "the person takes another keyboard")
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
}
