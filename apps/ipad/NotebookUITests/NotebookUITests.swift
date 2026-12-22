import XCTest

@MainActor
final class NotebookUITests: UXMeasure {
    private let fixture = #"""
    {"version":"2.0","docId":"doc_sample_calculus","metadata":{"title":"数学 Ⅲ　積分法","styleUnits":{"fontSize":"pt"}},"content":[{"type":"paragraph","id":"p_1","spaceAfterPx":10,"children":[{"type":"text","text":"MATHEMATICS     /     04                                     微分と積分","fontSize":11,"color":"#285ebb","marks":["bold"]}]},{"type":"paragraph","id":"p_2","spaceAfterPx":22,"children":[{"type":"text","text":"放物線と直線で囲まれた面積","fontSize":24,"color":"#18293e","marks":["bold"]}]},{"type":"paragraph","id":"p_3","spaceAfterPx":12,"children":[{"type":"text","text":"２つの曲線の間の面積は、上の関数から下の関数を引いて積分する。","fontSize":14,"color":"#222c40"}]},{"type":"paragraph","id":"p_4","spaceAfterPx":25,"children":[{"type":"mathInline","id":"m_inline_1","tex":"S = \\int_a^b \\bigl( f(x) - g(x) \\bigr)\\,dx","display":"inline","fontSize":20}]},{"type":"paragraph","id":"p_5","spaceAfterPx":12,"children":[{"type":"text","text":"例題  01","fontSize":14,"color":"#285ebb","marks":["bold"]}]},{"type":"paragraph","id":"p_6","spaceAfterPx":14,"children":[{"type":"text","text":"放物線  ","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_2","tex":"y=x^2","display":"inline","fontSize":16},{"type":"text","text":"  と直線  ","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_3","tex":"y=2x","display":"inline","fontSize":16},{"type":"text","text":"  で囲まれた部分の面積を求めよ。","fontSize":14,"color":"#222c40"}]},{"type":"paragraph","id":"p_7","spaceAfterPx":10,"children":[{"type":"text","text":"交点を求めると　","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_4","tex":"x^2=2x \\;\\Longrightarrow\\; x=0,\\;2","display":"inline","fontSize":16}]},{"type":"paragraph","id":"p_8","spaceAfterPx":26,"children":[{"type":"text","text":"区間  ","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_5","tex":"0 \\leq x \\leq 2","display":"inline","fontSize":16},{"type":"text","text":"  では  ","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_6","tex":"2x \\geq x^2","display":"inline","fontSize":16},{"type":"text","text":"  となる。","fontSize":14,"color":"#222c40"}]},{"type":"paragraph","id":"p_9","spaceAfterPx":20,"children":[{"type":"mathInline","id":"m_inline_7","tex":"S = \\int_0^2 (2x-x^2)\\,dx = \\left[ x^2 - \\frac{x^3}{3} \\right]_0^2 = \\frac{4}{3}","display":"inline","fontSize":20}]},{"type":"paragraph","id":"p_10","spaceAfterPx":280,"children":[{"type":"text","text":"グラフを描いて確かめよう","fontSize":13,"color":"#285ebb","marks":["bold"]}]},{"type":"paragraph","id":"p_11","spaceAfterPx":10,"children":[{"type":"text","text":"練習問題","fontSize":14,"color":"#285ebb","marks":["bold"]}]},{"type":"paragraph","id":"p_12","spaceAfterPx":8,"children":[{"type":"text","text":"放物線  ","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_8","tex":"y=x^2-2x","display":"inline","fontSize":16},{"type":"text","text":"  と  ","fontSize":14,"color":"#222c40"},{"type":"mathInline","id":"m_inline_9","tex":"x","display":"inline","fontSize":16},{"type":"text","text":"  軸で囲まれた部分の面積を求めよ。","fontSize":14,"color":"#222c40"}]}],"outputProfiles":{"student":{},"teacher":{"showSolutions":true,"showHints":true},"answerBook":{"includeAnswers":true,"onlySolutions":true}}}
    """#

    /// A page of study: marker along the text, handwriting, the next page, undo, zoom, and a restart.
    /// One finger stands in for the pencil. Two and three fingers are fingers.
    func testStudyOnePage() throws {
        // A new identifier, as the app remembers where each note was left.
        app.launchEnvironment["SIGMA_UI_FIXTURE"] = fixture.replacingOccurrences(of: "doc_sample_calculus", with: "doc_ui_\(Int(Date().timeIntervalSince1970))")
        app.launchEnvironment["SIGMA_UI_FINGER_PENCIL"] = "yes"
        start()
        XCTAssertTrue(control("ペン").waitForExistence(timeout: 20))
        sleep(2)
        // Tools reopen as they were left, and tapping the selected one would open its choices.
        tap("消しゴム")
        tap("蛍光ペン")
        tap("色 1")
        try Fingers.write([(0...40).map { CGPoint(x: 324+CGFloat($0)*8.2, y: 341+4*sin(CGFloat($0)/4)) }])
        try Fingers.write([(0...30).map { CGPoint(x: 80+CGFloat($0)*14, y: 535+3*sin(CGFloat($0)/3)) }], rest: 0.9)
        sleep(1)
        shot("s-1-marker")
        tap("ペン")
        tap("色 2")
        try Fingers.write(Self.formula.map { $0.map { CGPoint(x: $0.x+40, y: $0.y+610) } })
        sleep(1)
        shot("s-2-written")
        app.launchEnvironment["SIGMA_UI_FIXTURE"] = nil
        reopen(pencil: false)
        // The hand moves the paper with the same tool. The writing is where it was.
        shot("s-3-reopened")
        drag(420, 1000, 420, 330)
        drag(420, 1000, 420, 330)
        sleep(1)
        shot("s-4-next-paper")
        try Fingers.slide([(CGPoint(x: 240, y: 720), CGPoint(x: 140, y: 720)), (CGPoint(x: 340, y: 720), CGPoint(x: 440, y: 720))])
        sleep(1)
        shot("s-5-zoomed")
        try Fingers.slide([(CGPoint(x: 140, y: 720), CGPoint(x: 260, y: 720)), (CGPoint(x: 640, y: 720), CGPoint(x: 460, y: 720))])
        sleep(2)
        // Moving and zooming on the paper after the last page leaves no blank page behind.
        tap("ページ一覧")
        XCTAssertTrue(control("1 ページ").waitForExistence(timeout: 5))
        XCTAssertFalse(control("2 ページ").exists)
        tap("ページ一覧")
        reopen(pencil: true)
        try Fingers.write(Self.formula.map { $0.map { CGPoint(x: $0.x, y: $0.y+200) } })
        sleep(2)
        shot("s-6-next-page")
        reopen(pencil: false)
        tap("ページ一覧")
        XCTAssertTrue(control("2 ページ").waitForExistence(timeout: 5), "the page made by writing is still there")
        sleep(1)
        shot("s-7-pages")
    }
    /// Quit and start again. The note opens by itself at the same place.
    func reopen(pencil: Bool) {
        app.terminate()
        app.launchEnvironment["SIGMA_UI_FINGER_PENCIL"] = pencil ? "yes" : nil
        start()
        XCTAssertTrue(control("ペン").waitForExistence(timeout: 20))
        sleep(2)
    }
    /// S = ∫ x² dx, as a hand writes it.
    static let formula: [[CGPoint]] = [
        [(197,310),(199,298),(192,291),(179,289),(165,292),(158,303),(161,311),(171,316),(190,324),(197,330),(199,337),(194,346),(182,352),(170,354),(160,350),(153,342)],
        [(223,315),(244,315),(266,315)], [(223,330),(244,330),(266,330)],
        [(334,270),(328,265),(320,265),(314,271),(309,286),(302,332),(294,360),(287,367),(280,365),(277,360)],
        [(342,307),(353,323),(364,340)], [(365,309),(353,325),(342,340)],
        [(365,290),(368,286),(375,286),(378,289),(376,294),(366,303),(380,303)],
        [(422,320),(415,314),(407,315),(400,324),(398,333),(402,339),(409,338),(418,328),(431,286),(416,339),(425,337)],
        [(442,311),(452,324),(462,337)], [(464,312),(452,326),(442,339)],
    ].map { $0.map { CGPoint(x: $0.0, y: $0.1) } }
}
