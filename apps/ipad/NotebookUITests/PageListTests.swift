import XCTest

/// The list of pages at the left of the paper: held and moved, chosen, copied and handed to the share sheet.
@MainActor
final class PageListTests: UXMeasure {
    func testPagesAreMovedCopiedAndShared() {
        start()
        makeNote()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(2)
        take("ボールペン")
        pencil([(0...20).map { CGPoint(x: 200 + CGFloat($0)*15, y: 400 + 40*sin(CGFloat($0)/2)) }])
        tap("その他"); tap("ページを追加"); sleep(2)
        tap("ページ一覧"); sleep(2)
        shot("pages-1")
        XCTAssertTrue(control("2 ページ").exists)
        // Held, the first page goes after the second one.
        let first = control("1 ページ").frame, second = control("2 ページ").frame
        point(first.midX, first.midY).press(forDuration: 0.8, thenDragTo: point(second.maxX + 6, second.midY), withVelocity: 300, thenHoldForDuration: 0.5)
        sleep(2)
        // The list stays, also when the change is taken back and done again.
        XCTAssertTrue(control("選ぶ").exists)
        shot("pages-2-moved")
        // Only the paper: the number of the page stands below it.
        let paper = { (cell: CGRect) in CGRect(x: cell.minX + 14, y: cell.minY + 14, width: cell.width - 28, height: cell.height*0.7) }
        XCTAssertLessThan(ink(paper(first)), 5, "the first page is the empty one now")
        XCTAssertGreaterThan(ink(paper(second)), 20, "the written page is the second")
        choose("取り消す"); sleep(2)
        shot("pages-2-undone")
        XCTAssertGreaterThan(ink(paper(first)), 20, "the written page is the first again")
        choose("やり直す"); sleep(2)
        XCTAssertGreaterThan(ink(paper(second)), 20, "and the second again")
        tap("選ぶ"); tap("2 ページ"); sleep(1)
        shot("pages-3-chosen")
        XCTAssertTrue(tap("複製")); sleep(2)
        XCTAssertTrue(control("3 ページ").waitForExistence(timeout: 5))
        shot("pages-4-copied")
        if control("選ぶ").exists { tap("選ぶ"); tap("2 ページ"); sleep(1) }
        for (n, format) in ["PDF", "画像"].enumerated() {
            XCTAssertTrue(tap(format, timeout: 10), format)
            // Where to save it is asked by the system.
            let save = app.buttons["保存"].firstMatch
            XCTAssertTrue(save.waitForExistence(timeout: 25), format)
            sleep(1)
            shot("pages-5-\(n)")
            point(36, 83).tap()
            XCTAssertTrue(save.waitForNonExistence(timeout: 8), "the picker closes")
            XCTAssertTrue(control("1 ページ").waitForExistence(timeout: 5), "and the list is still there")
        }
        // Upright, the list lies over the paper. A press beside it closes it.
        point(700, 700).tap(); sleep(1)
        XCTAssertFalse(control("1 ページ").exists)
        shot("pages-6-closed")
    }

    /// A note with a line on its first page and a text box with "memo" on the page added after it. The list of pages is open.
    private func noteWithABoxOnTheAddedPage() {
        start()
        makeNote()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(2)
        take("ボールペン")
        pencil([(0...20).map { CGPoint(x: 200 + CGFloat($0)*15, y: 400 + 40*sin(CGFloat($0)/2)) }])
        tap("その他"); tap("ページを追加"); sleep(2)
        tap("テキスト・数式"); point(300, 700).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "the box is written in")
        app.typeText("memo"); sleep(1)
        take("ボールペン"); sleep(1)
        XCTAssertTrue(memo.exists)
        tap("ページ一覧"); sleep(2)
        XCTAssertTrue(control("2 ページ").exists)
        shot("box-1-made")
        XCTAssertGreaterThan(ink(paper("2 ページ")), 5, "the box is on the added page")
    }
    private var memo: XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", "memo", "memo")).firstMatch }
    private func paper(_ page: String) -> CGRect {
        let cell = control(page).frame
        return CGRect(x: cell.minX + 14, y: cell.minY + 14, width: cell.width - 28, height: cell.height*0.7)
    }

    func testABoxOnAnAddedPageStaysWhenThePageBeforeItGoes() {
        noteWithABoxOnTheAddedPage()
        tap("選ぶ"); tap("1 ページ"); sleep(1); tap("削除"); sleep(2)
        shot("box-2-page-gone")
        XCTAssertFalse(control("2 ページ").exists, "one page is left")
        XCTAssertGreaterThan(ink(paper("1 ページ")), 5, "the box is on it")
        point(700, 700).tap(); sleep(1)
        shot("box-3-on-the-paper")
        XCTAssertTrue(memo.exists, "and on the paper")
        // It is in the file, too.
        app.terminate(); app.launch()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 30)); sleep(3)
        shot("box-4-opened-again")
        // Nobody writes in it now, so it has no name on the screen: its letters are looked for on the paper.
        XCTAssertGreaterThan(ink(CGRect(x: 290, y: 685, width: 70, height: 40)), 40, "and after the next start")
    }

    func testABoxOnAnAddedPageGoesWithItsPage() {
        noteWithABoxOnTheAddedPage()
        let line = ink(paper("1 ページ")), box = ink(paper("2 ページ"))
        let first = control("1 ページ").frame, second = control("2 ページ").frame
        point(first.midX, first.midY).press(forDuration: 0.8, thenDragTo: point(second.maxX + 6, second.midY), withVelocity: 300, thenHoldForDuration: 0.5)
        sleep(2)
        shot("box-5-moved")
        XCTAssertEqual(ink(paper("1 ページ")), box, accuracy: 8, "the box went to the front with its page")
        XCTAssertEqual(ink(paper("2 ページ")), line, accuracy: 8, "and nothing of it stayed behind")
        tap("選ぶ"); tap("1 ページ"); sleep(1); tap("複製"); sleep(2)
        XCTAssertTrue(control("3 ページ").waitForExistence(timeout: 5))
        shot("box-6-copied")
        XCTAssertEqual(ink(paper("2 ページ")), box, accuracy: 8, "the copy has the box")
    }
}
