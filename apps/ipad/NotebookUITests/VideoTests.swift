import XCTest

/// A video plays over its frame in a player of its own, which YouTube accepts (no error 153), and stops again.
@MainActor
final class VideoTests: UXMeasure {
    private let fixture = #"""
    {"version":"2.1","docId":"doc_video_fixture","metadata":{"title":"動画","styleUnits":{"fontSize":"pt"}},"content":[{"id":"p_1","type":"paragraph","children":[{"type":"text","text":"動画の枠"}]}],"outputProfiles":{"student":{},"teacher":{"showSolutions":true,"showHints":true},"answerBook":{"includeAnswers":true,"onlySolutions":true}},"pageLayout":{"preset":"A4","orientation":"portrait","pageSize":{"widthMm":210,"heightMm":297},"marginsMm":{"top":18,"right":17,"bottom":18,"left":17},"flow":{"type":"columns","columnCount":1,"columnGapMm":8},"header":{"enabled":false,"heightMm":8,"offsetMm":5,"showOnFirstPage":true,"blocks":[{"type":"paragraph","id":"page_header_running_body","children":[{"type":"text","text":"{title}"}]}]},"footer":{"enabled":false,"heightMm":8,"offsetMm":5,"showOnFirstPage":true,"blocks":[{"type":"paragraph","id":"page_footer_running_body","children":[{"type":"text","text":"{page}"}],"align":"center"}]},"overlay":{"overlaySnapshot":{"version":1,"assets":{},"shapes":[{"id":"video_1","type":"geo","x":120,"y":160,"rotation":0,"stackLayer":"background","props":{"geo":"rectangle","w":480,"h":270,"radius":8,"fill":"solid","color":"#8a8a8a","fillColor":"#f1f1f1","labelColor":"#555555","dash":"solid","size":"xs","label":"YouTube  https://www.youtube.com/watch?v=M7lc1UVf-VE&t=30s"}},{"id":"link_1","type":"geo","x":120,"y":500,"rotation":0,"stackLayer":"background","props":{"geo":"rectangle","w":360,"h":56,"radius":8,"fill":"solid","color":"#8a8a8a","fillColor":"#f1f1f1","labelColor":"#555555","dash":"solid","size":"xs","label":"example.com  https://example.com/notes"}}],"extensions":{"sigma.video":{"video_1":{"url":"https://www.youtube.com/watch?v=M7lc1UVf-VE","start":30},"link_1":{"url":"https://example.com/notes"}}}}}},"updatedAt":"2026-12-22T14:23:01.605Z"}
    """#

    func testPlaysOverItsFrame() throws {
        app.launchEnvironment["SIGMA_UI_FIXTURE"] = fixture.replacingOccurrences(of: "doc_video_fixture", with: "doc_ui_video_\(Int(Date().timeIntervalSince1970))")
        start()
        XCTAssertTrue(control("ペン").waitForExistence(timeout: 20))
        sleep(2)
        XCTAssertTrue(control("example.com で開く").waitForExistence(timeout: 5))
        XCTAssertFalse(app.webViews["video-player"].exists, "nothing is loaded before play is pressed")
        shot("v-1-frames")
        XCTAssertTrue(tap("再生"))
        let player = app.webViews["video-player"]
        XCTAssertTrue(player.waitForExistence(timeout: 10))
        sleep(8)
        shot("v-2-playing")
        let refused = player.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS '153'")).firstMatch
        XCTAssertFalse(refused.exists, "YouTube refused the player")
        XCTAssertTrue(tap("止める"))
        sleep(1)
        XCTAssertFalse(player.exists)
        shot("v-3-stopped")
        app.launchEnvironment["SIGMA_UI_FIXTURE"] = nil
    }
}
