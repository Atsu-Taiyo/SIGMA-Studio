import XCTest
@MainActor
final class ZLookTests: UXMeasure {
    let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    func both(_ name: String) {
        sleep(1); shot("r18-" + name + "-p")
        XCUIDevice.shared.orientation = .landscapeLeft; sleep(2); shot("r18-" + name + "-l")
        XCUIDevice.shared.orientation = .portrait; sleep(2)
    }
    func see(_ name: String) { sleep(1); shot("r18-" + name) }
    func library() { start(); XCTAssertTrue(control("新しく作る").waitForExistence(timeout: 30)); sleep(3) }
    func newNote() { start(); makeNote(); XCTAssertTrue(control("書く").waitForExistence(timeout: 20)); sleep(2) }
    func openNote(_ name: String) {
        let note = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND NOT label ENDSWITH %@", name, "の操作")).firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 30)); note.tap()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 40)); sleep(4)
    }
    func any(_ label: String) -> XCUIElement? {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).allElementsBoundByIndex.last(where: \.isHittable)
    }
    var pickerCancel: XCUIElement { app.buttons.matching(NSPredicate(format: "label IN %@", ["キャンセル", "Cancel"])).firstMatch }
    var place: XCUIElement { app.buttons.matching(NSPredicate(format: "label IN %@", ["保存", "Save", "移動", "Move"])).firstMatch }
    /// Into the folder of the app, in the chooser of the system.
    func pick(_ name: String) {
        let file = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
        for folder in ["このiPad内", "On My iPad", "sigma note"] where !file.waitForExistence(timeout: 3) { any(folder)?.tap(); sleep(1) }
        XCTAssertTrue(file.waitForExistence(timeout: 5), "the file \(name)")
        file.tap()
    }
    func english(_ on: Bool) {
        tap(on ? "その他" : "More"); sleep(1); tap(on ? "設定" : "Settings"); sleep(1)
    }

    /// Both dialogs, each kind, in both orientations and languages.
    func testDialogs() {
        library()
        tap("新しく作る"); both("home-new")
        choose("取り込む…"); both("home-import")
        for kind in ["Goodnotes", "PowerPoint", "TeX", "画像", "sigmaファイル", "テキスト"] { choose(kind); see("home-import-" + kind) }
        choose("PDF"); XCTAssertFalse(app.buttons["取り込む"].isEnabled, "nothing is chosen yet")
        tap("閉じる"); sleep(1)
        makeNote(); XCTAssertTrue(control("書く").waitForExistence(timeout: 20)); sleep(2)
        take("ボールペン")
        pencil([[CGPoint(x: 200, y: 400), CGPoint(x: 560, y: 430)]])
        tap("その他"); see("note-more"); choose("出力する…"); choose("PDF"); sleep(3); both("note-export-pdf")
        for kind in ["TeX", "sigmaファイル", "テキストでコピー"] { choose(kind); sleep(2); see("note-export-" + kind) }
        tap("閉じる"); sleep(1)
        tap("その他"); choose("取り込む…"); choose("PDF"); both("note-import")
        tap("閉じる"); sleep(1)
        tap("その他"); tap("設定"); sleep(1)
        for name in ["用紙と余白", "見る"] { tap(name); both("settings-" + name) }
        // The language is where the settings have it.
        for name in ["見る", "書く", "SIGMA AI", "新規ノート"] where !control("English").exists { tap(name); sleep(1) }
        XCTAssertTrue(tap("English")); sleep(2)
        see("en-settings")
        tap("Close"); sleep(1)
        XCTAssertTrue(tap("More") || tap("その他")); see("en-note-more")
        if any("Export…") != nil { choose("Export…"); choose("PDF"); sleep(3); both("en-note-export"); tap("Close"); sleep(1); tap("More") }
        if any("Import…") != nil { choose("Import…"); choose("PDF"); both("en-note-import"); tap("Close"); sleep(1) }
        print("UXMETRIC controls", visibleControls())
    }

    /// Steps 2 and 6: the chooser called off in both ways, then a PDF with room on the right and below.
    func testImportCalledOffAndRoom() {
        for (n, room) in ["右", "下"].enumerated() {
            library()
            tap("新しく作る"); choose("取り込む…"); choose("PDF"); choose(room)
            if n == 0 {
                tap("ファイルを選ぶ"); XCTAssertTrue(pickerCancel.waitForExistence(timeout: 20)); see("picker")
                pickerCancel.tap(); XCTAssertTrue(pickerCancel.waitForNonExistence(timeout: 10)); see("picker-cancelled")
                XCTAssertTrue(control("ファイルを選ぶ").isEnabled)
                tap("ファイルを選ぶ"); XCTAssertTrue(pickerCancel.waitForExistence(timeout: 20), "it opens again after Cancel"); sleep(2)
                let top = pickerCancel.frame
                drag(app.frame.midX, top.minY+4, app.frame.midX, app.frame.maxY-20)
                XCTAssertTrue(pickerCancel.waitForNonExistence(timeout: 10), "swiped down"); sleep(4); see("picker-swiped")
            }
            tap("ファイルを選ぶ"); XCTAssertTrue(pickerCancel.waitForExistence(timeout: 20), "it opens again")
            pick("教材")
            XCTAssertTrue(control("別のファイルを選ぶ").waitForExistence(timeout: 30)); sleep(2); both("room-\(n)-chosen")
            tap("取り込む")
            XCTAssertTrue(control("書く").waitForExistence(timeout: 40)); sleep(4)
            see("room-\(n)-note"); tap("ページ一覧"); see("room-\(n)-pages"); tap("ページ一覧"); sleep(1)
            tap("ホーム"); sleep(4); see("room-\(n)-home")
            app.terminate()
        }
    }

    /// Steps 3 and 4: a PDF whose place is swiped away and chosen again, and a sigma file into Files.
    func testExportCalledOffAndSaved() {
        newNote(); take("ボールペン")
        pencil([[CGPoint(x: 200, y: 400), CGPoint(x: 560, y: 430)]])
        take("テープ"); pencil([[CGPoint(x: 200, y: 520), CGPoint(x: 560, y: 520)]]); sleep(1)
        tap("その他"); choose("出力する…"); choose("PDF"); sleep(3)
        choose("テープを外す"); sleep(2); see("export-tape")
        app.buttons["出力する"].tap(); XCTAssertTrue(place.waitForExistence(timeout: 60)); sleep(2); see("export-place")
        drag(app.frame.midX, place.frame.minY+4, app.frame.midX, app.frame.maxY-20)
        XCTAssertTrue(place.waitForNonExistence(timeout: 10), "swiped down"); sleep(4); see("export-swiped")
        XCTAssertTrue(app.buttons["出力する"].isEnabled)
        app.buttons["出力する"].tap(); XCTAssertTrue(place.waitForExistence(timeout: 60), "again"); sleep(2)
        for folder in ["このiPad内", "On My iPad", "sigma note"] { any(folder)?.tap(); sleep(1) }
        place.tap(); XCTAssertTrue(place.waitForNonExistence(timeout: 30)); sleep(2); see("export-saved")
        XCTAssertFalse(app.buttons["出力する"].exists, "the dialog is done")
        tap("その他"); choose("出力する…"); see("export-last-format"); choose("sigmaファイル"); sleep(1)
        app.buttons["出力する"].tap(); sleep(4); see("export-share")
        let files = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR label CONTAINS %@", "に保存", "Save to Files")).firstMatch
        XCTAssertTrue(files.waitForExistence(timeout: 10)); files.tap()
        XCTAssertTrue(place.waitForExistence(timeout: 20)); sleep(2)
        for folder in ["このiPad内", "On My iPad", "sigma note"] { any(folder)?.tap(); sleep(1) }
        see("export-share-place"); place.tap(); sleep(3); see("export-share-saved")
    }

    /// Step 5: pictures from the photos and from the files, HEIC.
    func testPictures() {
        newNote()
        tap("その他"); choose("取り込む…"); choose("画像"); tap("ファイルを選ぶ"); sleep(2); see("image-menu")
        print("UXMETRIC menu", app.buttons.allElementsBoundByIndex.map(\.label).suffix(12))
        let photos = app.buttons.matching(NSPredicate(format: "label IN %@", ["写真ライブラリ", "Photo Library"])).firstMatch
        XCTAssertTrue(photos.waitForExistence(timeout: 5)); photos.tap()
        let photo = app.images.matching(identifier: "PXGGridLayout-Info").firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 20)); sleep(3)
        photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap(); sleep(2); see("image-photos")
        let add = app.buttons.matching(NSPredicate(format: "label IN %@", ["完了", "追加", "Done", "Add"])).firstMatch
        if add.exists, add.isEnabled { add.tap() }
        sleep(4); see("image-chosen")
        XCTAssertTrue(app.buttons["取り込む"].isEnabled)
        app.buttons["取り込む"].tap(); sleep(6); see("image-in-note")
        tap("その他"); choose("取り込む…"); see("image-again"); choose("画像"); tap("ファイルを選ぶ"); sleep(2)
        let files = app.buttons.matching(NSPredicate(format: "label IN %@", ["ファイルを選択", "Choose File", "Choose Files"])).firstMatch
        XCTAssertTrue(files.waitForExistence(timeout: 5)); files.tap(); sleep(3)
        pick("ノート写真"); sleep(1)
        let open = app.buttons.matching(NSPredicate(format: "label IN %@", ["開く", "Open", "完了", "Done"])).firstMatch
        if open.exists, open.isHittable { open.tap() }
        sleep(4); see("heic-chosen"); choose("新しいノート"); app.buttons["取り込む"].tap(); sleep(8); see("heic-in-note")
    }

    /// The list of the pages and the covers beside the paper.
    func testPagesAndCovers() {
        library(); sleep(4); see("covers"); openNote("問題集"); see("problems-paper")
        tap("ページ一覧"); sleep(4); both("problems-pages")
    }

    /// The window of the app made narrow by its corner, as in Split View.
    func narrow(to width: CGFloat) {
        let f = app.windows.firstMatch.frame
        let from = board.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: f.maxX-5, dy: f.maxY-5))
        from.press(forDuration: 0.3, thenDragTo: board.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: f.minX+width, dy: f.maxY-5)), withVelocity: 300, thenHoldForDuration: 0.5)
        sleep(3); print("UXMETRIC window", app.windows.firstMatch.frame)
    }
    func testNarrow() {
        library(); narrow(to: 420); see("narrow-home")
        tap("新しく作る"); see("narrow-new"); choose("取り込む…"); see("narrow-import"); tap("閉じる"); sleep(1)
        makeNote(); XCTAssertTrue(control("書く").waitForExistence(timeout: 20)); sleep(2)
        tap("その他"); see("narrow-more"); choose("出力する…"); choose("PDF"); sleep(3); see("narrow-export")
        choose("sigmaファイル"); see("narrow-export-sigma"); tap("閉じる"); sleep(1)
        tap("その他"); tap("設定"); see("narrow-settings"); tap("用紙と余白"); see("narrow-settings-paper")
    }
    /// Step 7: a file dragged out of Files onto the open dialog.
    func testDropOnTheDialog() {
        library(); narrow(to: 420)
        tap("新しく作る"); choose("取り込む…"); choose("PDF"); see("drop-0")
        let files = XCUIApplication(bundleIdentifier: "com.apple.DocumentsApp")
        files.launch(); sleep(3); see("drop-1")
        print("UXMETRIC files", files.windows.firstMatch.frame, app.windows.firstMatch.frame)
    }
}
