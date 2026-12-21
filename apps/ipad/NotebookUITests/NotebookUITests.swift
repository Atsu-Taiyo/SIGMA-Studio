import XCTest

final class NotebookUITests: XCTestCase {
    private let fixture = #"""
    {"version":"2.0","docId":"doc_sample_calculus","metadata":{"title":"数学 Ⅲ　積分法","styleUnits":{"fontSize":"pt"}},"content":[{"type":"paragraph","id":"p_1","spaceAfterPx":10,"children":[{"type":"text","text":"MATHEMATICS     /     04                                     微分と積分","fontSize":11,"color":"#285ebb","marks":["bold"]}]},{"type":"paragraph","id":"p_2","spaceAfterPx":22,"children":[{"type":"text","text":"放物線と直線で囲まれた面積","fontSize":24,"color":"#18293e","marks":["bold"]}]},{"type":"paragraph","id":"p_3","spaceAfterPx":12,"children":[{"type":"text","text":"２つの曲線の間の面積は、上の関数から下の関数を引いて積分する。","fontSize":14,"color":"#222c40"}]},{"type":"paragraph","id":"p_4","spaceAfterPx":25,"children":[{"type":"mathInline","id":"m_inline_1","tex":"S = \\int_a^b \\bigl( f(x) - g(x) \\bigr)\\,dx","display":"inline","fontSize":20}]},{"type":"paragraph","id":"p_5","spaceAfterPx":12,"children":[{"type":"text","text":"例題  01","fontSize":14,"color":"#285ebb","marks":["bold"]}]},{"type":"paragraph","id":"p_6","spaceAfterPx":14,"children":[{"type":"text","text":"放物線  ","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_2","tex":"y=x^2","display":"inline","fontSize":16},{"type":"text","text":"  と直線  ","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_3","tex":"y=2x","display":"inline","fontSize":16},{"type":"text","text":"  で囲まれた部分の面積を求めよ。","fontSize":14,"color":"#222c40"}]},{"type":"paragraph","id":"p_7","spaceAfterPx":10,"children":[{"type":"text","text":"交点を求めると　","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_4","tex":"x^2=2x \\;\\Longrightarrow\\; x=0,\\;2","display":"inline","fontSize":16}]},{"type":"paragraph","id":"p_8","spaceAfterPx":26,"children":[{"type":"text","text":"区間  ","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_5","tex":"0 \\leq x \\leq 2","display":"inline","fontSize":16},{"type":"text","text":"  では  ","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_6","tex":"2x \\geq x^2","display":"inline","fontSize":16},{"type":"text","text":"  となる。","fontSize":14,"color":"#222c40"}]},{"type":"paragraph","id":"p_9","spaceAfterPx":20,"children":[{"type":"mathInline","id":"m_inline_7","tex":"S = \\int_0^2 (2x-x^2)\\,dx = \\left[ x^2 - \\frac{x^3}{3} \\right]_0^2 = \\frac{4}{3}","display":"inline","fontSize":20}]},{"type":"paragraph","id":"p_10","spaceAfterPx":280,"children":[{"type":"text","text":"グラフを描いて確かめよう","fontSize":13,"color":"#285ebb","marks":["bold"]}]},{"type":"paragraph","id":"p_11","spaceAfterPx":10,"children":[{"type":"text","text":"練習問題","fontSize":14,"color":"#285ebb","marks":["bold"]}]},{"type":"paragraph","id":"p_12","spaceAfterPx":8,"children":[{"type":"text","text":"放物線  ","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_8","tex":"y=x^2-2x","display":"inline","fontSize":16},{"type":"text","text":"  と  ","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_9","tex":"x","display":"inline","fontSize":16},{"type":"text","text":"  軸で囲まれた部分の面積を求めよ。","fontSize":14,"color":"#222c40"}]}],"outputProfiles":{"student":{},"teacher":{"showSolutions":true,"showHints":true},"answerBook":{"includeAnswers":true,"onlySolutions":true}}}
    """#

    @MainActor
    func testWrite() throws {
        let app = XCUIApplication()
        app.launchEnvironment["SIGMA_UI_FIXTURE"] = fixture
        app.launch()
        let origin = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0))
        func point(_ x: Int, _ y: Int) -> XCUICoordinate {
            origin.withOffset(CGVector(dx: x, dy: y))
        }
        func stroke(_ x: Int, _ y: Int, _ endX: Int, _ endY: Int) {
            point(x,y).press(forDuration: 0.10, thenDragTo: point(endX,endY), withVelocity: 420, thenHoldForDuration: 0.02)
        }
        func button(_ name: String) {
            let item = app.buttons[name].firstMatch
            XCTAssertTrue(item.waitForExistence(timeout: 5), name)
            item.tap()
        }
        XCTAssertTrue(app.buttons["ペン"].firstMatch.waitForExistence(timeout: 15))
        button("ペンの設定")
        button("指でも描く")
        button("閉じる")
        stroke(180,730,440,730)
        stroke(210,755,210,577)
        button("蛍光ペン")
        stroke(310,305,655,305)
        button("マスキングテープ")
        stroke(420,558,468,558)
        sleep(3)
        button("ページを追加")
        sleep(2)
        button("前のページ")
        sleep(2)
    }
}
