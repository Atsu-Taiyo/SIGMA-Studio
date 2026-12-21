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
    func point(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y))
    }
    func drag(_ x: CGFloat, _ y: CGFloat, _ ex: CGFloat, _ ey: CGFloat, hold: TimeInterval = 0.02) {
        point(x, y).press(forDuration: 0.08, thenDragTo: point(ex, ey), withVelocity: 500, thenHoldForDuration: hold)
    }
    /// WebKit exposes a button with aria-pressed as a switch or toggle.
    static let kinds: [XCUIElement.ElementType] = [.button, .switch, .toggle, .popUpButton, .menuButton, .checkBox, .radioButton]
    func control(_ name: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND elementType IN %@", name,
            Self.kinds.map { NSNumber(value: $0.rawValue) })).firstMatch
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
    func start() {
        app.launch()
        taps = 0
    }
    func begin() { taps = 0 }
}

final class UXMeasureBuild2: UXMeasure {
    func testBuild2() throws {
        start()
        // 1. Launch on a fresh install and start writing.
        XCTAssertTrue(app.buttons["ノートを作成"].waitForExistence(timeout: 30))
        shot("b2-01-first-launch")
        begin()
        tap("ノートを作成")
        tap("作成して開く")
        XCTAssertTrue(control("ペン").waitForExistence(timeout: 15))
        sleep(2)
        shot("b2-02-editor")
        let controls = visibleControls()
        record("起動して書き始める（初回）", taps, "ワークスペースから新規作成")
        record("常に見えている部品", controls.count, controls.joined(separator: "、"))

        // 4. Finger drawing needs a setting in build 2. Without a pencil the simulator cannot draw otherwise.
        begin()
        tap("ペンの設定"); tap("指でも描く"); tap("閉じる")
        record("指で書く設定を入れる", taps)
        drag(180, 420, 520, 440)
        drag(200, 470, 480, 500)
        sleep(1)
        shot("b2-03-written")

        // 5. Highlighter, free curve.
        begin()
        tap("蛍光ペン")
        record("マーカーに替える", taps)
        point(180, 560).press(forDuration: 0.08, thenDragTo: point(330, 610), withVelocity: 400, thenHoldForDuration: 0)
        drag(330, 610, 520, 560)
        sleep(1)
        shot("b2-04-marker")

        // 6. Color and width.
        begin()
        tap("ペン"); tap("色 3"); tap("太さ 6")
        record("ペンの色と太さを変える", taps - 1, "道具を選んだ後")

        // 7. Undo.
        begin()
        tap("取り消す")
        record("取り消す（ボタン）", taps)

        // 3. Add the next page.
        begin()
        tap("ページを追加")
        sleep(2)
        shot("b2-05-added")
        record("次のページを足す", taps)

        // 4. Move with one finger.
        tap("ペンの設定"); tap("指でも描く"); tap("閉じる")
        let pre = app.screenshot().pngRepresentation
        drag(420, 500, 420, 800)
        sleep(1)
        record("指1本で動かす", 0, app.screenshot().pngRepresentation == pre ? "動かない" : "動く")

        // 9. Find a page.
        begin()
        tap("ページ一覧"); tap("1 ページ")
        record("ページを探す（一覧から1ページへ）", taps)
        // 10. Change paper.
        begin()
        tap("ページ一覧"); tap("方眼")
        sleep(1)
        shot("b2-07-paper")
        tap("閉じる")
        record("用紙を変える", taps)

        // 8. Lasso and move.
        begin()
        tap("なげなわ")
        record("囲んで動かす（道具を選ぶ）", taps, "指では動かせない設定、ペンかを指で書く設定が必要")

        // 2. New note while editing.
        begin()
        tap("保存・書き出し"); tap("新規ノート")
        sleep(2)
        record("新しいノートを作る（編集中）", taps)
        shot("b2-08-new-note")
        for row in rows { print(row) }
    }
}
