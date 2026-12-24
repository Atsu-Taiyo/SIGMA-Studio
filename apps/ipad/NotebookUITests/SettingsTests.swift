import XCTest

/// The settings from "…", and the header of the page from a tap at its upper edge. An app without other notes.
@MainActor
final class SettingsTests: UXMeasure {
    func open() {
        start()
        makeNote()
        XCTAssertTrue(control("挿入").waitForExistence(timeout: 20))
        sleep(2)
    }

    /// The upper edge of the page lies under the islands until a finger pulls it down.
    func pullThePageOut() {
        drag(400, 500, 400, 640)
        sleep(2)
        shot("header-0-pulled")
    }

    func testEverySettingOpensAndIsKept() {
        open()
        tap("その他"); XCTAssertTrue(tap("設定"))
        XCTAssertTrue(control("用紙と余白").waitForExistence(timeout: 6))
        for (n, name) in ["用紙と余白", "ヘッダーと番号", "背景の模様", "新規ノート", "SIGMA AI", "見る", "拡張機能", "書く"].enumerated() {
            XCTAssertTrue(tap(name), name)
            sleep(1)
            shot("settings-\(n)")
            if name == "拡張機能" {
                XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "PC の SIGMA Studio で使えます")).firstMatch.isHittable)
            }
        }
        // Changed here, it is there after the app has ended. The pen of the same name is in the island under the settings.
        func marker() -> XCUIElement { let all = app.switches.matching(Self.named("蛍光ペン")); return all.element(boundBy: all.count - 1) }
        XCTAssertEqual(marker().value as? String, "1")
        marker().tap()
        XCTAssertTrue(tap("閉じる"))
        sleep(2)
        app.terminate()
        app.launch()
        XCTAssertTrue(control("その他").waitForExistence(timeout: 20))
        sleep(2)
        tap("その他"); tap("設定"); tap("書く")
        XCTAssertEqual(marker().value as? String, "0", "the eraser leaves the highlighter")
        XCTAssertTrue(tap("閉じる"))
        sleep(1)
        // The search finds a setting by another word for it.
        tap("その他"); tap("設定")
        let search = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND elementType IN %@", "設定を検索",
            [XCUIElement.ElementType.searchField, .textField].map { NSNumber(value: $0.rawValue) })).firstMatch
        search.tap()
        search.typeText("A3")
        sleep(1)
        shot("settings-search")
        XCTAssertTrue(control("用紙と余白").exists)
        XCTAssertFalse(control("拡張機能").exists)
    }

    func testTheUpperEdgeOfThePageTakesAHeader() {
        open()
        pullThePageOut()
        let paper = CGRect(x: 60, y: 228, width: app.frame.width - 120, height: 60)
        let empty = ink(paper)
        tap("テキスト・数式")
        point(300, 240).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 6), "the header is open for writing")
        sleep(1)
        app.typeText("Physics")
        sleep(1)
        shot("header-1-written")
        tap("書く")
        sleep(2)
        shot("header-2-left")
        let written = ink(paper)
        XCTAssertGreaterThan(written, empty + 60)
        sleep(2)
        app.terminate()
        app.launch()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(3)
        shot("header-3-again")
        XCTAssertEqual(Double(ink(paper)), Double(written), accuracy: 60)
    }

    /// Nothing is put on the paper by the tap alone, and the first letters of Japanese are not cut off while the header comes to be.
    func testAHeaderIsMadeByWritingInJapanese() {
        open()
        pullThePageOut()
        let paper = CGRect(x: 60, y: 228, width: app.frame.width - 120, height: 60)
        let empty = ink(paper)
        tap("テキスト・数式")
        point(300, 240).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 6))
        sleep(1)
        tap("書く")
        sleep(2)
        shot("header-4-only-tapped")
        XCTAssertEqual(ink(paper), empty, "the tap alone leaves the paper as it was")
        tap("テキスト・数式")
        point(300, 240).tap()
        XCTAssertTrue(app.keyboards.keys["さ"].waitForExistence(timeout: 6), "this needs the kana keyboard")
        for key in ["さ", "く", "ら"] { app.keyboards.keys[key].tap() }
        sleep(1)
        shot("header-5-composing")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "value CONTAINS %@ OR label CONTAINS %@", "さくら", "さくら")).firstMatch.exists, "all three letters are there")
        tap("書く")
        sleep(2)
        shot("header-6-written")
        XCTAssertGreaterThan(ink(paper), empty + 60)
    }
}
