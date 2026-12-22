import UIKit

/// The note shown before the one in front. Its file stays open, and the page keeps its screen as it was, history of
/// changes included, so that going back is immediate. It goes on saving under its own session, and its file is read
/// again when another device changes it. There is only ever one: memory holds two notes at most.
struct Parked {
    let doc: NotebookDocument
    var session: String
    let scope: URL?
}

extension NotebookController {
    private var tabsKey: String { "sigma-note-tabs" }

    /// The files which are open now: the one in front and the one behind.
    var openDocuments: [NotebookDocument] { [document, parked?.doc].compactMap { $0 } }
    func isOpen(_ doc: NotebookDocument) -> Bool { doc === document || doc === parked?.doc }
    /// The screen of the page which shows the note, when it has one.
    func session(of doc: NotebookDocument) -> String? { doc === document ? session : doc === parked?.doc ? parked?.session : nil }
    func document(for screen: String) -> NotebookDocument? {
        screen == session ? document : screen == parked?.session ? parked?.doc : nil
    }

    /// The tabs as the page draws them, and which screens it keeps. Kept for the next launch as well.
    func publishTabs() {
        let live = openDocuments.compactMap { session(of: $0) }
        let rows: [[String: String]] = tabs.tabs.map { tab in
            let doc = openDocuments.first { $0.fileURL.standardizedFileURL.path == tab.url.path }
            return ["id": tab.id, "name": tab.url.shownName, "session": doc.flatMap { session(of: $0) } ?? ""]
        }
        dispatch("sigma-tabs", ["tabs": rows, "front": document == nil ? "" : session, "live": live] as [String: Any])
        let stored = tabs.stored { try? $0.bookmarkData(options: .minimalBookmark, includingResourceValuesForKeys: nil, relativeTo: nil) }
        UserDefaults.standard.set(stored, forKey: tabsKey)
    }
    /// The tabs of the last time. The one in front opens; the others wait until they are shown.
    func restoreTabs() -> URL? {
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.environment["SIGMA_UI_WORKSPACE_FRESH"] == "yes" { UserDefaults.standard.removeObject(forKey: tabsKey) }
        #endif
        tabs = NoteTabList.restore(UserDefaults.standard.dictionary(forKey: tabsKey)) { data in
            var stale = false
            return try? URL(resolvingBookmarkData: data, options: .withoutUI, relativeTo: nil, bookmarkDataIsStale: &stale)
        }
        return tabs.frontTab?.url
    }

    /// Strokes the page holds back are taken in and sent, then the files are written.
    func settlePage() async {
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in dispatch("sigma-flush", true) { done.resume() } }
        flush()
    }

    /// A press on the row of tabs.
    func tabAction(_ body: [String: Any]) {
        let id = body["id"] as? String ?? ""
        switch body["operation"] as? String {
        case "switch":
            guard let tab = tabs.tab(id) else { return }
            requestOpen(tab.url)
        case "close": Task { await closeTab(id) }
        case "order":
            tabs.order(body["ids"] as? [String] ?? [])
            publishTabs()
        case "new":
            // The library, where the next note is chosen. It opens in a tab of its own.
            Task { await takeCover(); library.handle([:], in: self) }
        default: break
        }
    }

    /// The note behind comes to the front, as it was. The one in front goes behind.
    func showParked() async {
        guard let behind = parked, !switching else { return }
        switching = true
        // What the pencil wrote a moment ago goes to the note it was written on, not to the next one.
        await settlePage()
        clearQuestion()
        reloadWaiting = nil
        parked = document.map { Parked(doc: $0, session: session, scope: scoped) }
        document = behind.doc
        session = behind.session
        scoped = behind.scope
        covered = nil
        switching = false
        library.follow(behind.doc.fileURL, in: self)
        tabs.show(behind.doc.fileURL)
        publishTabs()
        dispatch("sigma-return", true)
        flush()
        // It changed elsewhere while it was behind, and could not be read again then.
        if behind.doc.stale { display(behind.doc, again: true) }
    }

    /// The file of the note behind is closed, and the page lets its screen go.
    func putAway(_ behind: Parked) {
        behind.doc.close { _ in behind.scope?.stopAccessingSecurityScopedResource() }
    }

    func closeTab(_ id: String) async {
        guard let tab = tabs.tab(id), !switching else { return }
        let path = tab.url.standardizedFileURL.path
        if let behind = parked, behind.doc.fileURL.standardizedFileURL.path == path {
            parked = nil
            tabs.close(id)
            publishTabs()
            putAway(behind)
            return
        }
        guard let front = document, front.fileURL.standardizedFileURL.path == path else {
            tabs.close(id)
            publishTabs()
            return
        }
        let next = tabs.neighbor(of: id)
        tabs.close(id)
        if let next, let behind = parked, behind.doc.fileURL.standardizedFileURL.path == next.url.standardizedFileURL.path {
            await showParked()
            if let gone = parked, gone.doc === front { parked = nil; publishTabs(); putAway(gone) }
            return
        }
        if let next {
            // The note which closes is not kept behind the next one.
            closing = front
            requestOpen(next.url)
            return
        }
        // The last tab: the library is shown.
        await settlePage()
        let scope = scoped
        document = nil
        scoped = nil
        dispatch("sigma-closed", session)
        publishTabs()
        front.close { _ in scope?.stopAccessingSecurityScopedResource() }
        library.handle([:], in: self)
    }
}
