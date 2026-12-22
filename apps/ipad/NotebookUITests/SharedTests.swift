import XCTest

/// Signing in to SIGMA and editing a shared material, against a local backend only (`README.md`, 共有の教材).
/// The runner script gives the backend, disposable sessions of local test accounts and a folder of flags
/// on this Mac, through which it takes the backend down and checks the material as the desktop app sees it.
/// Without `SIGMA_SHARED_FLAGS` the test is skipped.
@MainActor
final class SharedTests: UXMeasure {
    let environment = ProcessInfo.processInfo.environment
    var flags: URL { URL(fileURLWithPath: environment["SIGMA_SHARED_FLAGS"]!) }

    func flag(_ name: String) {
        print("SHAREDFLAG\t\(name)")
        try? Data().write(to: flags.appendingPathComponent(name))
    }
    func wait(for name: String, timeout: TimeInterval = 120) {
        let file = flags.appendingPathComponent(name).path, end = Date().addingTimeInterval(timeout)
        while !FileManager.default.fileExists(atPath: file) && Date() < end { usleep(250_000) }
        XCTAssertTrue(FileManager.default.fileExists(atPath: file), "the runner did not answer \(name)")
    }
    /// Launches against the local backend. `session`: sign in as this test account first.
    func launch(session: String? = nil, pencil: Bool = false) {
        for key in ["SIGMA_COLLABORATION_URL", "SIGMA_SUPABASE_URL", "SIGMA_SUPABASE_ANON_KEY"] { app.launchEnvironment[key] = environment[key] }
        app.launchEnvironment["SIGMA_UI_SESSION"] = session.map { environment["SIGMA_SHARED_SESSIONS"]! + "/" + $0 + ".json" }
        app.launchEnvironment["SIGMA_UI_FINGER_PENCIL"] = pencil ? "yes" : nil
        start()
    }
    func text(_ value: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", value, value)).firstMatch
    }
    func library() {
        if !control("共有アイテム").waitForExistence(timeout: 6) { tap("ワークスペース", timeout: 20) }
    }
    func openMaterial() {
        library()
        XCTAssertTrue(tap("共有アイテム", timeout: 20))
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "iPad 共有テスト")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "the shared material is listed")
        row.tap()
        XCTAssertTrue(text("最初の段落").waitForExistence(timeout: 30), "the material opens")
        sleep(2)
    }
    /// Types at the end of the first paragraph, with the text tool.
    func type(_ addition: String) {
        if control("テキスト・数式").exists { tap("テキスト・数式") }
        sleep(1)
        let paragraph = text("最初の段落")
        paragraph.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        sleep(1)
        app.typeText(addition)
        sleep(2)
    }

    override func setUp() async throws {
        try await super.setUp()
        try XCTSkipIf(ProcessInfo.processInfo.environment["SIGMA_SHARED_FLAGS"] == nil, "Needs the local backend and its runner")
    }

    func testSharedMaterialFromTheIPad() {
        // Signed in with a session whose access token has expired: the list needs a refresh first.
        launch(session: "alice-expired")
        openMaterial()
        shot("s-01-opened")
        type("（iPadで追記）")
        shot("s-02-typed")
        flag("typed")

        // Flight mode: the runner stops the backend. The edit stays on the iPad, also when the app is killed.
        wait(for: "offline")
        type("（オフライン）")
        shot("s-03-offline")
        app.terminate()
        flag("killed")

        // Back online, the desktop app edits the same paragraph. Starting the app sends what waited.
        wait(for: "online")
        launch()
        XCTAssertTrue(control("共有アイテム").waitForExistence(timeout: 30), "still signed in after a restart")
        sleep(8)
        shot("s-04-relaunched")
        flag("relaunched")

        // Handwriting on the material: refused there, kept in a draft.
        wait(for: "checked")
        app.terminate()
        launch(pencil: true)
        openMaterial()
        if control("ペン").waitForExistence(timeout: 5) == false, control("手書き").exists { tap("手書き") }
        drag(200, 700, 500, 760)
        sleep(2)
        shot("s-05-ink-refused")
        XCTAssertTrue(text("まだ手書きを残せません").waitForExistence(timeout: 10), "the iPad says where the strokes went")
        flag("inked")

        // An unsent edit, then signing out and in as someone else.
        wait(for: "offline2")
        type("（ログアウト前）")
        library()
        tap("共有アイテム")
        let account = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "のアカウント")).firstMatch
        XCTAssertTrue(account.waitForExistence(timeout: 10))
        account.tap()
        choose("ログアウト")
        XCTAssertTrue(control("SIGMAにログイン").waitForExistence(timeout: 30), "signed out")
        shot("s-06-signed-out")
        flag("signed-out")
        wait(for: "online2")
        app.terminate()
        launch(session: "bob")
        library()
        XCTAssertTrue(tap("共有アイテム", timeout: 20))
        sleep(5)
        XCTAssertFalse(text("iPad 共有テスト").exists, "another account sees none of the first one's materials")
        shot("s-07-other-account")
        flag("bob")

        // Deleting Bob's account from the app.
        wait(for: "bob-checked")
        let bob = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "のアカウント")).firstMatch
        XCTAssertTrue(bob.waitForExistence(timeout: 10))
        bob.tap()
        choose("アカウントを削除")
        sleep(3)
        shot("s-08-delete-dialog")
        for box in app.checkBoxes.allElementsBoundByIndex where box.isHittable { box.tap() }
        for box in app.switches.allElementsBoundByIndex where box.isHittable { box.tap() }
        sleep(1)
        shot("s-09-delete-ready")
        let confirm = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "削除")).allElementsBoundByIndex.last { $0.isHittable && $0.isEnabled }
        confirm?.tap()
        sleep(6)
        shot("s-10-deleted")
        flag("deleted")

        // Back to the first account: its unsent edit goes out.
        app.terminate()
        launch(session: "alice")
        XCTAssertTrue(control("共有アイテム").waitForExistence(timeout: 30))
        sleep(8)
        flag("alice-again")
    }
}
