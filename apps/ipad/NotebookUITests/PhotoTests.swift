import XCTest

/// A photo from the library goes onto the page of the note. The picker of the system asks for no permission.
/// The camera and the scanner of documents are not in the simulator; they are looked at on an iPad.
@MainActor
final class PhotoTests: UXMeasure {
    func testAPhotoFromTheLibraryLiesOnThePage() {
        start()
        makeNote()
        XCTAssertTrue(control("ペン").waitForExistence(timeout: 20))
        sleep(2)
        let before = app.webViews.images.count
        XCTAssertTrue(tap("写真"))
        choose("写真から選ぶ")
        // The picker runs in its own process; its photos are seen through the app.
        let photo = app.images.matching(identifier: "PXGGridLayout-Info").firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 20), "the picker shows the library")
        shot("photo-picker")
        photo.tap()
        let add = app.buttons.matching(NSPredicate(format: "label IN %@", ["完了", "追加", "Done", "Add"])).firstMatch
        if add.waitForExistence(timeout: 3) { add.tap() }
        // Made ready and laid on the page.
        let shown = expectation(for: NSPredicate { _, _ in self.app.webViews.images.count > before }, evaluatedWith: nil)
        wait(for: [shown], timeout: 20)
        sleep(1)
        shot("photo-on-page")
        XCTAssertEqual(app.state, .runningForeground)
    }
}
