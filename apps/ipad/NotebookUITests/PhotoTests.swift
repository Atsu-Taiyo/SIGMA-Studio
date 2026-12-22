import XCTest

/// A photo from the library goes onto the page of the note. The picker of the system asks for no permission.
/// The camera and the scanner of documents are not in the simulator; they are looked at on an iPad.
@MainActor
final class PhotoTests: UXMeasure {
    func testAPhotoFromTheLibraryLiesOnThePage() {
        start()
        makeNote()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        sleep(2)
        XCTAssertTrue(tap("挿入"))
        choose("写真から選ぶ")
        // The picker runs in its own process; its photos are seen through the app.
        let photo = app.images.matching(identifier: "PXGGridLayout-Info").firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 20), "the picker shows the library")
        shot("photo-picker")
        // A tap while the picker still settles chooses nothing.
        let add = app.buttons.matching(NSPredicate(format: "label IN %@", ["完了", "追加", "Done", "Add"])).firstMatch
        for _ in 0..<4 where !(add.exists && add.isEnabled) {
            sleep(2)
            photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            sleep(1)
        }
        XCTAssertTrue(add.isEnabled, "a photo is chosen")
        add.tap()
        XCTAssertTrue(add.waitForNonExistence(timeout: 20))
        // Made ready and laid on the page, and there again when the app is opened the next time.
        let middle = CGRect(x: 200, y: 400, width: 400, height: 400)
        XCTAssertTrue(drawn(in: middle), "the photo is on the page")
        shot("photo-on-page")
        sleep(3)
        app.terminate()
        app.launch()
        XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
        XCTAssertTrue(drawn(in: middle), "the photo is still on the page")
        shot("photo-after-restart")
        XCTAssertEqual(app.state, .runningForeground)
    }
    private func drawn(in area: CGRect) -> Bool {
        for _ in 0..<20 {
            if ink(area) > 20_000 { return true }
            sleep(1)
        }
        return false
    }
}
