import XCTest

/// Counts the taps of everyday tasks and records screenshots. It only uses the
/// dedicated simulator and a freshly installed app with no personal notes.
/// Set TEST_RUNNER_SIGMA_UX_OUT to a host directory to keep the screenshots.
@MainActor
class UXMeasure: XCTestCase {
    let app = XCUIApplication(bundleIdentifier: "com.chocoschools.sigma.note")
    var taps = 0
    var rows: [String] = []

    override func setUp() {
        continueAfterFailure = true
    }

    func record(_ task: String, _ taps: Int, _ note: String = "") {
        let row = "UXMETRIC\t\(task)\t\(taps)\t\(note)"
        print(row)
        rows.append(row)
    }
    func shot(_ name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        if let dir = ProcessInfo.processInfo.environment["SIGMA_UX_OUT"] {
            try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
        }
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
    @discardableResult
    func tap(_ name: String, timeout: TimeInterval = 6) -> Bool {
        let item = control(name)
        guard item.waitForExistence(timeout: timeout), item.isHittable else {
            print("UXMISSING\t\(name)")
            return false
        }
        item.tap()
        taps += 1
        return true
    }
    /// A kind of "書く" from the row below the bar, with the tool it belongs to.
    func take(_ kind: String) {
        if control("書く").value as? String != "1" { tap("書く") }
        if control(kind).value as? String != "1" { tap(kind) }
    }
    /// The arrows are named after what comes back, as 「書いた線を戻す」, so they are found by how the name ends.
    static func named(_ name: String) -> NSPredicate {
        let end = ["取り消す": "を戻す", "やり直す": "をやり直す"][name]
        return NSPredicate(format: end == nil ? "label == %@" : "label ENDSWITH %@", end ?? name)
    }
    /// A picture to choose from. WebKit gives a radio button inside a page no kind of its own.
    func choose(_ name: String) {
        let items = app.descendants(matching: .any).matching(Self.named(name))
        XCTAssertTrue(items.firstMatch.waitForExistence(timeout: 6), name)
        guard let item = items.allElementsBoundByIndex.last(where: \.isHittable) else { XCTFail(name); return }
        item.tap()
        taps += 1
    }
    /// Turns it over in the menu. While it is on, the bar has a button of the same name, which closes the menu.
    func writeWithFinger() { tap("その他"); choose("指で書く"); tap("その他") }
    /// How the eraser works, from its settings beside the sizes: 「部分」 or 「線ごと」.
    func setEraser(_ way: String) {
        tap("消しゴム"); tap("消しゴムの設定")
        choose(way)
        tap("消しゴムの設定")
    }
    func point(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y))
    }
    func drag(_ x: CGFloat, _ y: CGFloat, _ ex: CGFloat, _ ey: CGFloat, hold: TimeInterval = 0.02) {
        point(x, y).press(forDuration: 0.08, thenDragTo: point(ex, ey), withVelocity: 500, thenHoldForDuration: hold)
    }
    /// Quick pushes go on past the end of the last page. A finger which pulls the end up and lets go leaves the next sheet there.
    func pullNextPage() {
        app.swipeUp(velocity: .fast)
        app.swipeUp(velocity: .fast)
        sleep(2)
        drag(420, 1000, 420, 560, hold: 0.4)
    }
    /// WebKit exposes a button with aria-pressed as a switch or toggle.
    static let kinds: [XCUIElement.ElementType] = [.button, .switch, .toggle, .popUpButton, .menuButton, .checkBox, .radioButton]
    /// A button that opens a menu or a dialog (aria-haspopup) has no kind at all for the tests.
    static let menus = ["新しく作る", "新しい順", "消しゴムの設定"]
    func control(_ name: String) -> XCUIElement {
        let kinds = Self.menus.contains(name) || name.hasSuffix("の操作") ? Self.kinds + [.other] : Self.kinds
        return app.descendants(matching: .any).matching(NSCompoundPredicate(andPredicateWithSubpredicates: [Self.named(name),
            NSPredicate(format: "elementType IN %@", kinds.map { NSNumber(value: $0.rawValue) })])).firstMatch
    }
    /// Controls that stay on screen while writing. One snapshot instead of a query per element.
    func visibleControls() -> [String] {
        var names: [String] = []
        let window = app.frame
        func walk(_ node: XCUIElementSnapshot) {
            if Self.kinds.contains(node.elementType), node.frame.width > 1, window.contains(CGPoint(x: node.frame.midX, y: node.frame.midY)) {
                names.append(node.label)
            }
            node.children.forEach(walk)
        }
        if let root = try? app.snapshot() { walk(root) }
        return names
    }
    /// How many of the pixels in a part of the screen carry ink.
    func ink(_ rect: CGRect) -> Int { dark(rect, below: 190) }
    func dark(_ rect: CGRect, below light: UInt8) -> Int {
        let pixels = pixels(rect)
        return pixels.isEmpty ? -1 : stride(from: 0, to: pixels.count, by: 4).reduce(0) { $0 + (min(pixels[$1], pixels[$1+1], pixels[$1+2]) < light ? 1 : 0) }
    }
    /// Four bytes for each pixel in a part of the screen.
    func pixels(_ rect: CGRect) -> [UInt8] {
        guard let image = XCUIScreen.main.screenshot().image.cgImage else { return [] }
        let scale = CGFloat(image.width)/app.frame.width
        let part = CGRect(x: rect.minX*scale, y: rect.minY*scale, width: rect.width*scale, height: rect.height*scale)
        guard let cut = image.cropping(to: part) else { return [] }
        var pixels = [UInt8](repeating: 255, count: cut.width*cut.height*4)
        let context = CGContext(data: &pixels, width: cut.width, height: cut.height, bitsPerComponent: 8, bytesPerRow: cut.width*4,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        context?.draw(cut, in: CGRect(x: 0, y: 0, width: cut.width, height: cut.height))
        return pixels
    }
    /// The app plays what stands in this file as touches of an Apple Pencil (`SimulatorPencil.swift`).
    static let script = URL(filePath: "/tmp/sigma-note-pencil-\(ProcessInfo.processInfo.processIdentifier).json")
    private static var played = 0
    /// Write one line after another with the pencil. `rest` keeps it still at the end before it lifts, and `then` moves on from there.
    func pencil(_ lines: [[CGPoint]], rest: TimeInterval = 0, then: [CGPoint] = [], altitude: Double = 1, azimuth: Double = 0.7, pressure: Double = 0.4) {
        var steps = [[String:Any]](), time = 0.0
        func step(_ phase: String, _ p: CGPoint, wait: Double = 8) {
            steps.append(["phase":phase, "x":p.x, "y":p.y, "pressure":pressure, "altitude":altitude, "azimuth":azimuth, "wait":wait])
            time += max(wait, 10)/1000
        }
        func go(_ points: [CGPoint]) {
            for (last, p) in zip(points, points.dropFirst()) {
                let parts = max(1, Int(hypot(p.x-last.x, p.y-last.y)/5))
                for part in 1...parts {
                    let t = CGFloat(part)/CGFloat(parts)
                    step("move", CGPoint(x: last.x+(p.x-last.x)*t, y: last.y+(p.y-last.y)*t))
                }
            }
        }
        for points in lines {
            step("down", points[0])
            go(points)
            if rest > 0 { step("move", points.last!, wait: rest*1000) }
            go(then.isEmpty ? [] : [points.last!] + then)
            step("up", then.last ?? points.last!, wait: 60)
        }
        Self.played += 1
        try? JSONSerialization.data(withJSONObject: ["id":Self.played, "steps":steps]).write(to: Self.script, options: .atomic)
        let until = Date(timeIntervalSinceNow: time*2+5), done = URL(filePath: Self.script.path+".done")
        while (try? String(contentsOf: done, encoding: .utf8)) != "\(Self.played)" {
            guard until > .now else { XCTFail("the pencil has not finished"); return }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.05))
        }
    }
    func start() {
        // What was written before a restart is not written again.
        try? FileManager.default.removeItem(at: Self.script)
        app.launchEnvironment["SIGMA_PENCIL_FILE"] = Self.script.path
        app.launch()
        taps = 0
    }
    /// Opens with a new material in front. `content`: its blocks, as they stand in the file.
    func start(with content: String, named title: String) {
        app.launchEnvironment["SIGMA_UI_FIXTURE"] = #"""
        {"version":"2.1","docId":"doc_ui_\#(Int(Date().timeIntervalSince1970))","metadata":{"title":"\#(title)","styleUnits":{"fontSize":"pt"}},"outputProfiles":{"student":{},"teacher":{"showSolutions":true,"showHints":true},"answerBook":{"includeAnswers":true,"onlySolutions":true}},"pageLayout":{"preset":"A4","orientation":"portrait","pageSize":{"widthMm":210,"heightMm":297},"marginsMm":{"top":18,"right":17,"bottom":18,"left":17},"flow":{"type":"columns","columnCount":1,"columnGapMm":8},"header":{"enabled":false,"heightMm":8,"offsetMm":5,"showOnFirstPage":true,"blocks":[{"type":"paragraph","id":"page_header_running_body","children":[{"type":"text","text":"{title}"}]}]},"footer":{"enabled":false,"heightMm":8,"offsetMm":5,"showOnFirstPage":true,"blocks":[{"type":"paragraph","id":"page_footer_running_body","children":[{"type":"text","text":"{page}"}],"align":"center"}]}},"updatedAt":"2026-12-22T14:23:01.605Z","content":[\#(content)]}
        """#
        start()
    }
    func begin() { taps = 0 }
    /// From wherever the app has opened: the library, the empty library or a note.
    func makeNote() {
        if !control("新しく作る").waitForExistence(timeout: 8) { tap("ホーム", timeout: 20) }
        XCTAssertTrue(tap("新しく作る", timeout: 20))
        sleep(1); choose("ノート")
        XCTAssertTrue(tap("作成", timeout: 10))
    }
}

/// The everyday tasks, counted in taps. Uninstall the app first: the first launch is one of them.
final class UXTaskTests: UXMeasure {
    func picture() -> Data { app.screenshot().pngRepresentation }

    func testEverydayTasks() {
        start()
        XCTAssertTrue(control("新しく作る").waitForExistence(timeout: 30))
        shot("t-01-first-launch")
        begin()
        tap("新しく作る"); choose("ノート"); sleep(1); shot("t-01-create"); tap("作成")
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(2)
        record("起動して書き始める（初回）", taps)
        shot("t-02-editor")
        let controls = visibleControls()
        record("常に見えている部品", controls.count, controls.joined(separator: "、"))
        // The bar holds the tabs, the page with its bookmark and the tools (the red sheet with its settings beside it), the row below it the choices of the one in hand.
        XCTAssertLessThanOrEqual(controls.count, 32)

        begin()
        tap("その他"); shot("t-03-more"); choose("方眼")
        record("用紙を変える", taps)
        shot("t-03-paper")
        tap("その他")

        begin()
        pullNextPage()
        sleep(2)
        record("次のページを足す（下へ引く）", taps)
        XCTAssertTrue(app.staticTexts["2 / 2"].exists || control("ページ一覧").exists)
        shot("t-04-added")

        var before = picture()
        drag(420, 500, 420, 900)
        sleep(1)
        record("指1本で動かす", 0, picture() == before ? "動かない" : "動く")
        XCTAssertNotEqual(before, picture())
        if control("閉じる").exists { tap("閉じる") }

        begin()
        tap("ページ一覧"); sleep(1); shot("t-05-pages"); tap("1 ページ")
        record("ページを探す（一覧から1ページへ）", taps)
        tap("ページ一覧")
        sleep(1)

        begin()
        take("蛍光ペン")
        record("マーカーに替える", taps)
        begin()
        tap("色 3")
        record("色を替える（よく使う3色）", taps)
        begin()
        shot("t-06-options"); tap("太さ 13")
        record("太さを選ぶ（島）", taps)

        begin()
        tap("その他"); tap("指で書く")
        record("指で書く設定を入れる", taps)
        tap("その他")
        take("ボールペン")
        drag(160, 500, 560, 540)
        sleep(1)
        before = picture()
        try? Fingers.tap(2, near: CGPoint(x: 300, y: 700))
        sleep(1)
        record("取り消す", 1, picture() == before ? "動かない" : "2本指で1回たたく。上のボタンでも1回")
        XCTAssertNotEqual(before, picture())
        begin()
        tap("なげなわ")
        record("囲んで動かす（道具を選ぶ）", taps)
        writeWithFinger()
        take("ボールペン")

        begin()
        tap("その他"); tap("新しく作る", timeout: 10); tap("作成", timeout: 10)
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        record("新しいノートを作る（編集中）", taps)
        sleep(2)
        shot("t-07-new-note")
        tap("ホーム"); sleep(2); shot("t-08-library")
        for row in rows { print(row) }
    }

    /// Past the end of the last page the next sheet comes up. It is a page of the note once something is on it.
    func testScrollingPastTheLastPageBringsTheNextOne() {
        start()
        makeNote()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(2)
        let has = { (page: Int) -> Bool in
            self.tap("ページ一覧")
            defer { self.tap("ページ一覧"); sleep(1) }
            return self.control("\(page) ページ").waitForExistence(timeout: 3)
        }
        for _ in 0..<3 { app.swipeUp(velocity: .fast); sleep(2) }
        shot("n-flicked")
        XCTAssertFalse(has(2), "nothing is on the sheets which flicks have brought")
        for _ in 0..<6 { app.swipeDown(velocity: .fast) }
        sleep(2)
        shot("n-back")
        // Both ways together go on by one page, and pass the end of the last one once.
        for (page, speed) in [(2, 500), (3, 150), (4, 1200)] as [(Int, CGFloat)] {
            point(420, 1000).press(forDuration: 0.08, thenDragTo: point(420, 320), withVelocity: XCUIGestureVelocity(speed), thenHoldForDuration: 0.4)
            sleep(2)
            drag(420, 1000, 420, 560, hold: 0.4)
            sleep(2)
            shot("n-\(page)-blank")
            XCTAssertFalse(has(page), "a pull at \(speed) brings a sheet, and nothing is on it")
            pencil([(0...20).map { CGPoint(x: 240+CGFloat($0)*10, y: 900+3*sin(CGFloat($0)/3)) }])
            sleep(2)
            shot("n-\(page)")
            XCTAssertTrue(has(page), "it is a page once it is written on")
            // The quick one glides on, so that the second pull can pass the end of its sheet as well.
            if speed < 1000 { XCTAssertFalse(has(page + 1), "and only one") }
        }
    }

    /// The paper after the last page, reached with one finger, in both orientations.
    func testPaperAfterTheLastPage() {
        start()
        if !control("書く").waitForExistence(timeout: 15), control("新しく作る").exists { makeNote() }
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(2)
        drag(420, 1000, 420, 200); drag(420, 1000, 420, 200)
        sleep(1)
        shot("t-09-next-sheet")
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(2)
        shot("t-10-landscape")
        tap("その他"); sleep(1); shot("t-11-landscape-more"); tap("その他")
        XCTAssertTrue(control("書く").isHittable)
        XCUIDevice.shared.orientation = .portrait
        sleep(2)
        shot("t-12-portrait")
        XCTAssertTrue(control("書く").isHittable)
    }
}
