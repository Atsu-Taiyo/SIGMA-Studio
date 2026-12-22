import UIKit
import UniformTypeIdentifiers

// UIDocument coordinates writes with Files providers, including iCloud Drive.
final class NotebookDocument: UIDocument {
    var bytes = Data()
    var externalChange: (() -> Void)?
    override func contents(forType typeName: String) throws -> Any { bytes }
    override func load(fromContents contents: Any, ofType typeName: String?) throws {
        guard let data = contents as? Data, !data.isEmpty, String(data: data, encoding: .utf8) != nil else {
            throw CocoaError(.fileReadCorruptFile)
        }
        bytes = data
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
        if ProcessInfo.processInfo.environment["SIGMA_UI_BATCH"] == "yes" {
            let url=local.appendingPathComponent("QA Import.zip")
            startNew()
            DispatchQueue.main.asyncAfter(deadline:.now()+1) { self.requestOpen(url) }
            return
        }
        if let sample = ProcessInfo.processInfo.environment["SIGMA_UI_IMPORT"], let data = Data(base64Encoded:sample) {
            let url=local.appendingPathComponent("UI "+String(UUID().uuidString.prefix(8))+".goodnotes")
            try? data.write(to:url,options:.withoutOverwriting)
            startNew()
            DispatchQueue.main.asyncAfter(deadline: .now()+1) { self.requestOpen(url) }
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

    private func unique(_ title: String) -> URL {
        let clean = title.components(separatedBy: CharacterSet(charactersIn: "/:\\\n")).joined(separator: "-")
        let name = String(clean.prefix(60))
        var candidate = notesFolder.appendingPathComponent(name + ".sigma")
        var i = 1
        while FileManager.default.fileExists(atPath: candidate.path) {
            i += 1
            candidate = notesFolder.appendingPathComponent("\(name) \(i).sigma")
        }
        return candidate
    }

    func startNew() {
        replace(with: NotebookDocument(fileURL: unique("無題のノート")), scope: nil, creating: true)
    }

    func display(_ doc: NotebookDocument) {
        clearQuestion()
        session = UUID().uuidString
        dispatch("sigma-open", ["session":session,"json":String(data: doc.bytes, encoding: .utf8) ?? ""])
    }

    func requestOpen(_ url: URL) {
        guard ready else { requestedURL = url; return }
        requestedURL = nil
        guard !switching, url.isFileURL else { return }
        if url == document?.fileURL { dispatch("sigma-return",true); return }
        let scope = url.startAccessingSecurityScopedResource() ? url : nil
        let ext = url.pathExtension.lowercased()
        if ["zip","goodnotes","pdf"].contains(ext) {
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
            self.replace(with: doc, scope: scope, creating: false)
        }
    }

    private func replace(with doc: NotebookDocument, scope: URL?, creating: Bool) {
        guard !switching else { return }
        switching = true
        web.isUserInteractionEnabled = false
        pencil.isHidden = true
        let activate: (Bool) -> Void = { success in
            self.switching = false
            self.web.isUserInteractionEnabled = true
            guard success else {
                if !creating { doc.close { _ in scope?.stopAccessingSecurityScopedResource() } }
                self.status("編集中のノートを保存できません。別名で保存してください")
                return
            }
            self.scoped?.stopAccessingSecurityScopedResource()
            self.scoped = scope
            self.document = doc
            doc.externalChange = { [weak self, weak doc] in
                guard let self, let doc, self.document === doc, !doc.documentState.contains(.inConflict) else { return }
                self.display(doc)
            }
            if !creating { self.remember(doc) }
            self.display(doc)
        }
        if let document, !document.documentState.contains(.closed) {
            document.close(completionHandler: activate)
        } else { activate(true) }
    }

    private func remember(_ doc: NotebookDocument) {
        if let bookmark = try? doc.fileURL.bookmarkData(options: .minimalBookmark, includingResourceValuesForKeys: nil, relativeTo: nil) {
            UserDefaults.standard.set(bookmark, forKey: last)
        }
    }

    func save(_ json: String) {
        guard let document else { return }
        guard !document.documentState.contains(.inConflict), !document.documentState.contains(.editingDisabled) else {
            status("同期に競合があります。別名で保存してください")
            return
        }
        let data = Data(json.utf8)
        guard document.bytes != data else { return }
        dispatch("sigma-saved","")
        let first = document.bytes.isEmpty
        document.bytes = data
        if first {
            document.save(to: document.fileURL, for: .forCreating) { ok in
                if ok { self.remember(document) }
                guard self.document === document else { return }
                if ok { self.didSave(document) }
                else { self.status("保存できません。別名で保存してください") }
            }
        } else {
            document.updateChangeCount(.done)
            NSObject.cancelPreviousPerformRequests(withTarget: self, selector: #selector(flush), object: nil)
            // The last stroke can arrive when the app is already on its way out.
            if UIApplication.shared.applicationState == .active { perform(#selector(flush), with: nil, afterDelay: 0.3) }
            else { flush() }
        }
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
            if success { self.didSave(document) }
            else { self.status("保存に失敗しました") }
        }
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
        if doc.documentState.contains(.inConflict) || doc.documentState.contains(.savingError) {
            status("同期に競合があります。別名で保存してください")
        }
    }

    func chooseDirectory() {
        choosingDirectory=true
        let picker=UIDocumentPickerViewController(forOpeningContentTypes:[.folder], asCopy:false)
        picker.delegate=self
        present(picker, animated:true)
    }
    func pick() {
        choosingDirectory=false
        let types: [UTType] = [.json,.zip,.pdf] + ["sigma","goodnotes"].compactMap { UTType(filenameExtension: $0) }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: false)
        picker.delegate = self
        present(picker, animated: true)
    }
    func export(_ json: String, share:Bool) {
        do {
            let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
            let meta = (try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])?["metadata"] as? [String:Any]
            let name = unique(meta?["title"] as? String ?? "ノート").lastPathComponent
            let url = temp.appendingPathComponent(name)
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
        if !choosingDirectory { requestOpen(url); return }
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
    func importNotebook(_ url: URL, scope: URL?) {
        defer { scope?.stopAccessingSecurityScopedResource() }
        do {
            let attributes = try url.resourceValues(forKeys:[.fileSizeKey])
            guard let size = attributes.fileSize, size<=256*1024*1024 else { throw CocoaError(.fileReadTooLarge) }
            let data = try Data(contentsOf: url, options: .mappedIfSafe)
            try importer.begin(url.lastPathComponent)
            web.isUserInteractionEnabled = false
            pencil.isHidden = true
            status("読み込み中…")
            dispatch("sigma-import", ["name":url.lastPathComponent,"base64":data.base64EncodedString()])
        } catch { status("読み込めませんでした") }
    }
}
