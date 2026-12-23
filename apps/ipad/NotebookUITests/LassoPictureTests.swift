import XCTest

/// What the lasso went around is made a picture, and the share sheet of the iPad offers it.
@MainActor
final class LassoPictureTests: UXMeasure {
    private let fixture = #"""
    {"version":"2.1","docId":"doc_ui_picture","metadata":{"title":"画像にする","styleUnits":{"fontSize":"pt"}},"outputProfiles":{"student":{},"teacher":{"showSolutions":true,"showHints":true},"answerBook":{"includeAnswers":true,"onlySolutions":true}},"pageLayout":{"preset":"A4","orientation":"portrait","pageSize":{"widthMm":210,"heightMm":297},"marginsMm":{"top":18,"right":17,"bottom":18,"left":17},"flow":{"type":"columns","columnCount":1,"columnGapMm":8},"header":{"enabled":false,"heightMm":8,"offsetMm":5,"showOnFirstPage":true,"blocks":[{"type":"paragraph","id":"page_header_running_body","children":[{"type":"text","text":"{title}"}]}]},"footer":{"enabled":false,"heightMm":8,"offsetMm":5,"showOnFirstPage":true,"blocks":[{"type":"paragraph","id":"page_footer_running_body","children":[{"type":"text","text":"{page}"}],"align":"center"}]}},"updatedAt":"2026-12-22T14:23:01.605Z","content":[{"type":"paragraph","id":"p_1","children":[{"type":"text","text":"放物線と直線で囲まれた面積","fontSize":24,"marks":["bold"]}]},{"type":"paragraph","id":"p_2","children":[{"type":"mathInline","id":"m_1","tex":"S = \\int_0^2 (2x-x^2)\\,dx = \\left[ x^2 - \\frac{x^3}{3} \\right]_0^2 = \\frac{4}{3}","display":"inline","fontSize":20}]},{"type":"paragraph","id":"p_3","children":[{"type":"text","text":"区間  0 ≦ x ≦ 2  では  2x ≧ x²  となる。","fontSize":14}]}]}
    """#

    func testARectangleOfThePageIsShared() {
        app.launchEnvironment["SIGMA_UI_FIXTURE"] = fixture.replacingOccurrences(of: "doc_ui_picture", with: "doc_ui_picture_\(Int(Date().timeIntervalSince1970))")
        start()
        XCTAssertTrue(control("なげなわ").waitForExistence(timeout: 20))
        sleep(2)
        tap("なげなわ")
        tap("四角で囲む")
        pencil([(0...20).map { CGPoint(x: 60 + CGFloat($0) * 30, y: 195 + CGFloat($0) * 9) }], rest: 0.1)
        sleep(1)
        shot("lasso-1-chosen")
        // The name is that of the menu of the note as well, which comes first.
        choose("その他")
        choose("画像にする")
        let sheet = app.otherElements["ActivityListView"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 10) || app.navigationBars.firstMatch.waitForExistence(timeout: 2))
        sleep(1)
        shot("lasso-2-share")
    }
}
