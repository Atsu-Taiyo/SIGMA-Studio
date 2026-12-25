import XCTest

/// A note goes out as a TeX project: the sheet of the system for the place of the ZIP can be closed, and the ZIP saved after.
/// Put `tex-short.sigma` and `tex-long.sigma` (30 pages and more, with photos) into the folder of the app first.
@MainActor
final class TexTests: UXMeasure {
    private func export(_ name: String, within time: TimeInterval) {
        start()
        let note = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND NOT label ENDSWITH %@", name, "の操作")).firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 30))
        note.tap()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 30)); sleep(3)
        write(name, within: time)
    }
    private var cancel: XCUIElement { app.buttons.matching(NSPredicate(format: "label IN %@", ["キャンセル", "Cancel"])).allElementsBoundByIndex.last ?? app.buttons["キャンセル"] }
    private var place: XCUIElement { app.buttons.matching(NSPredicate(format: "label IN %@", ["保存", "Save", "移動", "Move"])).firstMatch }
    /// The button of the dialog. Its row in the menu ends with 「…」.
    private var output: XCUIElement { app.buttons["出力する"] }
    /// From the menu to the sheet of the system.
    private func write(_ name: String, within time: TimeInterval) {
        XCTAssertTrue(tap("その他")); sleep(1)
        XCTAssertTrue(tap("出力する…")); choose("TeX")
        let ready = Date()
        XCTAssertTrue(output.waitForExistence(timeout: 60))
        while !output.isEnabled, -ready.timeIntervalSinceNow < 120 { usleep(300_000) }
        print("UXMETRIC\t\(name) preview\t\(-ready.timeIntervalSinceNow)")
        shot(name + "-1-preview")
        send(name, within: time)
    }
    private func send(_ name: String, within time: TimeInterval) {
        output.tap()
        let asked = Date()
        sleep(2); shot(name + "-2-writing")
        XCTAssertTrue(place.waitForExistence(timeout: time), "the sheet for the place")
        print("UXMETRIC\t\(name) written\t\(-asked.timeIntervalSinceNow)")
        sleep(2); shot(name + "-3-place")
        XCTAssertEqual(app.state, .runningForeground)
    }
    private func keep(_ name: String) {
        for folder in ["このiPad内", "On My iPad", "sigma note"] {
            let rows = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", folder)).allElementsBoundByIndex
            rows.last(where: \.isHittable)?.tap()
            sleep(1)
        }
        shot(name + "-4-folder")
        place.tap()
        XCTAssertTrue(place.waitForNonExistence(timeout: 30))
        XCTAssertTrue(output.waitForNonExistence(timeout: 10), "the dialog is done")
        sleep(2); shot(name + "-5-saved")
    }

    func testAShortNoteCanBeCalledOffAndSaved() {
        export("tex-short", within: 60)
        cancel.tap()
        XCTAssertTrue(place.waitForNonExistence(timeout: 10))
        sleep(2); shot("tex-short-called-off")
        // The dialog is still open, and the same again is one tap.
        send("tex-short", within: 60)
        keep("tex-short")
    }
    func testALongNoteWithPhotos() {
        export("tex-long", within: 600)
        keep("tex-long")
    }
}
