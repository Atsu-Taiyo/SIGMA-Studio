import XCTest

/// Everything which can be pressed, pressed with the pencil alone. Only the paper is a place to write.
/// Uninstall the app first, and use a simulator without other notes.
@MainActor
final class PencilControlTests: UXMeasure {
    private func any(_ name: String) -> XCUIElementQuery {
        app.descendants(matching: .any).matching(Self.named(name))
    }
    private func shown(_ name: String, within timeout: TimeInterval = 5) -> XCUIElement? {
        guard any(name).firstMatch.waitForExistence(timeout: timeout) else { return nil }
        // The library is there already while the logo of the start still lies over it.
        let until = Date(timeIntervalSinceNow: timeout)
        repeat {
            if let item = any(name).allElementsBoundByIndex.last(where: \.isHittable) { return item }
            usleep(200_000)
        } while until > .now
        return nil
    }
    /// One tap of the pencil in the middle of the control.
    @discardableResult
    private func press(_ name: String, line: UInt = #line) -> Bool {
        guard let item = shown(name) else { XCTFail("not on the screen: \(name)", line: line); return false }
        press(at: CGPoint(x: item.frame.midX, y: item.frame.midY))
        return true
    }
    /// An item of an open list. The size reported for it is wrong, only its corner is right.
    private func pick(_ name: String, line: UInt = #line) {
        guard any(name).firstMatch.waitForExistence(timeout: 5) else { return XCTFail("not in the list: \(name)", line: line) }
        let item = any(name).firstMatch.frame
        press(at: CGPoint(x: item.minX+40, y: item.minY+12))
    }
    private func press(at p: CGPoint) { pencil([[p]]); usleep(500_000) }
    private func expect(_ name: String, after what: String, line: UInt = #line) {
        XCTAssertNotNil(shown(name), "\(what) → \(name)", line: line)
    }
    private func gone(_ name: String, after what: String, line: UInt = #line) {
        XCTAssertTrue(any(name).firstMatch.waitForNonExistence(timeout: 4), "\(what) → \(name)", line: line)
    }
    private func isOn(_ name: String) -> Bool { control(name).exists && control(name).value as? String == "1" }
    private func note() {
        press("新しく作る"); press("ノート"); press("作成")
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(2)
        pen()
    }
    private func pen() {
        if !isOn("書く") { press("書く") }
        if !isOn("ボールペン") { press("ボールペン") }
    }
    /// Below the islands with undo and the settings of the tool.
    private let paper = CGRect(x: 60, y: 200, width: 700, height: 860)

    func testLibraryAndItsDialogs() {
        start()
        XCTAssertNotNil(shown("新しく作る", within: 30))
        // The dialog for something new: pictures, choices, the name, and both ways out.
        press("新しく作る"); press("ノート"); expect("作成", after: "新しく作る")
        press("ホワイトボード"); expect("背景", after: "ホワイトボード")
        press("ノート"); expect("大きさ", after: "ノート")
        press("方眼"); press("横"); press("縦")
        let field = app.textFields.firstMatch
        press(at: CGPoint(x: field.frame.midX, y: field.frame.midY))
        field.typeText("Physics")
        press("閉じる"); gone("作成", after: "閉じる")
        note()
        press("ホーム"); expect("編集画面に戻る", after: "ホーム")
        press("サイドバーを閉じる"); expect("サイドバーを開く", after: "サイドバーを閉じる"); press("サイドバーを開く")
        press("新しい順"); press("名前順"); expect("名前順", after: "並べ替え")
        press("新しく作る"); press("新しいフォルダ"); expect("作成", after: "新しいフォルダ"); press("作成"); gone("作成", after: "作成")
        press("無題のノート の操作"); press("ブックマークに追加")
        press("ブックマーク"); expect("無題のノート", after: "ブックマーク"); press("このiPad内")
        press("無題のノート の操作"); press("名前を変更"); expect("閉じる", after: "名前を変更"); press("閉じる"); gone("閉じる", after: "閉じる")
        press("無題のノート の操作"); press("複製"); expect("無題のノート のコピー", after: "複製")
        press("無題のノート のコピー の操作"); press("移動"); expect("新しいフォルダ", after: "移動"); press("新しいフォルダ")
        gone("無題のノート のコピー", after: "移動")
        press("無題のノート の操作"); press("削除"); expect("削除する", after: "削除"); press("キャンセル"); gone("削除する", after: "キャンセル")
        shot("k-library")
        press("編集画面に戻る"); sleep(1)
        XCTAssertEqual(ink(paper), 0, "nothing was drawn on the paper under the dialogs")
    }

    func testToolsAndTheirMenus() {
        start()
        XCTAssertNotNil(shown("新しく作る", within: 30))
        note()
        expect("万年筆", after: "書く"); press("万年筆"); XCTAssertTrue(isOn("万年筆"))
        press("色 4"); press("ボールペン"); XCTAssertFalse(isOn("万年筆"))
        press("色 2"); XCTAssertTrue(isOn("色 2"))
        press("太さ 6"); XCTAssertTrue(isOn("太さ 6"))
        press("消しゴム"); press("消しゴムの設定"); press("部分"); press("鉛筆"); expect("消しゴムの設定（鉛筆は残る）", after: "鉛筆")
        press("すべて選ぶ"); expect("消しゴムの設定", after: "すべて選ぶ")
        press("なげなわ"); press("四角で囲む"); XCTAssertTrue(isOn("四角で囲む"))
        press("書く")
        press("その他"); press("指で書く"); XCTAssertTrue(isOn("指で書く")); shot("k-settings"); press("指で書く"); XCTAssertFalse(isOn("指で書く"))
        press("設定"); press("書く")
        press("書いた線を紙面に固定する"); press("書いた線を紙面に固定する")
        press("握る"); pick("前の道具と切り替え"); expect("指で書く", after: "前の道具と切り替え")
        press("閉じる"); press("その他")
        press("方眼"); press("無地")
        // The end of the menu is under the edge of the screen: a finger brings it up.
        if let item = shown("コメント") {
            let from = item.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -260)))
            sleep(1)
        }
        press("拡大"); press("縮小")
        press("検索"); expect("次を検索", after: "検索"); shot("k-search")
        // It lies over "…" until it is closed. The field in it has the same name as the button.
        let search = app.switches["検索"].firstMatch.frame; press(at: CGPoint(x: search.midX, y: search.midY)); gone("次を検索", after: "検索")
        press("その他"); press("コメント"); expect("コメントを追加", after: "コメント"); press("コメントを閉じる")
        press("その他"); press("ページを追加"); sleep(1)
        press("その他"); press("出力する…"); expect("出力する", after: "出力する…"); press("PDF"); sleep(2); shot("k-pdf")
        let above = XCUIScreen.main.screenshot().pngRepresentation
        pencil([[CGPoint(x: 420, y: 900), CGPoint(x: 420, y: 400)]]); sleep(1)
        XCTAssertNotEqual(above, XCUIScreen.main.screenshot().pngRepresentation, "the pencil scrolls what is not paper")
        press("閉じる"); gone("出力する", after: "閉じる")
        press("ページ一覧"); expect("2 ページ", after: "ページを追加"); press("1 ページ")
        // The open list and the row of its tabs have the same name as the button which closes it.
        let list = control("ページ一覧").frame; press(at: CGPoint(x: list.midX, y: list.midY)); gone("2 ページ", after: "ページ一覧")
        XCTAssertEqual(ink(paper), 0, "nothing was drawn on the paper under the menus")
    }

    /// The file moves while the last change is still on its way into it.
    func testTheOpenNoteIsRenamedWhileItIsWritten() {
        start()
        XCTAssertNotNil(shown("新しく作る", within: 30))
        note()
        var name = "無題のノート"
        for i in 1...5 {
            let y = 260+CGFloat(i)*90
            pencil([(0...30).map { CGPoint(x: 200+CGFloat($0)*8, y: y+20*sin(CGFloat($0)/3)) }])
            press("その他"); press("名前を変更"); expect("閉じる", after: "名前を変更")
            // The name is chosen as a whole, so that typing replaces it.
            name += "\(i)"; app.typeText(name); press("閉じる")
            XCTAssertFalse(any("同期に競合があります。別名で保存してください").firstMatch.waitForExistence(timeout: 2), "rename \(i)")
            expect(name, after: "the name")
        }
        let written = ink(paper)
        shot("k-renamed")
        app.terminate(); app.launch()
        expect(name, after: "opened again"); sleep(2)
        XCTAssertEqual(Double(ink(paper)), Double(written), accuracy: 40, "every stroke is in the file")
        press("ホーム"); expect(name, after: "ホーム")
        XCTAssertNil(shown("無題のノート", within: 1), "one file, under its new name")
        shot("k-renamed-library")
    }

    /// The page asks the system for a picture, which offers the camera where there is one.
    func testAPictureForTheText() {
        start()
        XCTAssertNotNil(shown("新しく作る", within: 30))
        note()
        press("テキスト・数式"); press("書式・数式ツール"); sleep(2); shot("k-tools")
        press("挿入"); shot("k-insert"); press("画像")
        XCTAssertNotNil(shown("写真ライブラリ"), "画像"); shot("k-picture")
        press(at: CGPoint(x: 400, y: 1000)); sleep(1)
        XCTAssertEqual(app.state, .runningForeground)
    }

    /// Text is written with the keyboard or by hand, where the pencil has put the insertion line.
    func testTextOnThePaper() {
        start()
        XCTAssertNotNil(shown("新しく作る", within: 30))
        note()
        press("その他"); press("名前を変更"); XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3), "the name")
        // Closed in the middle of the name: what was typed is the name.
        app.typeText("Limits"); press("閉じる"); expect("Limits", after: "the name")
        press("テキスト・数式"); press(at: CGPoint(x: 300, y: 218))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 3), "the first line")
        app.typeText("limit"); sleep(1); shot("k-text")
        XCTAssertGreaterThan(ink(paper), 60)
    }

    /// Signing in, the shared materials and the account, with a service that does not answer. Nobody signs in here.
    func testTheAccountOfSIGMA() throws {
        app.launchEnvironment["SIGMA_COLLABORATION_URL"] = "http://127.0.0.1:9"
        app.launchEnvironment["SIGMA_SUPABASE_URL"] = "http://127.0.0.1:9"
        app.launchEnvironment["SIGMA_SUPABASE_ANON_KEY"] = "sb_publishable_test"
        start()
        XCTAssertNotNil(shown("新しく作る", within: 30))
        press("SIGMAにログイン")
        let asked = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.firstMatch
        XCTAssertTrue(asked.waitForExistence(timeout: 10), "the system asks before it opens the sign-in"); shot("k-sign-in")
        asked.buttons.element(boundBy: 0).tap(); sleep(1)
        expect("SIGMAにログイン", after: "not signing in")
        app.terminate()
        try signedIn(); app.launch()
        XCTAssertNotNil(shown("共有アイテム", within: 30))
        press("共有アイテム"); expect("更新", after: "共有アイテム"); press("更新"); shot("k-shared")
        press("このiPad内"); expect("新しく作る", after: "このiPad内")
        press("花子のアカウント"); shot("k-account"); pick("アカウントを削除"); expect("キャンセル", after: "アカウントを削除"); shot("k-delete-account")
        press("キャンセル"); gone("キャンセル", after: "キャンセル")
        press("花子のアカウント"); pick("ログアウト"); expect("SIGMAにログイン", after: "ログアウト")
    }
    /// A session of nobody, taken only by a Debug build whose service is on this Mac.
    private func signedIn() throws {
        let session = URL(filePath: "/tmp/sigma-note-session-\(ProcessInfo.processInfo.processIdentifier).json")
        try JSONSerialization.data(withJSONObject: ["access_token": String(repeating: "a", count: 24), "refresh_token": "b", "expires_in": 3600,
            "user": ["id": "00000000-0000-4000-8000-0000000000a1", "email": "hanako@example.test", "user_metadata": ["full_name": "花子"]]]).write(to: session)
        app.launchEnvironment["SIGMA_UI_SESSION"] = session.path
    }

    /// `SIGMA_AI_MOCK`: the address of `tests/ai-gateway-mock.mjs`, which answers for SIGMA AI.
    private func reachSigmaAI() throws {
        guard let gateway = ProcessInfo.processInfo.environment["SIGMA_AI_MOCK"] else { throw XCTSkip("Needs the stand-in for the gateway") }
        app.launchEnvironment["SIGMA_COLLABORATION_URL"] = "http://127.0.0.1:9"
        app.launchEnvironment["SIGMA_SUPABASE_URL"] = "http://127.0.0.1:9"
        app.launchEnvironment["SIGMA_SUPABASE_ANON_KEY"] = "sb_publishable_test"
        app.launchEnvironment["SIGMA_AI_GATEWAY_URL"] = gateway
        try signedIn()
    }

    /// From the lasso to a graph in the note. The stand-in answers with one (`graph`).
    func testAskingAboutTheLasso() throws {
        try reachSigmaAI()
        start()
        XCTAssertNotNil(shown("新しく作る", within: 30))
        note()
        pencil([(0...40).map { CGPoint(x: 200+CGFloat($0)*6, y: 300+30*sin(CGFloat($0)/3)) }])
        press("なげなわ")
        if !isOn("自由に囲む") { press("自由に囲む") }
        pencil([[CGPoint(x: 170, y: 240), CGPoint(x: 480, y: 240), CGPoint(x: 480, y: 360), CGPoint(x: 170, y: 360), CGPoint(x: 170, y: 240)]]); sleep(1)
        press("SIGMA AI に質問"); expect("解き方を教えて", after: "SIGMA AI に質問"); shot("k-ask-1")
        press("そのほかの方法"); expect("ほかのAIアプリに渡す", after: "そのほかの方法"); press(at: CGPoint(x: 60, y: 700)); sleep(1)
        press("解き方を教えて")
        XCTAssertNotNil(shown("ノートに入れる", within: 20), "the answer has made a part"); shot("k-ask-2")
        press("ノートに入れる"); expect("ノートに入れました", after: "ノートに入れる")
        press("閉じる"); gone("解き方を教えて", after: "閉じる"); sleep(1); shot("k-ask-3")
        press("取り消す"); sleep(1); shot("k-ask-4")
    }

    /// Handwriting becomes a formula in its place, which opens to be written in, and comes back. The stand-in answers with the TeX (`convert`).
    func testHandwritingBecomesAFormula() throws {
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
        try reachSigmaAI()
        start()
        XCTAssertNotNil(shown("新しく作る", within: 30))
        note()
        // x = 1/2, with room for a formula which is wider.
        pencil([[at(200, 320), at(240, 370)], [at(240, 320), at(200, 370)], [at(270, 338), at(310, 338)], [at(270, 354), at(310, 354)],
                [at(400, 290), at(400, 332)], [at(340, 345), at(560, 345)], [at(385, 362), at(400, 356), at(412, 368), at(385, 400), at(415, 400)]])
        let written = CGRect(x: 190, y: 280, width: 380, height: 130), before = ink(written)
        press("なげなわ")
        if !isOn("自由に囲む") { press("自由に囲む") }
        pencil([[at(160, 260), at(600, 260), at(600, 430), at(160, 430), at(160, 262)]]); sleep(1)
        press("数式に変換"); expect("変換する", after: "数式に変換"); shot("k-formula-1")
        press("変換する")
        XCTAssertNotNil(shown("手書きに戻す", within: 20), "the formula is there"); sleep(1); shot("k-formula-2")
        XCTAssertGreaterThan(ink(written), 200, "in the place of the handwriting")
        // It is chosen already, so one tap opens it.
        press(at: at(250, 345)); XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "it is written in"); shot("k-formula-3")
        press(at: at(700, 700)); sleep(1)
        press("取り消す"); sleep(1); shot("k-formula-4")
        XCTAssertEqual(Double(ink(written)), Double(before), accuracy: 40, "one step brings the handwriting back")
    }

    /// A material opens without its solution, is solved on the paper and graded: with the button beside the problem, and after the lasso
    /// went around the answer. The stand-in finds the first row wrong (`grade`).
    func testAnAnswerIsGraded() throws {
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
        func reads(_ text: String) -> Bool { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.exists }
        try reachSigmaAI()
        start(with: #"""
        {"type":"problem","id":"q_1","tags":[],"lead":[],"prompt":[{"type":"paragraph","id":"q_1_a","children":[{"type":"text","text":"方程式 "},{"type":"mathInline","id":"m_1","tex":"2x+1=7","display":"inline"},{"type":"text","text":" を解け。"}]}],"hints":[],"solution":[{"type":"paragraph","id":"q_1_s","children":[{"type":"text","text":"両辺から1を引いて "},{"type":"mathInline","id":"m_2","tex":"2x=6","display":"inline"}]}]},{"type":"paragraph","id":"p_1","children":[{"type":"text","text":""}]}
        """#, named: "確認テスト")
        guard let mark = shown("問1を採点", within: 30)?.frame else { return XCTFail("the button beside the problem") }
        XCTAssertTrue(reads("を解け")); XCTAssertFalse(reads("両辺から"), "the solution is not given away")
        sleep(1); pen()
        // 2x = 8, and below it x = 4.
        let x = CGFloat(150), y = mark.maxY + 80, z = y + 70
        pencil([[at(x, y+8), at(x+12, y), at(x+22, y+10), at(x, y+34), at(x+24, y+34)], [at(x+36, y+12), at(x+54, y+34)], [at(x+54, y+12), at(x+36, y+34)],
                [at(x+74, y+18), at(x+94, y+18)], [at(x+74, y+28), at(x+94, y+28)],
                [at(x+130, y+4), at(x+116, y+2), at(x+114, y+12), at(x+130, y+22), at(x+126, y+34), at(x+114, y+32), at(x+116, y+20), at(x+130, y+4)],
                [at(x+36, z+12), at(x+54, z+34)], [at(x+54, z+12), at(x+36, z+34)], [at(x+74, z+18), at(x+94, z+18)], [at(x+74, z+28), at(x+94, z+28)],
                [at(x+124, z), at(x+112, z+22), at(x+134, z+22)], [at(x+126, z+10), at(x+126, z+36)]])
        let written = CGRect(x: x-10, y: y-10, width: 160, height: z-y+56), before = ink(written)
        press("問1を採点"); expect("採点する", after: "問1を採点"); shot("k-grade-1")
        press("採点する")
        XCTAssertNotNil(shown("1行目に間違いがあります", within: 20), "the first row is wrong"); expect("符号のミス", after: "採点する"); sleep(1); shot("k-grade-2")
        press("閉じる"); gone("1行目に間違いがあります", after: "閉じる"); sleep(1); shot("k-grade-3")
        XCTAssertEqual(Double(ink(written)), Double(before), accuracy: 40, "the handwriting is as it was, where it was")
        press("なげなわ")
        if !isOn("自由に囲む") { press("自由に囲む") }
        pencil([[at(x-30, y-20), at(x+170, y-20), at(x+170, z+56), at(x-30, z+56), at(x-30, y-18)]]); sleep(1)
        press("採点")
        XCTAssertNotNil(shown("1行目に間違いがあります", within: 20), "the answer in the lasso is one to the problem above it"); sleep(1); shot("k-grade-4")
    }

    /// Figures drawn, taken with a tap, changed and copied, and ink and figures taken together: with the pencil alone.
    func testFiguresAndWhatIsChosen() {
        func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
        start()
        XCTAssertNotNil(shown("新しく作る", within: 30))
        note()
        press("図形"); expect("グラフ", after: "図形")
        if !isOn("線") { press("線") }
        pencil([[at(140, 320), at(340, 460)]], rest: 1.2)
        XCTAssertGreaterThan(ink(CGRect(x: 230, y: 380, width: 20, height: 20)), 0, "a line")
        press("四角形"); pencil([[at(420, 320), at(620, 460)]], rest: 1.2)
        press("円"); pencil([[at(220, 600), at(290, 670)]])
        press("グラフ"); pencil([[at(400, 540), at(660, 760)]])
        press("ほかの図形"); expect("球", after: "ほかの図形"); shot("k-figure-list"); press("折れ線")
        pencil([[at(120, 860), at(220, 800)]]); pencil([[at(320, 880)]]); pencil([[at(420, 820)]])
        expect("完了", after: "points of a line"); shot("k-figure-points"); press("完了"); gone("完了", after: "完了")
        shot("k-figures")
        // A tap on a side takes the figure. The room inside it moves it.
        press(at: at(420, 380)); expect("複製", after: "a tap on the figure"); shot("k-figure-chosen")
        pencil([[at(520, 390), at(560, 430)]]); sleep(1)
        XCTAssertGreaterThan(ink(CGRect(x: 455, y: 400, width: 10, height: 20)), 0, "it was moved")
        XCTAssertEqual(ink(CGRect(x: 416, y: 435, width: 8, height: 20)), 0, "and is not at the old place")
        press("枠線"); shot("k-figure-color"); press("#3b6ef7"); gone("#3b6ef7", after: "#3b6ef7")
        // Down here nothing is written or drawn, and the first tap lets go of the figure.
        press(at: at(700, 1000)); gone("複製", after: "a tap beside it")
        press("書く"); pencil([(0...30).map { at(150+CGFloat($0)*5, 520+12*sin(CGFloat($0)/3)) }])
        press("なげなわ")
        if !isOn("自由に囲む") { press("自由に囲む") }
        pencil([[at(110, 490), at(350, 490), at(350, 700), at(110, 700), at(110, 492)]]); sleep(1)
        expect("SIGMA AI に質問", after: "なげなわ"); shot("k-chosen-together")
        press("その他"); expect("本文に挿入", after: "その他"); shot("k-chosen-more"); press(at: at(700, 1040)); sleep(1)
        if shown("コピー", within: 1) == nil { pencil([[at(110, 490), at(350, 490), at(350, 700), at(110, 700), at(110, 492)]]); sleep(1) }
        press("コピー"); press(at: at(700, 1040)); gone("複製", after: "a tap beside it")
        press(at: at(560, 960)); expect("ペースト", after: "a tap on free paper"); shot("k-paste"); press("ペースト"); sleep(1)
        XCTAssertGreaterThan(ink(CGRect(x: 440, y: 850, width: 240, height: 220)), 200, "the copy"); shot("k-pasted")
        press("削除"); sleep(1)
        XCTAssertEqual(ink(CGRect(x: 440, y: 850, width: 240, height: 220)), 0, "the copy is gone")
        app.terminate(); app.launch(); XCTAssertTrue(control("書く").waitForExistence(timeout: 30)); sleep(2); shot("k-figures-again")
        XCTAssertGreaterThan(ink(CGRect(x: 230, y: 380, width: 20, height: 20)), 0, "kept in the file")
        XCTAssertGreaterThan(ink(CGRect(x: 455, y: 400, width: 10, height: 20)), 0, "where it was moved to")
    }

    func testWhatLiesOnThePaper() {
        start()
        XCTAssertNotNil(shown("新しく作る", within: 30))
        note()
        pencil([(0...40).map { CGPoint(x: 200+CGFloat($0)*6, y: 500+30*sin(CGFloat($0)/3)) }])
        let written = ink(paper)
        XCTAssertGreaterThan(written, 400)
        press("なげなわ")
        if !isOn("自由に囲む") { press("自由に囲む") }
        let around = [CGPoint(x: 170, y: 440), CGPoint(x: 480, y: 440), CGPoint(x: 480, y: 560), CGPoint(x: 170, y: 560), CGPoint(x: 170, y: 440)]
        pencil([around]); sleep(1)
        press("複製"); shot("k-lasso"); press("削除"); sleep(1)
        pencil([around]); sleep(1)
        press("SIGMA AI に質問"); expect("そのほかの方法", after: "SIGMA AI に質問"); shot("k-question")
        press("閉じる"); gone("そのほかの方法", after: "閉じる")
        press("書く")
        XCTAssertEqual(Double(ink(paper)), Double(written), accuracy: 40, "the stroke is as it was")
    }
}
