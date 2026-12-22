import XCTest

/// Notes and folders are dragged into folders and back up the path, by the system's drag and drop. An empty workspace of its own.
@MainActor
final class LibraryDragTests: UXMeasure {
    func item(_ name: String) -> XCUIElement { control(name) }

    /// A fresh place with a folder and two notes, and the library shown.
    func prepare() {
        app.launchEnvironment["SIGMA_UI_WORKSPACE"] = "yes"
        app.launchEnvironment["SIGMA_UI_WORKSPACE_FRESH"] = "yes"
        start()
        XCTAssertTrue(control("新しく作る").waitForExistence(timeout: 30))
        for _ in 0..<2 {
            tap("新しく作る"); choose("ノート"); tap("作成", timeout: 10)
            XCTAssertTrue(control("書く").waitForExistence(timeout: 20))
            sleep(1)
            tap("ワークスペース", timeout: 10)
        }
        tap("新しく作る", timeout: 10); choose("新しいフォルダ")
        let field = app.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.typeText("数学")
        tap("作成")
        XCTAssertTrue(item("数学").waitForExistence(timeout: 8))
        XCTAssertTrue(item("無題のノート 2").waitForExistence(timeout: 8))
    }

    /// Held, then carried onto the target, where it rests a moment so that the drop is seen.
    func carry(_ from: XCUIElement, to target: XCUIElement) {
        from.press(forDuration: 1.2, thenDragTo: target, withVelocity: 300, thenHoldForDuration: 0.8)
    }

    func testANoteGoesIntoAFolderAndBackUpThePath() {
        prepare()
        shot("d-00-library")
        carry(item("無題のノート"), to: item("数学"))
        XCTAssertTrue(item("無題のノート").waitForNonExistence(timeout: 8))
        XCTAssertTrue(control("取り消す").waitForExistence(timeout: 5))
        shot("d-01-moved")
        tap("数学")
        XCTAssertTrue(item("無題のノート").waitForExistence(timeout: 8))
        // The path above takes it back. The side bar has a button of the same name further left.
        let crumbs = app.buttons.matching(NSPredicate(format: "label == %@", "このiPad内")).allElementsBoundByIndex.filter(\.isHittable)
        guard let crumb = crumbs.max(by: { $0.frame.minX < $1.frame.minX }) else { XCTFail("no path"); return }
        carry(item("無題のノート"), to: crumb)
        XCTAssertTrue(item("無題のノート").waitForNonExistence(timeout: 8))
        shot("d-02-up")
        // Taking it back puts it into the folder again.
        tap("取り消す")
        XCTAssertTrue(item("無題のノート").waitForExistence(timeout: 8))
        shot("d-03-undone")
    }

    func testSeveralNotesMoveTogether() {
        prepare()
        tap("選択")
        tap("無題のノート"); tap("無題のノート 2")
        XCTAssertTrue(app.staticTexts["2件を選択"].waitForExistence(timeout: 5))
        shot("d-10-chosen")
        carry(item("無題のノート 2"), to: item("数学"))
        XCTAssertTrue(item("無題のノート").waitForNonExistence(timeout: 8))
        XCTAssertFalse(item("無題のノート 2").exists)
        shot("d-11-moved")
        // More can be chosen until this is pressed.
        tap("完了"); tap("数学")
        XCTAssertTrue(item("無題のノート").waitForExistence(timeout: 8))
        XCTAssertTrue(item("無題のノート 2").exists)
    }

    /// A drop which changes nothing does nothing: the folder which is shown, or a folder onto itself.
    func testNothingHappensWhereItCannotLand() {
        prepare()
        carry(item("無題のノート"), to: item("無題のノート 2"))
        sleep(1)
        XCTAssertTrue(item("無題のノート").exists)
        XCTAssertFalse(control("取り消す").exists)
        // Lifted and let go where it was: it does not open either.
        carry(item("数学"), to: item("数学"))
        sleep(1)
        XCTAssertTrue(item("無題のノート").exists)
        XCTAssertTrue(item("数学").exists)
        XCTAssertFalse(control("取り消す").exists)
        // The next touch is a tap again.
        tap("数学")
        XCTAssertTrue(item("無題のノート").waitForNonExistence(timeout: 8))
    }
}
