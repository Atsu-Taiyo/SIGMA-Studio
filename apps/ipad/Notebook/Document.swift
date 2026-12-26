import UIKit
import UniformTypeIdentifiers

// UIDocument coordinates writes with Files providers, including iCloud Drive.
final class NotebookDocument: UIDocument {
    var bytes = Data()
    var externalChange: (() -> Void)?
    /// It was made for writing which the material it comes from cannot hold.
    var separated = false
    /// Written while the file was being moved or read by someone else. It goes in when that is over.
    var waiting: Data?
    /// What the page has written, also what the file does not have yet.
    var latest: Data { waiting ?? bytes }
    /// The file was read again, and the page does not show that yet. What it saves meanwhile is out of date.
    var stale = false
    /// Strokes the page has taken into the note, which `InkJournal` keeps until a saved file has them.
    var taken = Set<String>()
    /// What the last save wrote.
    private(set) var written = Data()
    /// Another writer changed the file after this one last read or wrote it. Writing now would lose that change.
    var outdated = false
    /// When the file was last read or written here.
    private var known: Date?
    private static func changed(_ url: URL) -> Date? {
        (try? FileManager.default.attributesOfItem(atPath: url.path))?[.modificationDate] as? Date
    }
    override func writeContents(_ contents: Any, andAttributes attributes: [AnyHashable: Any]? = nil, safelyTo url: URL,
                                for saveOperation: UIDocument.SaveOperation) throws {
        if saveOperation == .forOverwriting, let known, let now = Self.changed(url), now != known {
            outdated = true
            throw CocoaError(.fileWriteUnknown)
        }
        try super.writeContents(contents, andAttributes: attributes, safelyTo: url, for: saveOperation)
        known = Self.changed(url)
    }
    override func read(from url: URL) throws {
        let date = Self.changed(url)
        try super.read(from: url)
        known = date
    }
    override func contents(forType typeName: String) throws -> Any {
        written = bytes
        return bytes
    }
    override func load(fromContents contents: Any, ofType typeName: String?) throws {
        guard let data = contents as? Data, !data.isEmpty, String(data: data, encoding: .utf8) != nil else {
            throw CocoaError(.fileReadCorruptFile)
        }
        // Read again because the file changed elsewhere. What the page sent before is out of date: written now, it
        // would undo that change. Its strokes are in the journal and go into the page which shows the file next, and
        // the page looks after what else is new on it (`unsaved.ts`).
        if !bytes.isEmpty {
            stale = true
            waiting = nil
        }
        bytes = data
    }
    func settle() {
        guard let waiting else { return }
        self.waiting = nil
        bytes = waiting
        updateChangeCount(.done)
    }
    override func close(completionHandler: ((Bool) -> Void)? = nil) {
        settle()
        super.close(completionHandler: completionHandler)
    }
    /// UIDocument reads the file again by itself when another writer changed it, and allows one reading at a time.
    private var reverting = false, readAgain = false
    override func revert(toContentsOf url: URL, completionHandler: ((Bool) -> Void)? = nil) {
        reverting = true
        super.revert(toContentsOf: url) { success in
            self.reverting = false
            if success { self.externalChange?() }
            completionHandler?(success)
            // It may have read the file before the change which refused the save.
            if self.readAgain {
                self.readAgain = false
                self.catchUp()
            }
        }
    }
    /// A save was refused because the file changed elsewhere: read it, unless that is going on already.
    func catchUp() {
        guard !reverting else { readAgain = true; return }
        guard !documentState.contains(.closed), Self.changed(fileURL) != known else { return }
        revert(toContentsOf: fileURL)
    }
}

extension NotebookController: UIDocumentPickerDelegate {
    var local: URL {
        let home = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.environment["SIGMA_UI_WORKSPACE"] == "yes" {
            return home.appendingPathComponent("Workspace QA",isDirectory:true)
        }
        #endif
        return home
    }

    private var locationKey: String { "sigma-notebook-directory" }
    var notesFolder: URL { notebookDirectory ?? local }

    func resume() {
        if let bookmark = UserDefaults.standard.data(forKey:locationKey) {
            var stale=false
            if let url=try? URL(resolvingBookmarkData:bookmark,options:.withoutUI,relativeTo:nil,bookmarkDataIsStale:&stale),
               url.startAccessingSecurityScopedResource() {
                notebookDirectory=url
            } else { status("保存先に接続できないため、このiPadに保存します") }
        }
        #if DEBUG && targetEnvironment(simulator)
        if ProcessInfo.processInfo.environment["SIGMA_UI_WORKSPACE"] == "yes" {
            if ProcessInfo.processInfo.environment["SIGMA_UI_WORKSPACE_FRESH"] == "yes" { try? FileManager.default.removeItem(at: local) }
            try? FileManager.default.createDirectory(at:local,withIntermediateDirectories:true)
            // The tabs of the run before, for a test of what comes back after a restart. The list would come over the note.
            if ProcessInfo.processInfo.environment["SIGMA_UI_TABS"] == "yes" {
                restoreTabs { if let tab = $0 { self.open(tab) } else { self.library.handle(["operation":"local"],in:self) } }
            } else { library.handle(["operation":"local"],in:self) }
            return
        }
        if let name = ProcessInfo.processInfo.environment["SIGMA_UI_OPEN"] {
            requestOpen(local.appendingPathComponent(name))
            return
        }
        if let sample = ProcessInfo.processInfo.environment["SIGMA_UI_IMPORT"], let data = Data(base64Encoded:sample) {
            let url=local.appendingPathComponent("UI "+String(UUID().uuidString.prefix(8))+".goodnotes")
            try? data.write(to:url,options:.withoutOverwriting)
            requestOpen(url)
            return
        }
        if let fixture = ProcessInfo.processInfo.environment["SIGMA_UI_FIXTURE"] {
            let url = unique("UI Test")
            do {
                try Data(fixture.utf8).write(to: url, options: .withoutOverwriting)
                requestOpen(url)
            } catch { assertionFailure("Could not write fixture") }
            return
        }
        #endif
        // The tabs of the last time come back. Only the one in front is read now.
        restoreTabs { _ in
            Task {
                // Before a note is opened, so that it opens under the name which was typed.
                await self.library.finishNaming(in: self)
                let tab = self.tabs.frontTab
                // A shared material is opened by the page once it has the account. The library is under it until then.
                if tab?.url == nil { self.library.handle([:],in:self) }
                if let tab { self.open(tab) }
            }
        }
    }
    var roots: [LastNote.Root: URL] {
        var roots: [LastNote.Root: URL] = [.local: local]
        if let notebookDirectory { roots[.chosen] = notebookDirectory }
        return roots
    }

    private func unique(_ title: String) -> URL { library.free(title, folder: false, in: notesFolder) }

    /// `again`: its file changed elsewhere while it was open; the screen of the same note is replaced, in front or behind.
    /// `keep`: the screen of the note which stays open behind this one.
    func display(_ doc: NotebookDocument, again: Bool = false, keep: String? = nil) {
        doc.stale = false
        let next = UUID().uuidString
        var replaces = ""
        if doc === parked?.doc {
            replaces = parked?.session ?? ""
            parked?.session = next
        } else {
            clearQuestion()
            if again { replaces = session }
            session = next
        }
        // The file and the note have one name. A file from elsewhere keeps the title it came with.
        let name = library.key(doc.fileURL, in: self) == nil ? "" : doc.fileURL.shownName
        inkSessions = (inkSessions + [(next, inkKey(doc.fileURL))]).suffix(16)
        dispatch("sigma-open", ["session":next, "json":String(data: doc.bytes, encoding: .utf8) ?? "", "name":name,
                                "again":again, "replaces":replaces, "keep":keep ?? "",
                                "ink":InkJournal.strokes(for: inkKey(doc.fileURL))])
    }

    /// After a move or a new name the tabs show the note at its new place, under its new name.
    func moved(from old: URL, to new: URL) {
        tabs.moved(from: old, to: new)
        publishTabs()
    }
    /// Its file is about to go away.
    /// Its tab closes with it. The note behind, if it stays, comes to the front under the library.
    func closeDocument(under item: URL) async {
        func under(_ doc: NotebookDocument) -> Bool {
            let path = doc.fileURL.standardizedFileURL.path
            return path == item.path || path.hasPrefix(item.path+"/")
        }
        tabs.remove(under: item)
        if let behind = parked, under(behind.doc) {
            parked = nil
            if !behind.doc.documentState.contains(.closed) { _ = await behind.doc.close() }
            behind.scope?.stopAccessingSecurityScopedResource()
        }
        if let document, under(document) {
            if !document.documentState.contains(.closed) { _ = await document.close() }
            dispatch("sigma-closed", session)
            scoped?.stopAccessingSecurityScopedResource()
            self.document = nil
            scoped = nil
            if let behind = parked {
                parked = nil
                self.document = behind.doc
                session = behind.session
                scoped = behind.scope
                tabs.show(behind.doc.fileURL)
            }
        }
        publishTabs()
    }

    func requestOpen(_ url: URL) {
        guard ready else { requestedURL = url; return }
        requestedURL = nil
        guard !switching, url.isFileURL else { return }
        if url.standardizedFileURL.path == document?.fileURL.standardizedFileURL.path { dispatch("sigma-return",true); return }
        if url.standardizedFileURL.path == parked?.doc.fileURL.standardizedFileURL.path { Task { await showParked() }; return }
        let scope = url.startAccessingSecurityScopedResource() ? url : nil
        let ext = url.pathExtension.lowercased()
        if ["zip","goodnotes","pdf","pptx","tex","latex"].contains(ext) || UTType(filenameExtension: ext)?.conforms(to: .image) == true {
            importNotebook(url, scope: scope)
            return
        }
        guard ["sigma","sigmadoc","json"].contains(ext) else {
            scope?.stopAccessingSecurityScopedResource()
            status("未対応のファイル形式です")
            return
        }
        switching = true
        let logo = showLoading(), doc = NotebookDocument(fileURL: url)
        opening = doc
        doc.open { success in
            guard self.opening === doc else {
                if success { doc.close { _ in scope?.stopAccessingSecurityScopedResource() } } else { scope?.stopAccessingSecurityScopedResource() }
                return
            }
            self.opening = nil
            self.switching = false
            guard success else {
                self.dispatch("sigma-loading", false)
                scope?.stopAccessingSecurityScopedResource()
                if self.document == nil { DispatchQueue.main.async { self.library.handle([:],in:self) } }
                // A tab whose file cannot be opened any more goes away.
                if let tab = self.tabs.tab(for: url) { self.tabs.close(tab.id); self.publishTabs() }
                self.status("開けませんでした。ファイルを選び直してください")
                return
            }
            self.replace(with: doc, scope: scope, after: logo)
        }
    }

    /// The page shows its logo if this takes long, until the note is there. Once the logo is drawn it moves by itself, however busy
    /// the page is with the note.
    private func showLoading() -> Task<Void, Never> {
        Task {
            _ = try? await web.callAsyncJavaScript("""
                window.dispatchEvent(new CustomEvent("sigma-loading", {detail: true}));
                const drawn = new Promise(done => requestAnimationFrame(() => setTimeout(done)));
                await Promise.race([drawn, new Promise(done => setTimeout(done, 100))]);
                """, arguments: [:], in: nil, contentWorld: .page)
        }
    }

    /// The person goes back to the library instead of waiting for a note. It is closed again when its file is there.
    func stopOpening() {
        guard opening != nil else { return }
        opening = nil
        switching = false
    }

    /// The note comes to the front in a tab. The one in front stays open behind it; the one which was behind is put away.
    private func replace(with doc: NotebookDocument, scope: URL?, after logo: Task<Void, Never>) {
        guard !switching else { return }
        switching = true
        web.isUserInteractionEnabled = false
        let leaving = document.flatMap { $0.documentState.contains(.closed) ? nil : $0 }
        let closes = closing
        closing = nil
        Task {
            await logo.value
            if leaving != nil {
                await takeCover(leaving: true)
                // What the pencil wrote a moment ago goes to the note it was written on.
                await settlePage()
            }
            if let behind = parked { parked = nil; putAway(behind) }
            // Two screens at most: the note which leaves takes the place behind, or the shared material which was in front.
            if let leaving, leaving !== closes { sharedBehind = nil }
            else if let shown = sharedFront { sharedBehind = shown }
            sharedFront = nil
            if let leaving, leaving !== closes {
                parked = Parked(doc: leaving, session: session, scope: scoped)
            } else if let leaving {
                let scope = scoped
                leaving.close { _ in scope?.stopAccessingSecurityScopedResource() }
            } else {
                scoped?.stopAccessingSecurityScopedResource()
            }
            switching = false
            web.isUserInteractionEnabled = true
            reloadWaiting = nil
            scoped = scope
            document = doc
            library.follow(doc.fileURL, in: self)
            if let key = library.key(doc.fileURL, in: self) { RecentNotes.opened(key) }
            watch(doc)
            tabs.show(doc.fileURL)
            display(doc, keep: parked?.session)
            publishTabs()
            flush()
        }
    }

    private func watch(_ doc: NotebookDocument) {
        doc.externalChange = { [weak self, weak doc] in
            guard let self, let doc, self.isOpen(doc), !doc.documentState.contains(.inConflict) else { return }
            self.reload(doc)
        }
    }
    /// The file changed elsewhere. A stroke under the pencil goes to the app before the page is replaced.
    private func reload(_ doc: NotebookDocument) {
        // A note behind has no pencil on it. Its screen is replaced, and stays behind.
        if doc === parked?.doc, !switching { display(doc, again: true); return }
        guard !input.writing || doc !== document else { reloadWaiting = doc; return }
        reloadWaiting = nil
        display(doc, again: true)
    }
    func lifted() {
        guard let doc = reloadWaiting else { return }
        // The page sends the stroke as soon as it sees the pencil leave.
        DispatchQueue.main.asyncAfter(deadline: .now()+0.15) { [weak self] in
            guard let self, self.reloadWaiting === doc, !self.input.writing else { return }
            self.reloadWaiting = nil
            if self.document === doc { self.display(doc, again: true) }
        }
    }
    /// The desktop app cannot open what a pen writes. The material stays as it can read it, and the
    /// note goes on under a name of its own next to it, without a pause for the hand.
    private func separate(_ json: String) {
        guard let original = document else { return }
        if let next = separating {
            next.bytes = Data(json.utf8)
            next.updateChangeCount(.done)
            return
        }
        let place = original.fileURL
        let folder = library.key(place, in: self) == nil ? library.destination(in: self) : place.deletingLastPathComponent()
        let next = NotebookDocument(fileURL: library.free(place.deletingPathExtension().lastPathComponent+"（iPad）", folder: false, in: folder))
        next.separated = true
        next.bytes = Data(json.utf8)
        separating = next
        next.save(to: next.fileURL, for: .forCreating) { success in
            MainActor.assumeIsolated { self.separated(original, as: next, success: success) }
        }
    }
    private func separated(_ original: NotebookDocument, as next: NotebookDocument, success: Bool) {
        self.separating = nil
        guard success, self.document === original else {
            if !success { self.status("書き込みを保存できませんでした。空き容量と保存先を確かめてください") }
            next.close()
            return
        }
        self.document = next
        // What was written before the note had a file of its own belongs to it now.
        next.taken = original.taken
        inkMoved(inkKey(original.fileURL), to: inkKey(next.fileURL))
        let scope = self.scoped
        self.scoped = nil
        // Text edited before the first stroke still belongs to the material.
        original.close { _ in scope?.stopAccessingSecurityScopedResource() }
        self.library.follow(next.fileURL, in: self)
        self.watch(next)
        // The tab goes on with the note of its own.
        self.tabs.moved(from: original.fileURL, to: next.fileURL)
        self.publishTabs()
        self.dispatch("sigma-separated", ["from": original.fileURL.shownName, "to": next.fileURL.shownName])
        flush()
    }

    /// The key under which `InkJournal` keeps the strokes of a note. A note from outside the library has its path.
    func inkKey(_ url: URL) -> String { library.key(url, in: self) ?? "file:" + url.standardizedFileURL.path }
    /// The strokes of a note, and the sessions which write to it, follow the note when it moves.
    func inkMoved(_ old: String, to new: String) {
        InkJournal.move(old, to: new)
        inkSessions = inkSessions.map { entry in
            entry.key == old || entry.key.hasPrefix(old + "/") ? (entry.session, new + entry.key.dropFirst(old.count)) : entry
        }
    }
    /// A stroke from the page: written, taken into the note, or gone again before a file had it. It belongs to the
    /// note its screen was opened with, also when the note has been read again since; never to another note.
    func ink(_ body: [String:Any]) {
        guard let from = body["session"] as? String,
              let key = SharedRoutes.strokes(from) ?? inkSessions.last(where: { $0.session == from })?.key else { return }
        let ids = Set(body["ids"] as? [String] ?? [])
        // The note which is open now, in front or behind, when it is the same one, and the screen which shows it.
        let open = openDocuments.first { inkKey($0.fileURL) == key }
        let screen = open.flatMap { session(of: $0) } ?? ""
        let here = from == screen
        switch body["operation"] as? String {
        case "add":
            guard let id = body["id"] as? String, let json = body["json"] as? String else { return }
            InkRest.device.written()
            InkJournal.add(id, json: json, for: key)
            // It left a screen which was replaced meanwhile: the one there now takes it.
            if !here, open != nil { dispatch("sigma-ink-late", ["session":screen, "strokes":[json]]) }
        case "taken":
            // What an older screen took in was never saved from it: the strokes stay kept.
            if here { open?.taken.formUnion(ids) }
        case "drop":
            open?.taken.subtract(ids)
            InkJournal.remove(ids, for: key)
            if !here, open != nil { dispatch("sigma-ink-dropped", ["session":screen, "ids":Array(ids)]) }
        default: break
        }
    }
    /// The saved file has some of the strokes taken in. Those are let go; the others wait for the next save.
    private func settleInk(_ document: NotebookDocument) {
        InkJournal.settle(document.taken, written: document.written, for: inkKey(document.fileURL)) { [weak self] found in
            document.taken.subtract(found)
            if self?.isOpen(document) == true { self?.dispatch("sigma-ink-kept", Array(found)) }
        }
    }

    /// What a screen of the page saves goes to the note it shows, in front or behind; from any other screen, nowhere.
    func save(_ json: String, separate: Bool = false, session from: String) {
        // The file changed and the page shows the note as it was: what it saves now would undo that change.
        // Its strokes are kept in the journal and go into the page which is read next. A note in conflict is not read
        // again, and what the page has stays to be saved under another name.
        guard let document = document(for: from) else { return }
        let front = document === self.document
        guard document.documentState.contains(.inConflict) || (!document.stale && (!front || reloadWaiting == nil)) else { return }
        if separate, !document.separated {
            if front { self.separate(json) }
            return
        }
        guard !document.documentState.contains(.inConflict) else {
            status("同期に競合があります。別名で保存してください")
            return
        }
        let data = Data(json.utf8)
        guard document.latest != data else { return }
        if front { dispatch("sigma-saved","") }
        document.waiting = data
        if !document.documentState.contains(.editingDisabled) { write(document) }
        InkRest.device.written()
        if let key = library.key(document.fileURL, in: self) { Task { await NoteInk.device.changed(.init(key: key, file: document.fileURL, open: data)) } }
    }
    private func write(_ document: NotebookDocument) {
        document.settle()
        NSObject.cancelPreviousPerformRequests(withTarget: self, selector: #selector(flush), object: nil)
        // The last stroke can arrive when the app is already on its way out.
        if UIApplication.shared.applicationState == .active { perform(#selector(flush), with: nil, afterDelay: 0.3) }
        else { flush() }
    }

    private func didSave(_ document: NotebookDocument) {
        guard !document.hasUnsavedChanges, document === self.document else { return }
        let cloud = FileManager.default.isUbiquitousItem(at: document.fileURL)
        dispatch("sigma-saved", cloud ? "iCloud Drive に保存" : "保存済み")
    }

    @objc func flush() {
        for document in openDocuments { write(file: document) }
    }
    private func write(file document: NotebookDocument) {
        guard document.hasUnsavedChanges, !document.documentState.contains(.inConflict) else { return }
        document.autosave { success in
            guard self.isOpen(document) else { return }
            // The file is read again instead, with the change from elsewhere. Strokes wait in the journal meanwhile.
            if !success, document.outdated {
                document.outdated = false
                // Not inside the save, which is still going on.
                DispatchQueue.main.async { if self.isOpen(document) { document.catchUp() } }
                return
            }
            if success { self.didSave(document); self.settleInk(document) }
            else { self.status("保存に失敗しました") }
        }
    }
    /// Strokes the page has drawn but not yet taken into the note are taken in first, then the file is written.
    @objc func resign() {
        dispatch("sigma-flush", true) { self.flush() }
    }
    /// Leaves time for a stroke which is still between the page and the file.
    @objc func finishInBackground() {
        InkRest.device.away(true)
        var task = UIBackgroundTaskIdentifier.invalid
        let end = {
            guard task != .invalid else { return }
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
        task = UIApplication.shared.beginBackgroundTask(withName: "Save note", expirationHandler: end)
        flush()
        // An open shared material writes what is still on its way into its journal.
        dispatch("sigma-background", true)
        DispatchQueue.main.asyncAfter(deadline: .now()+2, execute: end)
    }
    @objc func documentStateChanged(_ notification: Notification) {
        guard let doc = notification.object as? NotebookDocument, isOpen(doc) else { return }
        if doc.documentState.contains(.inConflict) { status("同期に競合があります。別名で保存してください") }
        else if doc.documentState.contains(.savingError) { status("保存に失敗しました") }
        else if doc.waiting != nil, !doc.documentState.contains(.editingDisabled) { write(doc) }
    }

    func chooseDirectory() {
        let picker=UIDocumentPickerViewController(forOpeningContentTypes:[.folder], asCopy:false)
        picker.delegate=self
        present(picker, animated:true)
    }
    /// 「取り込む」 asks for a file. The page gets it whole, or nothing: none was chosen, or the person did not wait for it.
    func chooseFile(_ extensions: [String]) async throws -> (name: String, data: Data)? {
        guard let url = await picker.choose(extensions.compactMap { UTType(filenameExtension: $0) }, over: self) else { return nil }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let ticket = UUID()
        arriving = ticket
        dispatch("sigma-import-progress", ["name":url.deletingPathExtension().lastPathComponent, "done":0, "total":0] as [String:Any])
        let read = await Task.detached { try Self.contents(of: url) }.result
        guard arriving == ticket else { return nil }
        arriving = nil
        dispatch("sigma-import-progress", ["name":""])
        return (url.lastPathComponent, try read.get())
    }
    /// What is in a file. One which is still in the cloud arrives first.
    nonisolated static func contents(of url: URL) throws -> Data {
        var refused: NSError?, result: Result<Data, Error> = .failure(CocoaError(.fileReadUnknown))
        NSFileCoordinator().coordinate(readingItemAt: url, options: .withoutChanges, error: &refused) { url in
            result = Result {
                guard let size = try url.resourceValues(forKeys:[.fileSizeKey]).fileSize, size<=256*1024*1024 else { throw CocoaError(.fileReadTooLarge) }
                return try Data(contentsOf: url, options: .mappedIfSafe)
            }
        }
        if let refused { throw refused }
        return try result.get()
    }
    /// Why a file did not come in.
    static func refusal(_ error: Error) -> String {
        (error as? CocoaError)?.code == .fileReadTooLarge ? "256MBまでのファイルを取り込めます。" : "ファイルを確かめて、もう一度お試しください。"
    }
    /// Where a copy lies before it is handed over. It goes under the name of the note.
    func copyURL(_ ext: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent(document?.fileURL.shownName ?? "ノート").appendingPathExtension(ext)
    }
    /// Where a file lies on its way out, in a folder of its own.
    func temporaryFile(_ name: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent(name.replacingOccurrences(of: "/", with: "-"))
    }
    /// A file made on the page goes to the share sheet, under the name the page gives it.
    func shareFile(_ data: Data, name: String) {
        do {
            let url = try temporaryFile(name)
            try data.write(to: url, options: .atomic)
            let sheet=UIActivityViewController(activityItems:[url],applicationActivities:nil)
            sheet.popoverPresentationController?.sourceView=web
            sheet.popoverPresentationController?.sourceRect=CGRect(x:web.bounds.width-45,y:12,width:36,height:36)
            present(sheet,animated:true)
        } catch { status("出力できませんでした") }
    }
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let url=urls.first else { return }
        let opened=url.startAccessingSecurityScopedResource()
        do {
            let bookmark=try url.bookmarkData(options:.minimalBookmark,includingResourceValuesForKeys:nil,relativeTo:nil)
            UserDefaults.standard.set(bookmark,forKey:locationKey)
            notebookDirectory?.stopAccessingSecurityScopedResource()
            notebookDirectory=url
            dispatch("sigma-location",url.lastPathComponent)
            status("新しいノートの保存先　"+url.lastPathComponent)
        } catch {
            if opened { url.stopAccessingSecurityScopedResource() }
            status("保存先を設定できませんでした")
        }
    }

    /// Dropped files land in `place` and stay in the library; `landed` hears what was made, or nothing when it could not start.
    func importNotebook(_ url: URL, scope: URL?, into place: URL? = nil, landed: (([URL]) -> Void)? = nil) {
        guard !importer.isRunning else { scope?.stopAccessingSecurityScopedResource(); landed?([]); return }
        let isPhoto = UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) == true
        let ticket = UUID()
        arriving = ticket
        // What was chosen is opened at the end, and the logo stays until the note is there.
        if landed == nil { dispatch("sigma-loading", true) }
        dispatch("sigma-import-progress", ["name":url.deletingPathExtension().lastPathComponent, "done":0, "total":0] as [String:Any])
        Task {
            defer { scope?.stopAccessingSecurityScopedResource() }
            let read = await Task.detached { isPhoto ? try PhotoPage.pdf(Self.contents(of: url)) : try Self.contents(of: url) }.result
            // The person did not wait for it.
            guard arriving == ticket else { landed?([]); return }
            arriving = nil
            do {
                let data = try read.get()
                let name = NotebookLibrary.clean(url.deletingPathExtension().lastPathComponent)
                try importer.begin(url.lastPathComponent, into: place, landed: landed)
                dispatch("sigma-import", ["name":(name.isEmpty ? "ノート" : name)+"."+(isPhoto ? "pdf" : url.pathExtension), "base64":data.base64EncodedString()])
            } catch {
                landed?([])
                endImport()
                notice("取り込めませんでした", Self.refusal(error))
            }
        }
    }
    /// The person cancels an import whose file is still on its way. Once the page has the file, the page ends it by itself.
    func stopImport() {
        guard arriving != nil else { return }
        arriving = nil
        endImport()
    }
    private func endImport() {
        dispatch("sigma-import-progress", ["name":""])
        dispatch("sigma-loading", false)
        // Nothing was on the screen yet when the app was started with the file.
        if document == nil, sharedFront == nil { library.handle([:], in: self) }
    }
}

/// The system's picker, for a file to take in and for the place of what goes out. It answers once.
@MainActor
final class FilePicker: NSObject, UIDocumentPickerDelegate {
    private var shown: UIDocumentPickerViewController?
    private var answer: CheckedContinuation<[URL]?, Never>?

    func choose(_ types: [UTType], over controller: UIViewController) async -> URL? {
        await show(UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: false), over: controller)?.first
    }
    /// Moves the files to where the person wants them. `false`: the person called it off.
    func place(_ files: [URL], over controller: UIViewController) async -> Bool {
        await show(UIDocumentPickerViewController(forExporting: files, asCopy: false), over: controller) != nil
    }
    private func show(_ picker: UIDocumentPickerViewController, over controller: UIViewController) async -> [URL]? {
        if let shown { end(shown, nil) }
        return await withCheckedContinuation { answer in
            self.answer = answer
            shown = picker
            picker.delegate = self
            controller.present(picker, animated: true)
            watch(picker)
        }
    }
    /// A picker which is swiped down, or whose service quits, tells its delegate nothing (developer.apple.com/forums/thread/705166 and
    /// 773879). One which was on the screen and is not there any more was called off. It can take seconds to come up.
    private func watch(_ picker: UIDocumentPickerViewController) {
        Task {
            var seen = false, missing = 0
            while shown === picker {
                try? await Task.sleep(for: .seconds(1))
                if picker.viewIfLoaded?.window != nil { (seen, missing) = (true, 0) } else { missing += 1 }
                if missing >= (seen ? 2 : 15) { end(picker, nil) }
            }
        }
    }
    private func end(_ picker: UIDocumentPickerViewController, _ urls: [URL]?) {
        guard shown === picker else { return }
        shown = nil
        answer?.resume(returning: urls)
        answer = nil
    }
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { end(controller, urls) }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { end(controller, nil) }
}
