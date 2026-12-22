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
    /// Strokes the page has taken into the note, which `InkJournal` keeps until a saved file has them.
    var taken = Set<String>()
    /// What the last save wrote.
    private(set) var written = Data()
    override func contents(forType typeName: String) throws -> Any {
        written = bytes
        return bytes
    }
    override func load(fromContents contents: Any, ofType typeName: String?) throws {
        guard let data = contents as? Data, !data.isEmpty, String(data: data, encoding: .utf8) != nil else {
            throw CocoaError(.fileReadCorruptFile)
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
    override func revert(toContentsOf url: URL, completionHandler: ((Bool) -> Void)? = nil) {
        super.revert(toContentsOf: url) { success in
            if success { self.externalChange?() }
            completionHandler?(success)
        }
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
    private var last: String { "last-sigma-document" }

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
            try? FileManager.default.createDirectory(at:local,withIntermediateDirectories:true)
            library.handle(["operation":"local"],in:self)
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
        if let bookmark = UserDefaults.standard.data(forKey: last) {
            var stale = false
            if let url = try? URL(resolvingBookmarkData: bookmark, options: .withoutUI,
                                  relativeTo: nil, bookmarkDataIsStale: &stale) {
                requestOpen(url)
                return
            }
        }
        library.handle([:],in:self)
    }

    private func unique(_ title: String) -> URL { library.free(title, folder: false, in: notesFolder) }

    func display(_ doc: NotebookDocument) {
        clearQuestion()
        session = UUID().uuidString
        // The file and the note have one name. A file from elsewhere keeps the title it came with.
        let name = library.key(doc.fileURL, in: self) == nil ? "" : doc.fileURL.shownName
        dispatch("sigma-open", ["session":session, "json":String(data: doc.bytes, encoding: .utf8) ?? "", "name":name,
                                "ink":InkJournal.strokes(for: inkKey(doc.fileURL))])
    }

    /// After a move the note is remembered at its new place.
    func moved(from old: URL, to new: URL) {
        guard let document else { return }
        let path = document.fileURL.standardizedFileURL.path, place = new.standardizedFileURL.path
        if path == old.path { remember(new) }
        else if path.hasPrefix(old.path+"/") { remember(new.appendingPathComponent(String(path.dropFirst(old.path.count+1)))) }
        else if path == place || path.hasPrefix(place+"/") { remember(document.fileURL) }
    }
    /// Its file is about to go away.
    func closeDocument(under item: URL) async {
        guard let document, let path = Optional(document.fileURL.standardizedFileURL.path), path == item.path || path.hasPrefix(item.path+"/") else { return }
        if !document.documentState.contains(.closed) { _ = await document.close() }
        self.document = nil
        scoped?.stopAccessingSecurityScopedResource()
        scoped = nil
        UserDefaults.standard.removeObject(forKey: last)
        dispatch("sigma-closed", true)
    }

    func requestOpen(_ url: URL) {
        guard ready else { requestedURL = url; return }
        requestedURL = nil
        guard !switching, url.isFileURL else { return }
        if url == document?.fileURL { dispatch("sigma-return",true); return }
        let scope = url.startAccessingSecurityScopedResource() ? url : nil
        let ext = url.pathExtension.lowercased()
        if ["zip","goodnotes","pdf"].contains(ext) || UTType(filenameExtension: ext)?.conforms(to: .image) == true {
            importNotebook(url, scope: scope)
            return
        }
        guard ["sigma","sigmadoc","json"].contains(ext) else {
            scope?.stopAccessingSecurityScopedResource()
            status("未対応のファイル形式です")
            return
        }
        switching = true
        let doc = NotebookDocument(fileURL: url)
        doc.open { success in
            self.switching = false
            guard success else {
                scope?.stopAccessingSecurityScopedResource()
                if self.document == nil { DispatchQueue.main.async { self.library.handle([:],in:self) } }
                self.status("開けませんでした。ファイルを選び直してください")
                return
            }
            self.replace(with: doc, scope: scope)
        }
    }

    private func replace(with doc: NotebookDocument, scope: URL?) {
        guard !switching else { return }
        switching = true
        web.isUserInteractionEnabled = false
        let activate: (Bool) -> Void = { success in
            self.switching = false
            self.web.isUserInteractionEnabled = true
            guard success else {
                doc.close { _ in scope?.stopAccessingSecurityScopedResource() }
                self.status("編集中のノートを保存できません。別名で保存してください")
                return
            }
            self.scoped?.stopAccessingSecurityScopedResource()
            self.scoped = scope
            self.document = doc
            self.covered = nil
            self.library.follow(doc.fileURL, in: self)
            self.watch(doc)
            self.remember(doc.fileURL)
            self.display(doc)
        }
        guard let document, !document.documentState.contains(.closed) else { activate(true); return }
        Task {
            await takeCover(leaving: true)
            document.close(completionHandler: activate)
        }
    }

    private func watch(_ doc: NotebookDocument) {
        doc.externalChange = { [weak self, weak doc] in
            guard let self, let doc, self.document === doc, !doc.documentState.contains(.inConflict) else { return }
            // Both sides changed it at once. What another device wrote is in the file already.
            if doc.waiting != nil {
                doc.waiting = nil
                self.status("同期に競合があります。別名で保存してください")
            }
            self.display(doc)
        }
    }
    private func remember(_ url: URL) {
        if let bookmark = try? url.bookmarkData(options: .minimalBookmark, includingResourceValuesForKeys: nil, relativeTo: nil) {
            UserDefaults.standard.set(bookmark, forKey: last)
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
        InkJournal.move(inkKey(original.fileURL), to: inkKey(next.fileURL))
        let scope = self.scoped
        self.scoped = nil
        // Text edited before the first stroke still belongs to the material.
        original.close { _ in scope?.stopAccessingSecurityScopedResource() }
        self.covered = nil
        self.library.follow(next.fileURL, in: self)
        self.watch(next)
        self.remember(next.fileURL)
        self.dispatch("sigma-separated", ["from": original.fileURL.shownName, "to": next.fileURL.shownName])
        flush()
    }

    /// The key under which `InkJournal` keeps the strokes of a note. A note from outside the library has its path.
    func inkKey(_ url: URL) -> String { library.key(url, in: self) ?? "file:" + url.standardizedFileURL.path }
    /// A stroke from the page: written, taken into the note, or gone again before a file had it.
    func ink(_ body: [String:Any]) {
        guard body["session"] as? String == session, let document else { return }
        let key = inkKey(document.fileURL), ids = Set(body["ids"] as? [String] ?? [])
        switch body["operation"] as? String {
        case "add":
            if let id = body["id"] as? String, let json = body["json"] as? String { InkJournal.add(id, json: json, for: key) }
        case "taken": document.taken.formUnion(ids)
        case "drop":
            document.taken.subtract(ids)
            InkJournal.remove(ids, for: key)
        default: break
        }
    }
    /// The saved file has some of the strokes taken in. Those are let go; the others wait for the next save.
    private func settleInk(_ document: NotebookDocument) {
        InkJournal.settle(document.taken, written: document.written, for: inkKey(document.fileURL)) { [weak self] found in
            document.taken.subtract(found)
            if self?.document === document { self?.dispatch("sigma-ink-kept", Array(found)) }
        }
    }

    func save(_ json: String, separate: Bool = false) {
        guard let document else { return }
        if separate, !document.separated { self.separate(json); return }
        guard !document.documentState.contains(.inConflict) else {
            status("同期に競合があります。別名で保存してください")
            return
        }
        let data = Data(json.utf8)
        guard (document.waiting ?? document.bytes) != data else { return }
        dispatch("sigma-saved","")
        document.waiting = data
        if !document.documentState.contains(.editingDisabled) { write(document) }
    }
    private func write(_ document: NotebookDocument) {
        document.settle()
        NSObject.cancelPreviousPerformRequests(withTarget: self, selector: #selector(flush), object: nil)
        // The last stroke can arrive when the app is already on its way out.
        if UIApplication.shared.applicationState == .active { perform(#selector(flush), with: nil, afterDelay: 0.3) }
        else { flush() }
    }

    private func didSave(_ document: NotebookDocument) {
        guard !document.hasUnsavedChanges else { return }
        let cloud = FileManager.default.isUbiquitousItem(at: document.fileURL)
        dispatch("sigma-saved", cloud ? "iCloud Drive に保存" : "保存済み")
    }

    @objc func flush() {
        guard let document, document.hasUnsavedChanges, !switching,
              !document.documentState.contains(.inConflict) else { return }
        document.autosave { success in
            guard self.document === document else { return }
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
        var task = UIBackgroundTaskIdentifier.invalid
        let end = {
            guard task != .invalid else { return }
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
        task = UIApplication.shared.beginBackgroundTask(withName: "Save note", expirationHandler: end)
        flush()
        DispatchQueue.main.asyncAfter(deadline: .now()+2, execute: end)
    }
    @objc func documentStateChanged(_ notification: Notification) {
        guard let doc = notification.object as? NotebookDocument, document === doc else { return }
        if doc.documentState.contains(.inConflict) { status("同期に競合があります。別名で保存してください") }
        else if doc.documentState.contains(.savingError) { status("保存に失敗しました") }
        else if doc.waiting != nil, !doc.documentState.contains(.editingDisabled) { write(doc) }
    }

    func chooseDirectory() {
        choosingDirectory=true
        let picker=UIDocumentPickerViewController(forOpeningContentTypes:[.folder], asCopy:false)
        picker.delegate=self
        present(picker, animated:true)
    }
    /// A PDF from the dialog for a new note, or any file the app can read.
    func pick(pdf room: String? = nil) {
        choosingDirectory=false
        self.room = room
        let types: [UTType] = room != nil ? [.pdf] : [.json,.zip,.pdf,.image] + ["sigma","goodnotes"].compactMap { UTType(filenameExtension: $0) }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: false)
        picker.delegate = self
        present(picker, animated: true)
    }
    /// Where a copy lies before it is handed over. It goes under the name of the note.
    func copyURL(_ ext: String) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder.appendingPathComponent(document?.fileURL.shownName ?? "ノート").appendingPathExtension(ext)
    }
    func export(_ json: String, share:Bool) {
        do {
            let url = try copyURL("sigma")
            try Data(json.utf8).write(to: url, options: .atomic)
            if share {
                let sheet=UIActivityViewController(activityItems:[url],applicationActivities:nil)
                sheet.popoverPresentationController?.sourceView=web
                sheet.popoverPresentationController?.sourceRect=CGRect(x:web.bounds.width-45,y:12,width:36,height:36)
                present(sheet,animated:true)
                return
            }
            choosingDirectory=false
            let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: false)
            picker.delegate = self
            present(picker, animated: true)
        } catch { status("書き出せませんでした") }
    }
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let url=urls.first else { return }
        if !choosingDirectory { requestOpen(url); room = nil; return }
        choosingDirectory=false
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
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { room = nil }

    func importNotebook(_ url: URL, scope: URL?) {
        guard !importer.isRunning else { scope?.stopAccessingSecurityScopedResource(); return }
        let layout = room ?? "none"
        let isPhoto = UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) == true
        dispatch("sigma-import-progress", ["name":url.deletingPathExtension().lastPathComponent, "done":0, "total":0] as [String:Any])
        Task {
            defer { scope?.stopAccessingSecurityScopedResource() }
            do {
                // A file which is still in the cloud arrives first.
                let data = try await Task.detached { () -> Data in
                    var refused: NSError?, result: Result<Data, Error> = .failure(CocoaError(.fileReadUnknown))
                    NSFileCoordinator().coordinate(readingItemAt: url, options: .withoutChanges, error: &refused) { url in
                        result = Result {
                            guard let size = try url.resourceValues(forKeys:[.fileSizeKey]).fileSize, size<=256*1024*1024 else { throw CocoaError(.fileReadTooLarge) }
                            return try Data(contentsOf: url, options: .mappedIfSafe)
                        }
                    }
                    if let refused { throw refused }
                    return isPhoto ? try PhotoPage.pdf(result.get()) : try result.get()
                }.value
                let name = NotebookLibrary.clean(url.deletingPathExtension().lastPathComponent)
                try importer.begin(url.lastPathComponent)
                dispatch("sigma-import", ["name":(name.isEmpty ? "ノート" : name)+"."+(isPhoto ? "pdf" : url.pathExtension), "base64":data.base64EncodedString(), "room":layout])
            } catch {
                dispatch("sigma-import-progress", ["name":""])
                notice("読み込めませんでした", (error as? CocoaError)?.code == .fileReadTooLarge ? "256MBまでのファイルを読み込めます。" : "ファイルを確かめて、もう一度お試しください。")
            }
        }
    }
}
