import XCTest

/// What the lasso went around is made a picture, and the share sheet of the iPad offers it.
@MainActor
final class LassoPictureTests: UXMeasure {
    private let fixture = #"""
    {"version":"2.0","docId":"doc_ui_picture","metadata":{"title":"画像にする"},"content":[{"type":"paragraph","id":"p_1","children":[{"type":"text","text":"放物線と直線で囲まれた面積","fontSize":24,"marks":["bold"]}]},{"type":"paragraph","id":"p_2","children":[{"type":"mathInline","id":"m_1","tex":"S = \\int_0^2 (2x-x^2)\\,dx = \\left[ x^2 - \\frac{x^3}{3} \\right]_0^2 = \\frac{4}{3}","display":"inline","fontSize":20}]},{"type":"paragraph","id":"p_3","children":[{"type":"text","text":"区間  0 ≦ x ≦ 2  では  2x ≧ x²  となる。","fontSize":14}]}]}
    """#

    func testARectangleOfThePageIsShared() {
        app.launchEnvironment["SIGMA_UI_FIXTURE"] = fixture.replacingOccurrences(of: "doc_ui_picture", with: "doc_ui_picture_\(Int(Date().timeIntervalSince1970))")
        start()
        XCTAssertTrue(control("なげなわ").waitForExistence(timeout: 20))
        sleep(2)
        tap("なげなわ")
        if !control("四角で囲む").exists { tap("なげなわ") }
        tap("四角で囲む")
        tap("なげなわ")
        pencil([(0...20).map { CGPoint(x: 60 + CGFloat($0) * 30, y: 170 + CGFloat($0) * 9) }], rest: 0.1)
        sleep(1)
        shot("lasso-1-chosen")
        XCTAssertTrue(tap("その他の操作"))
        XCTAssertTrue(tap("画像にする"))
        let sheet = app.otherElements["ActivityListView"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 10) || app.navigationBars.firstMatch.waitForExistence(timeout: 2))
        sleep(1)
        shot("lasso-2-share")
    }
}
