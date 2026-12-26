import XCTest

/// The list of notes, the board and two fingers, in the app itself. Use a simulator without other notes.
@MainActor
final class LibraryTests: UXMeasure {
    func note(_ name: String) -> XCUIElement { control(name) }
    func pick(_ item: String, of name: String) {
        choose(name + " の操作")
        choose(item)
    }

    /// Two fingers around one point, so far from it at first and at the end.
    func fingers(at p: CGPoint, from: CGFloat, to: CGFloat) throws {
        try Fingers.slide([-1, 1].map { side in
            (from: CGPoint(x: p.x+side*from/2, y: p.y+side*from/2), to: CGPoint(x: p.x+side*to/2, y: p.y+side*to/2))
        })
    }

    /// The point between the fingers stays in place, as in a tap of two fingers, which takes a stroke back.
    func nothingWasUndone() {
        let area = CGRect(x: 40, y: 160, width: 740, height: 940), before = ink(area)
        XCTAssertGreaterThan(before, 0)
        tap("やり直す")
        sleep(1)
        XCTAssertEqual(ink(area), before)
    }

    func testNotesAreRenamedCopiedAndDeleted() {
        start()
        makeNote()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(2)
        // A note made from within another one leaves a picture of the first behind.
        tap("その他"); tap("新しく作る"); tap("作成")
        XCTAssertTrue(app.staticTexts["無題のノート 2"].waitForExistence(timeout: 20) || control("無題のノート 2").waitForExistence(timeout: 5))
        tap("ホーム")
        sleep(2); shot("l-00-library")
        // The touch of a button may not be in the picture of the first page: both sides of the empty sheet look the same.
        for name in ["無題のノート", "無題のノート 2"] {
            let cards = app.buttons.matching(NSPredicate(format: "label == %@", name)).allElementsBoundByIndex.map(\.frame)
            guard let card = cards.first(where: { $0.height > 120 }) else { XCTFail("no cover of \(name)"); continue }
            let half = { (x: CGFloat) in self.dark(CGRect(x: x, y: card.minY + 8, width: card.width*0.22, height: card.height*0.5), below: 246) }
            XCTAssertEqual(Double(half(card.midX - card.width*0.22)), Double(half(card.midX)), accuracy: 120, name)
        }
        pick("名前を変更", of: "無題のノート")
        let field = app.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText("Physics")
        tap("閉じる")
        XCTAssertTrue(note("Physics").waitForExistence(timeout: 8))
        XCTAssertFalse(note("無題のノート").exists)
        pick("複製", of: "Physics")
        XCTAssertTrue(note("Physics のコピー").waitForExistence(timeout: 8))
        shot("l-01-copied")
        pick("削除", of: "Physics")
        sleep(1); shot("l-02-delete")
        tap("削除する")
        XCTAssertTrue(note("Physics").waitForNonExistence(timeout: 8))
        XCTAssertTrue(note("Physics のコピー").exists)
        shot("l-03-deleted")
        // The message says where the note went. See for yourself in the pictures.
        let files = XCUIApplication(bundleIdentifier: "com.apple.DocumentsApp")
        files.launch()
        sleep(3); shot("l-04-files")
        let side = files.buttons["サイドバーを表示"].exists ? files.buttons["サイドバーを表示"] : files.buttons.matching(NSPredicate(format: "label CONTAINS %@", "サイドバー")).firstMatch
        let deleted = files.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "最近削除した項目")).firstMatch
        if !deleted.waitForExistence(timeout: 2) || !deleted.isHittable, side.exists { side.tap(); sleep(1) }
        if deleted.waitForExistence(timeout: 3), deleted.isHittable { deleted.tap() }
        sleep(2); shot("l-05-recently-deleted")
        // Put back while the app is away, or under the window of Files, it is in the library again without a touch. The bin of
        // Files is often empty in a simulator, so the test moves the file as its "recover" does.
        let apps = URL(filePath: NSHomeDirectory()).deletingLastPathComponent(), disk = FileManager.default
        let bins = ((try? disk.contentsOfDirectory(at: apps, includingPropertiesForKeys: nil)) ?? []).map { $0.appending(path: "Documents/.Trash/Physics.sigma") }
        guard let gone = bins.first(where: { disk.fileExists(atPath: $0.path) }) else { XCTFail("it is in the bin"); return }
        XCTAssertNoThrow(try disk.moveItem(at: gone, to: gone.deletingLastPathComponent().deletingLastPathComponent().appending(path: "Physics.sigma")))
        app.activate()
        XCTAssertTrue(note("Physics").waitForExistence(timeout: 6))
        shot("l-06-put-back")
        files.terminate()
    }

    /// What the pencil wrote is read by the iPad itself, found from the list, and opened with a mark at its place.
    func testHandwritingIsFoundWhereItWasWritten() {
        app.launchEnvironment["SIGMA_UI_WORKSPACE"] = "yes"
        app.launchEnvironment["SIGMA_UI_WORKSPACE_FRESH"] = "yes"
        start()
        XCTAssertTrue(control("新しく作る").waitForExistence(timeout: 30))
        tap("新しく作る"); choose("ノート"); tap("作成", timeout: 10)
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(2)
        take("ボールペン")
        // Each letter as it is written, stroke by stroke, in a field of 100 by 100.
        let letters: [[[CGFloat]]] = [
            [[24, 10, 24, 92], [24, 11, 76, 10, 76, 92], [24, 49, 75, 49], [24, 88, 75, 88]],
            [[10, 30, 90, 29], [50, 5, 50, 96], [48, 31, 34, 58, 8, 80], [52, 31, 68, 58, 93, 78], [33, 72, 67, 72]],
        ]
        pencil(letters.enumerated().flatMap { i, strokes in strokes.map { path in
            stride(from: 0, to: path.count, by: 2).map { CGPoint(x: 220 + CGFloat(i)*62 + path[$0]*0.54, y: 480 + path[$0+1]*0.54) }
        } })
        let written = CGRect(x: 216, y: 476, width: 124, height: 62), unmarked = dark(written, below: 250)
        XCTAssertGreaterThan(unmarked, 400)
        shot("h-00-written")
        tap("ホーム", timeout: 10)
        let field = { (name: String) in self.app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND elementType IN %@", name,
            [XCUIElement.ElementType.searchField, .textField].map { NSNumber(value: $0.rawValue) })).firstMatch }
        XCTAssertTrue(field("すべてを検索").waitForExistence(timeout: 10))
        field("すべてを検索").tap()
        field("すべてを検索").typeText("日本")
        // Nothing but these letters says it: the note has no text, and its name is another one.
        XCTAssertTrue(app.staticTexts["検索結果"].waitForExistence(timeout: 10))
        XCTAssertTrue(note("無題のノート").waitForExistence(timeout: 90), "it was not read")
        shot("h-01-found")
        note("無題のノート").tap()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        let until = Date(timeIntervalSinceNow: 5)
        while dark(written, below: 250) < 3*unmarked, until > .now { usleep(100_000) }
        shot("h-02-opened")
        XCTAssertGreaterThan(dark(written, below: 250), 3*unmarked, "the letters have their mark")
        // Within the note the same letters are found with its own search.
        tap("検索")
        XCTAssertTrue(field("検索").waitForExistence(timeout: 5))
        field("検索").typeText("本")
        XCTAssertTrue(app.staticTexts["1 件"].waitForExistence(timeout: 20))
        tap("次を検索")
        XCTAssertTrue(app.staticTexts["1 / 1 件"].waitForExistence(timeout: 5))
        shot("h-03-in-the-note")
    }

    /// The file waits in the temporary folder of the app while the system asks where to put it.
    func testPDFHasThePaperAndTheInk() {
        start()
        if !control("新しく作る").waitForExistence(timeout: 8) { tap("ホーム", timeout: 20) }
        for (kind, paper) in [("ノート", "コーネル"), ("ホワイトボード", "ドット")] {
            tap("新しく作る", timeout: 20)
            sleep(1); choose(kind); choose(paper)
            tap("作成")
            XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
            sleep(2)
            writeWithFinger()
            drag(400, 500, 700, 700)
            take("蛍光ペン")
            drag(400, 800, 700, 820)
            take("ボールペン")
            writeWithFinger()
            tap("その他"); choose("出力する…"); choose("PDF")
            let save = control("出力する")
            XCTAssertTrue(save.waitForExistence(timeout: 15))
            sleep(2); shot("p-\(kind)-preview")
            save.tap()
            sleep(4); shot("p-\(kind)-place")
            app.terminate()
            app.launch()
            // The first touch takes only the logo of the start away, if that still lies over the note.
            tap("ホーム", timeout: 20)
            if !control("新しく作る").waitForExistence(timeout: 5) { tap("ホーム") }
        }
    }

    /// Another app hands over a PDF, and the app starts with it. A long one takes longer to come in than a first screen may take: how
    /// far it is stays in sight until the note is there, and nothing says that the app could not be opened.
    func testALongPDFWhichStartsTheAppShowsHowFarItIs() throws {
        let pdf = FileManager.default.temporaryDirectory.appending(path: "長い資料.pdf"), pages = 100
        try UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 595, height: 842)).writePDF(to: pdf) { context in
            for page in 1...pages {
                context.beginPage()
                for line in 0..<40 { UIRectFill(CGRect(x: 50, y: 60 + line*18, width: 120 + (page*37 + line*61) % 370, height: 2)) }
            }
        }
        // The folders of the app and of the test lie beside each other in a simulator.
        app.launchEnvironment["SIGMA_UI_OPEN"] = "../../\(URL(filePath: NSHomeDirectory()).lastPathComponent)/tmp/\(pdf.lastPathComponent)"
        start()
        let began = Date(), failed = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "画面を開けませんでした")).firstMatch
        XCTAssertTrue(control("キャンセル").waitForExistence(timeout: 15))
        sleep(1); shot("l-04-pdf-comes-in")
        while control("キャンセル").exists, Date().timeIntervalSince(began) < 180 {
            guard !failed.exists else { shot("l-05-pdf-failed"); XCTFail("it is still coming in"); break }
        }
        let took = Date().timeIntervalSince(began)
        XCTAssertGreaterThan(took, 17, "the first screen is due after 15 seconds")
        XCTAssertTrue(control("書く").waitForExistence(timeout: 30))
        XCTAssertFalse(failed.exists)
        record("\(pages) ページの PDF で起動", Int(took), "秒")
        sleep(2); shot("l-05-pdf-is-there")
    }

    func testBoardGrowsAndZooms() throws {
        start()
        if !control("新しく作る").waitForExistence(timeout: 8) { tap("ホーム", timeout: 20) }
        tap("新しく作る", timeout: 20)
        choose("ホワイトボード")
        sleep(1); shot("l-06-board-dialog")
        tap("作成")
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(2)
        writeWithFinger()
        drag(200, 500, 600, 700); drag(200, 700, 600, 500)
        writeWithFinger()
        sleep(1); shot("l-07-board")
        try fingers(at: CGPoint(x: 400, y: 600), from: 300, to: 150)
        sleep(1); shot("l-08-board-small")
        nothingWasUndone()
        tap("その他"); sleep(1); shot("l-09-board-more")
        choose("全体を表示")
        sleep(1); shot("l-10-board-all")
    }

    func testTwoFingersZoomWhereTheyAre() throws {
        start()
        makeNote()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(2)
        writeWithFinger()
        drag(500, 800, 700, 1000)
        writeWithFinger()
        shot("l-11-before-zoom")
        try fingers(at: CGPoint(x: 600, y: 900), from: 100, to: 200)
        sleep(1); shot("l-12-zoomed")
        nothingWasUndone()
        try fingers(at: CGPoint(x: 600, y: 900), from: 200, to: 100)
        sleep(1); shot("l-13-back")
        try fingers(at: CGPoint(x: 400, y: 600), from: 300, to: 130)
        sleep(1); shot("l-14-small")
        XCTAssertTrue(control("書く").isHittable)
    }
}
