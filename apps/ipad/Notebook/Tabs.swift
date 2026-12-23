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
    /// The screen of a shared material on the page. The page keeps it while the material is in front or behind.
    private func screen(_ material: SharedMaterial) -> String { "shared:" + material.document }
    private func isFile(_ tab: NoteTab, _ doc: NotebookDocument?) -> Bool {
        guard let url = tab.url, let doc else { return false }
        return doc.fileURL.standardizedFileURL.path == url.standardizedFileURL.path
    }

    /// The tabs as the page draws them, and which screens it keeps. Kept for the next launch as well.
    func publishTabs() {
        let kept = [sharedFront, sharedBehind].compactMap { $0.flatMap { tabs.tab($0)?.material } }
        let live = openDocuments.compactMap { session(of: $0) } + kept.map(screen)
        let rows: [[String: String]] = tabs.tabs.map { tab in
            if let material = tab.material {
                return ["id": tab.id, "name": material.name, "session": kept.contains(material) ? screen(material) : "",
                        "shared": material.document, "actor": material.actor]
            }
            let doc = openDocuments.first { isFile(tab, $0) }
            return ["id": tab.id, "name": tab.url?.shownName ?? "", "session": doc.flatMap { session(of: $0) } ?? ""]
        }
        let front = sharedFront.flatMap { tabs.tab($0)?.material }.map(screen) ?? (document == nil ? "" : session)
        dispatch("sigma-tabs", ["tabs": rows, "front": front, "live": live] as [String: Any])
        // A note of the library is kept by its place and its own identifier, and one from outside by its bookmark (`LastNote`).
        for tab in tabs.tabs where tab.note == nil {
            guard let url = tab.url else { continue }
            tabs.identify(tab.id, as: openDocuments.first { isFile(tab, $0) }.map { LastNote.identifier(in: $0.bytes) } ?? LastNote.identifier(at: url))
        }
        let roots = roots
        let stored = tabs.stored { tab in
            guard let url = tab.url else { return nil }
            if let note = LastNote(url, id: tab.note, in: roots) { return (try? JSONEncoder().encode(note)).map { ["note": $0] } }
            return (try? url.bookmarkData(options: .minimalBookmark, includingResourceValuesForKeys: nil, relativeTo: nil)).map { ["bookmark": $0] }
        }
        UserDefaults.standard.set(stored, forKey: tabsKey)
    }
    /// The tabs of the last time. The one in front opens; the others wait until they are shown. Shared materials of
    /// an account which is not signed in now are not brought back. A note which is not at its place any more is looked
    /// for in the whole library first, away from the main thread.
    func restoreTabs(then show: @escaping (NoteTab?) -> Void) {
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.environment["SIGMA_UI_WORKSPACE_FRESH"] == "yes" { UserDefaults.standard.removeObject(forKey: tabsKey) }
        #endif
        sharedFront = nil
        sharedBehind = nil
        let kept = UserDefaults.standard.dictionary(forKey: tabsKey), actor = AccountStore.shared.user?.id, roots = roots
        var lost: [LastNote] = []
        func list(_ found: [String: URL]) -> NoteTabList {
            NoteTabList.restore(kept, actor: actor) { item in
                if let data = item["note"] as? Data, let note = try? JSONDecoder().decode(LastNote.self, from: data) {
                    if let url = note.here(in: roots) ?? note.id.flatMap({ found[$0] }) { return url }
                    lost.append(note)
                    return nil
                }
                var stale = false
                return (item["bookmark"] as? Data).flatMap {
                    try? URL(resolvingBookmarkData: $0, options: .withoutUI, relativeTo: nil, bookmarkDataIsStale: &stale)
                }
            }
        }
        tabs = list([:])
        guard !lost.isEmpty else { show(tabs.frontTab); return }
        let missing = lost
        Task {
            let found = await Task.detached {
                missing.reduce(into: [String: URL]()) { found, note in if let id = note.id { found[id] = note.elsewhere(in: roots) } }
            }.value
            // Another note may have been opened meanwhile, from Files.
            guard document == nil, sharedFront == nil, !switching else { return }
            tabs = list(found)
            show(tabs.frontTab)
        }
    }
    /// A tab comes to the front which has no screen yet. A shared material is opened by the page, which then says so
    /// (`showShared`); until then the one in front stays.
    func open(_ tab: NoteTab) {
        if let url = tab.url { requestOpen(url); return }
        guard let material = tab.material else { return }
        dispatch("sigma-shared-open", ["shared": material.document, "actor": material.actor, "name": material.name])
    }

    /// Strokes the page holds back are taken in and sent, then the files are written.
    func settlePage() async {
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in dispatch("sigma-flush", true) { done.resume() } }
        flush()
    }

    /// A press on the row of tabs, or a shared material the page has opened.
    func tabAction(_ body: [String: Any]) {
        let id = body["id"] as? String ?? ""
        switch body["operation"] as? String {
        case "switch":
            guard let tab = tabs.tab(id) else { return }
            if id == sharedBehind, let material = tab.material { Task { await showShared(material) } }
            else { open(tab) }
        case "close": Task { await closeTab(id) }
        // The sharing of a material has ended. Another screen is over it, or the library.
        case "ended":
            if id == sharedBehind { sharedBehind = nil }
            tabs.close(id)
            if id == sharedFront { leaveShared() }
            publishTabs()
        case "others": Task { await closeOthers(id) }
        case "order":
            tabs.order(body["ids"] as? [String] ?? [])
            publishTabs()
        case "shared":
            guard let actor = body["actor"] as? String, actor == AccountStore.shared.user?.id, let document = body["shared"] as? String,
                  SharedRoutes.safeName(document) else { publishTabs(); return }
            Task { await showShared(SharedMaterial(actor: actor, document: document, name: body["name"] as? String ?? "")) }
        default: break
        }
    }

    /// A shared material comes to the front in its tab. What was in front stays behind it; what was behind goes, so
    /// that two screens at most are kept, whichever kind they are.
    func showShared(_ material: SharedMaterial) async {
        guard !switching else { publishTabs(); return }
        let tab = tabs.tab(for: material)
        if let tab, tab.id == sharedFront { tabs.show(material); publishTabs(); return }
        switching = true
        if document != nil || sharedFront != nil { await takeCover(leaving: true) }
        await settlePage()
        clearQuestion()
        reloadWaiting = nil
        if let front = document {
            if let behind = parked { parked = nil; putAway(behind) }
            parked = Parked(doc: front, session: session, scope: scoped)
            document = nil
            scoped = nil
            sharedBehind = nil
        } else if let front = sharedFront {
            if let behind = parked { parked = nil; putAway(behind) }
            sharedBehind = front
        }
        let shown = tabs.show(material)
        if sharedBehind == shown.id { sharedBehind = nil }
        // Nothing was in front: one screen stays behind, not two.
        if parked != nil, sharedBehind != nil { sharedBehind = nil }
        sharedFront = shown.id
        switching = false
        publishTabs()
        flush()
    }

    /// The note behind comes to the front, as it was. What was in front goes behind.
    func showParked() async {
        guard let behind = parked, !switching else { return }
        switching = true
        // What the pencil wrote a moment ago goes to the note it was written on, not to the next one.
        await settlePage()
        clearQuestion()
        reloadWaiting = nil
        parked = document.map { Parked(doc: $0, session: session, scope: scoped) }
        if let front = sharedFront { sharedFront = nil; sharedBehind = front }
        document = behind.doc
        session = behind.session
        scoped = behind.scope
        switching = false
        library.follow(behind.doc.fileURL, in: self)
        if let key = library.key(behind.doc.fileURL, in: self) { RecentNotes.opened(key) }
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
        // What is behind closes without anything else changing.
        if id == sharedBehind {
            sharedBehind = nil
            tabs.close(id)
            publishTabs()
            return
        }
        if let behind = parked, isFile(tab, behind.doc) {
            parked = nil
            tabs.close(id)
            publishTabs()
            putAway(behind)
            return
        }
        let front = document.flatMap { isFile(tab, $0) ? $0 : nil }
        guard front != nil || id == sharedFront else {
            tabs.close(id)
            publishTabs()
            return
        }
        let next = tabs.neighbor(of: id)
        tabs.close(id)
        // A shared material in front closes: its screen goes once the next one is in front.
        if id == sharedFront {
            sharedFront = nil
            if let next, next.id == sharedBehind, let material = next.material {
                sharedBehind = nil
                sharedFront = next.id
                tabs.show(material)
                publishTabs()
            } else if let next, let behind = parked, isFile(next, behind.doc) {
                await showParked()
            } else if let next {
                publishTabs()
                open(next)
            } else {
                publishTabs()
                library.handle([:], in: self)
            }
            return
        }
        guard let front else { return }
        if let next, let behind = parked, isFile(next, behind.doc) {
            await showParked()
            if let gone = parked, gone.doc === front { parked = nil; publishTabs(); putAway(gone) }
            return
        }
        if let next, next.id == sharedBehind, let material = next.material {
            await showShared(material)
            if let gone = parked, gone.doc === front { parked = nil; publishTabs(); putAway(gone) }
            return
        }
        if let next, let url = next.url {
            // The note which closes is not kept behind the next one.
            closing = front
            requestOpen(url)
            return
        }
        // The last tab, or a shared material which the page opens next: the note's file closes now.
        await settlePage()
        let scope = scoped
        document = nil
        scoped = nil
        dispatch("sigma-closed", session)
        publishTabs()
        front.close { _ in scope?.stopAccessingSecurityScopedResource() }
        if let next { open(next) } else { library.handle([:], in: self) }
    }

    /// Every tab but this one closes. It comes to the front if it was not there.
    func closeOthers(_ id: String) async {
        guard tabs.tab(id) != nil, !switching else { return }
        let front = tabs.front
        for tab in tabs.tabs where tab.id != id && tab.id != front {
            if tab.id == sharedBehind { sharedBehind = nil }
            if let behind = parked, isFile(tab, behind.doc) { parked = nil; putAway(behind) }
            tabs.close(tab.id)
        }
        // The one in front closes last: the one asked for is then its only neighbour.
        if let front, front != id { await closeTab(front) } else { publishTabs() }
    }

    /// Signed out, or another account signed in: the shared materials of any other account leave the row before the
    /// page hears of the new account, so that none of them shows for a moment.
    func keepShared(of actor: String?) {
        let gone = tabs.keepMaterials(of: actor)
        guard !gone.isEmpty else { return }
        if let behind = sharedBehind, tabs.tab(behind) == nil { sharedBehind = nil }
        guard let front = sharedFront, tabs.tab(front) == nil else { publishTabs(); return }
        leaveShared()
        publishTabs()
        if document != nil { dispatch("sigma-return", true) } else { library.handle([:], in: self) }
    }

    /// The shared material in front is gone. The note behind it takes its place, if there is one.
    private func leaveShared() {
        sharedFront = nil
        guard let behind = parked else { return }
        parked = nil
        document = behind.doc
        session = behind.session
        scoped = behind.scope
        tabs.show(behind.doc.fileURL)
    }
}
