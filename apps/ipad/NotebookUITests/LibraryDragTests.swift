import XCTest

/// Notes and folders are dragged into folders and back up the path, by the system's drag and drop. An empty workspace of its own.
@MainActor
final class LibraryDragTests: UXMeasure {
    /// The one furthest down: the recent notes above the list have the same names.
    func item(_ name: String) -> XCUIElement {
        let all = app.buttons.matching(NSPredicate(format: "label == %@", name)).allElementsBoundByIndex
        return all.max { $0.frame.maxY < $1.frame.maxY } ?? control(name)
    }
    /// The cover of a note in the list, which is higher than a recent note.
    func listed(_ name: String, _ wanted: Bool) -> Bool {
        let until = Date(timeIntervalSinceNow: 8)
        repeat {
            let all = app.buttons.matching(NSPredicate(format: "label == %@", name)).allElementsBoundByIndex
            if all.contains(where: { $0.exists && $0.frame.height > 120 }) == wanted { return true }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.3))
        } while until > .now
        return false
    }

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
        XCTAssertTrue(listed("無題のノート 2", true))
    }

    /// Held, then carried onto the target, where it rests a moment so that the drop is seen.
    func carry(_ from: XCUIElement, to target: XCUIElement) {
        from.press(forDuration: 1.2, thenDragTo: target, withVelocity: 300, thenHoldForDuration: 0.8)
    }

    func testANoteGoesIntoAFolderAndBackUpThePath() {
        prepare()
        shot("d-00-library")
        carry(item("無題のノート"), to: item("数学"))
        XCTAssertTrue(listed("無題のノート", false))
        XCTAssertTrue(control("元のフォルダに戻す").waitForExistence(timeout: 5))
        shot("d-01-moved")
        tap("数学")
        XCTAssertTrue(listed("無題のノート", true))
        // The path above takes it back. The side bar has a button of the same name further left.
        let crumbs = app.buttons.matching(NSPredicate(format: "label == %@", "このiPad内")).allElementsBoundByIndex.filter(\.isHittable)
        guard let crumb = crumbs.max(by: { $0.frame.minX < $1.frame.minX }) else { XCTFail("no path"); return }
        carry(item("無題のノート"), to: crumb)
        XCTAssertTrue(listed("無題のノート", false))
        shot("d-02-up")
        // Taking it back puts it into the folder again.
        tap("元のフォルダに戻す")
        XCTAssertTrue(listed("無題のノート", true))
        shot("d-03-undone")
    }

    func testSeveralNotesMoveTogether() {
        prepare()
        tap("選択")
        item("無題のノート").tap(); item("無題のノート 2").tap()
        XCTAssertTrue(app.staticTexts["2件を選択"].waitForExistence(timeout: 5))
        shot("d-10-chosen")
        carry(item("無題のノート 2"), to: item("数学"))
        XCTAssertTrue(listed("無題のノート", false))
        XCTAssertTrue(listed("無題のノート 2", false))
        shot("d-11-moved")
        // More can be chosen until this is pressed.
        tap("選択解除"); tap("数学")
        XCTAssertTrue(listed("無題のノート", true))
        XCTAssertTrue(listed("無題のノート 2", true))
    }

    /// A drop which changes nothing does nothing: the folder which is shown, or a folder onto itself.
    func testNothingHappensWhereItCannotLand() {
        prepare()
        carry(item("無題のノート"), to: item("無題のノート 2"))
        sleep(1)
        XCTAssertTrue(listed("無題のノート", true))
        XCTAssertFalse(control("元のフォルダに戻す").exists)
        // Lifted and let go where it was: it does not open either.
        carry(item("数学"), to: item("数学"))
        sleep(1)
        XCTAssertTrue(listed("無題のノート", true))
        XCTAssertTrue(item("数学").exists)
        XCTAssertFalse(control("元のフォルダに戻す").exists)
        // The next touch is a tap again.
        tap("数学")
        XCTAssertTrue(listed("無題のノート", false))
    }
}
