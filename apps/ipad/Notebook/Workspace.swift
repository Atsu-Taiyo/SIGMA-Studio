import UIKit

/// Enumerate Files metadata one folder at a time. The web view receives opaque
/// handles from this listing, never a path it can edit to open another file.
@MainActor
final class NotebookLibrary {
    private var current: URL?
    private var root: URL?
    private var handles = [String: URL]()
    private var generation = UUID()
    private var localOnly = false
    private var bookmarks: Set<String> {
        get { Set(UserDefaults.standard.stringArray(forKey: "notebook-bookmarks") ?? []) }
        set { UserDefaults.standard.set(Array(newValue), forKey: "notebook-bookmarks") }
    }

    /// Where a new or imported note goes: the folder which is open in the library, or the one of the open note.
    func destination(in owner: NotebookController) -> URL { current ?? base(owner) }
    private func base(_ owner: NotebookController) -> URL { (localOnly ? owner.local : owner.notesFolder).standardizedFileURL }

    /// The library opens where the note is.
    func follow(_ url: URL, in owner: NotebookController) {
        let parent = url.deletingLastPathComponent().standardizedFileURL
        for (folder, isLocal) in [(owner.notesFolder.standardizedFileURL, owner.notebookDirectory == nil), (owner.local.standardizedFileURL, true)]
        where contains(parent, in: folder) {
            localOnly = isLocal
            root = folder
            current = parent.path == folder.path ? nil : parent
            return
        }
    }
    /// A stable name for a file of the library. Nothing is kept about files from elsewhere.
    func key(_ url: URL, in owner: NotebookController) -> String? {
        let url = url.standardizedFileURL
        guard contains(url, in: owner.local) || contains(url, in: owner.notesFolder) else { return nil }
        return bookmarkKey(url, local: owner.local)
    }

    nonisolated static func clean(_ name: String) -> String {
        let parts = name.components(separatedBy: CharacterSet(charactersIn: "/:\\").union(.controlCharacters).union(.newlines))
        let line = parts.joined(separator: "-").trimmingCharacters(in: .whitespaces)
        return String(line.drop { $0 == "." }.prefix(60)).trimmingCharacters(in: .whitespaces)
    }
    /// The first name which is still free, so that nothing is ever written over.
    func free(_ name: String, folder: Bool, in directory: URL, besides own: URL? = nil) -> URL {
        let clean = Self.clean(name), base = clean.isEmpty ? "無題のノート" : clean
        func url(_ name: String) -> URL { directory.appendingPathComponent(folder ? name : name + ".sigma", isDirectory: folder) }
        var next = url(base), number = 1
        while FileManager.default.fileExists(atPath: next.path), next.standardizedFileURL.path != own?.standardizedFileURL.path {
            number += 1
            next = url("\(base) \(number)")
        }
        return next
    }

    func handle(_ message: [String:Any], in owner: NotebookController) {
        let operation = message["operation"] as? String ?? "show"
        let target = handles[message["id"] as? String ?? ""]
        if operation == "local" || operation == "default" {
            localOnly = operation == "local"
            current = nil
        }
        let base = base(owner)
        if base != root { current = nil; root = base }
        let directory = current ?? base
        switch operation {
        case "enter", "bookmark":
            guard let target, contains(target, in: base),
                  let values = try? target.resourceValues(forKeys:[.isDirectoryKey, .isSymbolicLinkKey]),
                  values.isSymbolicLink != true else {
                owner.status("見つかりません。もう一度読み込んでください")
                return
            }
            if operation == "bookmark" {
                let key = bookmarkKey(target, local:owner.local)
                if bookmarks.contains(key) { bookmarks.remove(key) } else { bookmarks.insert(key) }
            } else if values.isDirectory == true {
                current = target
            } else {
                if target == owner.document?.fileURL.standardizedFileURL {
                    owner.dispatch("sigma-return", true)
                } else { owner.requestOpen(target) }
                return
            }
        case "create":
            guard let name = message["name"] as? String, contains(directory, in:base) else { return }
            let folder = message["folder"] as? Bool == true
            let url = free(name, folder: folder, in: directory)
            do {
                if folder {
                    try FileManager.default.createDirectory(at:url,withIntermediateDirectories:false)
                } else {
                    guard let json = message["json"] as? String else { return }
                    try Data(json.utf8).write(to:url, options:.withoutOverwriting)
                    owner.requestOpen(url)
                    return
                }
            } catch {
                owner.status("この場所には作成できませんでした")
                return
            }
        case "move" where message["ids"] != nil:
            let items = (message["ids"] as? [String] ?? []).compactMap { handles[$0] }
            guard let place = handles[message["to"] as? String ?? ""] else { return }
            Task { await relocate(items, into: place, in: owner) }
            return
        case "undo":
            guard let token = message["token"] as? String, let undo = undos.removeValue(forKey: token) else { return }
            Task { await undo(); handle([:], in: owner) }
            return
        case "rename", "duplicate", "remove", "move":
            // The name of the open note is changed from its own page, without a listing.
            let here = message["id"] == nil && operation == "rename"
            guard let item = here ? owner.document?.fileURL.standardizedFileURL : target, here ? key(item, in: owner) != nil : contains(item, in: base) else {
                if !here { owner.status("見つかりません。もう一度読み込んでください") }
                return
            }
            let place = handles[message["to"] as? String ?? ""]
            Task { [weak self, weak owner] in
                guard let self, let owner else { return }
                do {
                    let name = message["name"] as? String ?? ""
                    switch operation {
                    case "rename":
                        let isFolder = (try? item.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
                        guard !Self.clean(name).isEmpty else { return }
                        let next = free(name, folder: isFolder, in: item.deletingLastPathComponent(), besides: item)
                        if next.standardizedFileURL.path != item.path { try await move(item, to: next, in: owner) }
                    case "duplicate":
                        let next = free(item.deletingPathExtension().lastPathComponent + " のコピー", folder: false, in: item.deletingLastPathComponent())
                        // What was written last may not be in the file yet.
                        let written = item == owner.document?.fileURL.standardizedFileURL ? owner.document?.bytes : nil
                        try await Task.detached { try Self.copy(written ?? Data(contentsOf: item)).write(to: next, options: .withoutOverwriting) }.value
                        if let old = key(item, in: owner), let new = key(next, in: owner) { Covers.move(old, to: new, copy: true) }
                    case "move":
                        guard let place else { return }
                        await relocate([item], into: place, in: owner)
                        return
                    default: try await remove(item, in: owner)
                    }
                } catch {
                    owner.status(operation == "remove" ? "削除できませんでした" : "変更できませんでした")
                    return
                }
                if !here { handle([:], in: owner) }
            }
            return
        default: break
        }
        owner.flush()
        let folder = current ?? base
        guard contains(folder, in:base) else { current = nil; owner.status("保存先を選び直してください"); return }
        let taskID = UUID()
        generation = taskID
        Task { [weak owner] in
            let rows: [Entry]
            do {
                rows = try await Task.detached(priority:.userInitiated) { try Self.list(folder) }.value
            } catch {
                guard taskID == generation else { return }
                current = nil
                if let owner, base != owner.local.standardizedFileURL {
                    handle(["operation":"local"],in:owner)
                }
                owner?.status("フォルダを読み込めません。保存先を確認してください")
                return
            }
            guard let owner, taskID == generation else { return }
            handles.removeAll(keepingCapacity:true)
            var path: [[String:String]] = []
            var parent = folder
            while parent.path != base.path && parent.pathComponents.count > base.pathComponents.count {
                path.insert(["id": token(parent), "name":parent.shownName(folder: true)],at:0)
                parent.deleteLastPathComponent()
            }
            let stars = bookmarks
            let items: [[String:Any]] = rows.map { entry in
                let opened = entry.url.path == owner.document?.fileURL.standardizedFileURL.path
                let key = bookmarkKey(entry.url,local:owner.local)
                return ["id":token(entry.url), "name":entry.name, "folder":entry.folder, "modified":entry.modified,
                        "cover":entry.folder ? "" : Covers.address(for: key) ?? "",
                        "starred":stars.contains(key), "active":opened, "cloudOnly":entry.cloudOnly]
            }
            let chosen = owner.notebookDirectory
            let isCloud = chosen.map { FileManager.default.isUbiquitousItem(at:$0) } ?? false
            owner.dispatch("sigma-workspace", [
                "root":token(base), "local":base == owner.local.standardizedFileURL,
                "chosen":chosen?.lastPathComponent ?? "", "cloud":isCloud,
                "path":path, "items":items,
            ] as [String:Any])
        }
    }

    /// The file behind a handle of the listing which is shown.
    func url(for id: String) -> URL? { handles[id] }
    /// The folder the listing shows.
    var shown: URL? { current ?? root }
    /// Whether a file lies in the place of the library which is shown, at any depth.
    func holds(_ url: URL) -> Bool { root.map { contains(url, in: $0) } ?? false }
    func isInside(_ url: URL, _ folder: URL) -> Bool { contains(url, in: folder) }

    private var undos = [String: () async -> Void]()
    /// What was just done can be taken back from the message which says so. Only the last one is kept.
    func undoable(_ message: String, in owner: NotebookController, _ undo: @escaping () async -> Void) {
        let token = UUID().uuidString
        undos = [token: undo]
        owner.dispatch("sigma-undoable", ["message": message, "token": token])
    }

    /// Notes and folders go into another folder by the same way as a new name, so that an open note, a note in iCloud
    /// and the strokes waiting for it follow. A name which is taken there gets a number. Nothing goes into itself.
    @discardableResult
    func relocate(_ items: [URL], into place: URL, in owner: NotebookController, takesBack: Bool = true) async -> [(from: URL, to: URL)] {
        guard let root, contains(place, in: root) else { return [] }
        var done: [(from: URL, to: URL)] = [], failed = false
        for item in items where contains(item, in: root) && !contains(place, in: item)
            && item.deletingLastPathComponent().standardizedFileURL.path != place.standardizedFileURL.path {
            let isFolder = (try? item.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
            let next = free(isFolder ? item.lastPathComponent : item.shownName, folder: isFolder, in: place)
            do {
                try await move(item, to: next, in: owner)
                done.append((item, next))
            } catch { failed = true }
        }
        if failed { owner.status("動かせないものがありました") }
        if takesBack, !done.isEmpty {
            let name = done.count == 1 ? "「\(done[0].to.shownName(folder: done[0].to.hasDirectoryPath))」を" : "\(done.count)件を"
            let where_ = place.standardizedFileURL.path == root.standardizedFileURL.path
                ? (localOnly ? "このiPad内" : owner.notebookDirectory?.lastPathComponent ?? "") : place.shownName(folder: true)
            undoable(name + "「\(where_)」に移動しました", in: owner) { [weak self, weak owner] in
                guard let self, let owner else { return }
                for (from, to) in done.reversed() {
                    await relocateBack(to, as: from, in: owner)
                }
            }
        }
        handle([:], in: owner)
        return done
    }
    private func relocateBack(_ item: URL, as old: URL, in owner: NotebookController) async {
        let isFolder = (try? item.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
        let back = free(isFolder ? old.lastPathComponent : old.shownName, folder: isFolder, in: old.deletingLastPathComponent())
        try? await move(item, to: back, in: owner)
    }
    /// Files which were brought in, taken out again into the trash.
    func discard(_ items: [URL], in owner: NotebookController) async {
        for item in items { try? await remove(item, in: owner) }
    }

    /// A reference names another note by its docId, which stays when the note is renamed or moved.
    /// The notes of this iPad and of the chosen folder are looked through; nothing else is read.
    func openNote(docId: String, in owner: NotebookController) {
        guard !docId.isEmpty, docId.count <= 200, !docId.contains("\"") else { return }
        if owner.document.map({ Self.docId(of: $0.bytes) == docId }) == true { owner.dispatch("sigma-return", true); return }
        let folders = Array(Set([owner.local.standardizedFileURL, owner.notesFolder.standardizedFileURL]))
        Task { [weak owner] in
            let found = await Task.detached(priority: .userInitiated) { Self.find(docId, in: folders) }.value
            guard let owner else { return }
            if let found { owner.requestOpen(found) } else { owner.status("ノートが見つかりません") }
        }
    }
    private nonisolated static func find(_ wanted: String, in folders: [URL]) -> URL? {
        for folder in folders {
            guard let files = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: [.isSymbolicLinkKey],
                                                            options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { continue }
            for case let url as URL in files where url.pathExtension.lowercased() == "sigma" {
                guard (try? url.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) != true,
                      let handle = try? FileHandle(forReadingFrom: url) else { continue }
                // The docId is written near the start of the file.
                let head = try? handle.read(upToCount: 4096)
                try? handle.close()
                if docId(of: head) == wanted { return url.standardizedFileURL }
            }
        }
        return nil
    }
    private nonisolated static func docId(of data: Data?) -> String? {
        guard let data else { return nil }
        let text = String(decoding: data.prefix(4096), as: UTF8.self)
        guard let range = text.range(of: "\"docId\"\\s*:\\s*\"[^\"]*\"", options: .regularExpression) else { return nil }
        return text[range].split(separator: "\"").last.map(String.init)
    }

    /// A copy is a note of its own, with its own place and its own identifier.
    private nonisolated static func copy(_ note: Data) throws -> Data {
        guard var json = String(data: note, encoding: .utf8) else { throw CocoaError(.fileReadCorruptFile) }
        if let id = json.range(of: "\"docId\"\\s*:\\s*\"[^\"]*\"", options: .regularExpression) {
            let old = json[id].split(separator: "\"").last.map(String.init) ?? "", new = "doc_\(UUID().uuidString.lowercased())"
            json.replaceSubrange(id, with: "\"docId\":\"\(new)\"")
            // The first sheet takes its name from the note, and what is written on it names the sheet.
            json = json.replacingOccurrences(of: "\"page_section_\(old)\"", with: "\"page_section_\(new)\"")
        }
        return Data(json.utf8)
    }
    /// The open note follows its file by itself, because the move is announced to it.
    private func move(_ item: URL, to next: URL, in owner: NotebookController) async throws {
        try await Task.detached {
            let coordinator = NSFileCoordinator()
            var refused: NSError?, failed: Error?
            coordinator.coordinate(writingItemAt: item, options: .forMoving, writingItemAt: next, options: [], error: &refused) { from, to in
                do {
                    try FileManager.default.moveItem(at: from, to: to)
                    coordinator.item(at: from, didMoveTo: to)
                } catch { failed = error }
            }
            if let error = refused ?? failed { throw error }
        }.value
        let old = bookmarkKey(item, local: owner.local), new = bookmarkKey(next.standardizedFileURL, local: owner.local)
        Covers.move(old, to: new)
        owner.inkMoved(old, to: new)
        bookmarks = Set(bookmarks.map { $0 == old ? new : $0.hasPrefix(old+"/") ? new+$0.dropFirst(old.count) : $0 })
        owner.moved(from: item, to: next)
    }
    private func remove(_ item: URL, in owner: NotebookController) async throws {
        await owner.closeDocument(under: item)
        try await Task.detached {
            var refused: NSError?, failed: Error?
            NSFileCoordinator().coordinate(writingItemAt: item, options: .forDeleting, error: &refused) { url in
                do { try FileManager.default.trashItem(at: url, resultingItemURL: nil) } catch { failed = error }
            }
            if let error = refused ?? failed { throw error }
        }.value
        let key = bookmarkKey(item, local: owner.local)
        Covers.remove(key)
        InkJournal.forget(key)
        bookmarks = bookmarks.filter { $0 != key && !$0.hasPrefix(key+"/") }
    }

    // The sandbox container's UUID can change after an application update.
    private func bookmarkKey(_ url:URL, local:URL) -> String {
        let prefix = local.standardizedFileURL.path + "/"
        return url.path.hasPrefix(prefix) ? "local:" + url.path.dropFirst(prefix.count) : url.path
    }
    private func contains(_ url:URL, in root:URL) -> Bool {
        let folder = root.resolvingSymlinksInPath().standardizedFileURL.path
        let path = url.resolvingSymlinksInPath().standardizedFileURL.path
        return path == folder || path.hasPrefix(folder + "/")
    }
    private func token(_ url:URL) -> String {
        let key = UUID().uuidString
        handles[key] = url
        return key
    }
    private struct Entry: Sendable {
        let url:URL
        let name:String
        let folder:Bool
        let modified:Double
        let cloudOnly:Bool
    }
    private nonisolated static func list(_ folder:URL) throws -> [Entry] {
        let keys: Set<URLResourceKey> = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey, .isPackageKey,
                                          .contentModificationDateKey, .ubiquitousItemDownloadingStatusKey]
        let urls = try FileManager.default.contentsOfDirectory(at:folder,includingPropertiesForKeys:Array(keys),options:[.skipsHiddenFiles])
        return urls.compactMap { url in
            guard let meta = try? url.resourceValues(forKeys:keys), meta.isSymbolicLink != true, meta.isPackage != true else { return nil }
            let directory = meta.isDirectory == true
            guard directory || (meta.isRegularFile == true && ["sigma","sigmadoc"].contains(url.pathExtension.lowercased())) else { return nil }
            let name = url.shownName(folder: directory)
            return Entry(url:url.standardizedFileURL,name:name,folder:directory,
                         modified:(meta.contentModificationDate?.timeIntervalSince1970 ?? 0)*1000,
                         cloudOnly:meta.ubiquitousItemDownloadingStatus == .notDownloaded)
        }
    }
}

extension URL {
    /// The name of a note as it is typed. The file system hands out voiced kana as two characters.
    var shownName: String { shownName(folder: false) }
    func shownName(folder: Bool) -> String {
        (folder ? lastPathComponent : deletingPathExtension().lastPathComponent).precomposedStringWithCanonicalMapping
    }
}
