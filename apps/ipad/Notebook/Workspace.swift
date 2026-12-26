import UIKit

/// Enumerate Files metadata one folder at a time. The web view receives opaque
/// handles from this listing, never a path it can edit to open another file.
@MainActor
final class NotebookLibrary {
    private var current: URL?
    private var root: URL?
    private var handles = [String: URL]()
    private var generation = UUID()
    /// What the page was last told about a folder.
    private var listed: (folder: URL, rows: Set<String>)?
    // Search results can be opened but must never be accepted as handles for a move or a deletion.
    private var lookups = [String: URL]()
    /// Under these names the words of the notes in the listing are kept (`NoteTexts`).
    private var bodies = Set<String>()
    private var localOnly = false
    /// The last note which the app wrote by itself (`keep`).
    private var kept: URL?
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
            current = LibraryIndex.trail(to: parent, from: folder).isEmpty ? nil : parent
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
        case "naming":
            // The name typed so far in the dialog. It takes hold when the dialog closes ("rename"), or at the next start.
            guard let name = message["name"] as? String else { PendingName.forget(); return }
            if let target, contains(target, in: base) { PendingName.keep(name, for: target, id: LastNote.identifier(at: target), in: owner.roots) }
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
                        // The page of the open note offers the name before by itself.
                        try await rename(item, to: name, in: owner, takesBack: !here)
                    case "duplicate":
                        let next = free(item.deletingPathExtension().lastPathComponent + " のコピー", folder: false, in: item.deletingLastPathComponent())
                        // What was written last may not be in the file yet.
                        let written = item == owner.document?.fileURL.standardizedFileURL ? owner.document?.bytes : nil
                        try await Task.detached { try Self.copy(written ?? Data(contentsOf: item)).write(to: next, options: .withoutOverwriting) }.value
                        if let old = key(item, in: owner), let new = key(next, in: owner) { CoverCache.device.move(old, to: new, copy: true) }
                    case "move":
                        guard let place else { return }
                        await relocate([item], into: place, in: owner)
                        return
                    default:
                        let isFolder = (try? item.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
                        let marks = bookmarks, gone = try await remove(item, in: owner)
                        guard let gone else { break }
                        undoable("「\(item.shownName(folder: isFolder))」を削除しました", undo: isFolder ? "削除したフォルダを戻す" : "削除したノートを戻す", in: owner) { [weak self, weak owner] in
                            guard let self, let owner else { return }
                            await bringBack(gone, as: item, marks: marks, in: owner)
                        }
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
            let rows: [LibraryIndex.Entry]
            do {
                rows = try await Task.detached(priority:.userInitiated) { try LibraryIndex.list(folder) }.value
            } catch {
                guard taskID == generation else { return }
                current = nil
                // The folder went away in the Files app. The library goes back to where it was in.
                if operation == "refresh", folder != base, let owner { handle([:], in: owner); return }
                if let owner, base != owner.local.standardizedFileURL {
                    handle(["operation":"local"],in:owner)
                }
                owner?.status("フォルダを読み込めません。保存先を確認してください")
                return
            }
            guard let owner, taskID == generation else { return }
            // Back from another app, and nothing was changed there: the list stays as it is, where it was scrolled to.
            let now = Set(rows.map { "\($0.url.path)\n\($0.modified)\n\($0.cloudOnly)" })
            if operation == "refresh", let listed, listed.folder == folder, listed.rows == now { return }
            listed = (folder, now)
            lookups.removeAll()
            handles.removeAll(keepingCapacity:true)
            let path = LibraryIndex.trail(to: folder, from: base).map { ["id": token($0), "name": $0.shownName(folder: true)] }
            let stars = bookmarks, visits = RecentNotes.read(), open = openPaths(in: owner)
            bodies = []
            let items: [[String:Any]] = rows.map { entry in
                let opened = entry.url.path == owner.document?.fileURL.standardizedFileURL.path
                let key = bookmarkKey(entry.url,local:owner.local), body = entry.folder ? "" : NoteCache.name(for: key)
                if !entry.folder { bodies.insert(body) }
                return ["id":token(entry.url), "name":entry.name, "folder":entry.folder, "modified":entry.modified,
                        "cover":entry.folder ? "" : CoverCache.device.address(for: key, modified: entry.modified) ?? "",
                        "opened":visits[key] ?? 0, "starred":stars.contains(key), "active":opened, "cloudOnly":entry.cloudOnly,
                        "body":body, "open":open.contains(entry.url.path)]
            }
            let chosen = owner.notebookDirectory
            let isCloud = chosen.map { FileManager.default.isUbiquitousItem(at:$0) } ?? false
            owner.dispatch("sigma-workspace", [
                "root":token(base), "local":base == owner.local.standardizedFileURL,
                "chosen":chosen?.lastPathComponent ?? "", "cloud":isCloud,
                "path":path, "items":items,
            ] as [String:Any])
            await readInk(after: .seconds(2), in: owner)
        }
    }

    private var inkReading: Task<Int?, Never>?
    /// What is written by hand in the notes is read for the search, as long as the library is on the screen (`NoteInk`). How many of them
    /// have to be read. A note which is still in the cloud is not fetched for this.
    @discardableResult
    func readInk(after wait: Duration = .zero, in owner: NotebookController) async -> Int {
        inkReading?.cancel()
        var reading = Task<Int?, Never> { [weak owner] in
            try? await Task.sleep(for: wait)
            guard !Task.isCancelled, let owner else { return nil }
            let roots = owner.roots.values.map(\.standardizedFileURL), local = owner.local
            let open = Dictionary(owner.openDocuments.filter { !$0.latest.isEmpty }.map { ($0.fileURL.standardizedFileURL.path, $0.latest) }) { $1 }
            let notes = await Task.detached(priority: .utility) {
                let (entries, whole) = LibraryIndex.all(in: roots), files = entries.filter { !$0.folder }.map { (key: LibraryIndex.key($0.url, local: local), entry: $0) }
                if whole { await NoteInk.device.keep(only: Set(files.map { NoteCache.name(for: $0.key) })) }
                return files.filter { !$0.entry.cloudOnly }.map { NoteInk.Note(key: $0.key, file: $0.entry.url, modified: $0.entry.modified, open: open[$0.entry.url.path]) }
            }.value
            return Task.isCancelled ? nil : await NoteInk.device.read(notes)
        }
        inkReading = reading
        while true {
            if let left = await reading.value { return left }
            // The listing has changed meanwhile, and another one has taken its place: that one says it.
            guard let later = inkReading, later != reading else { return 0 }
            reading = later
        }
    }
    /// The library has left the screen. What is there now has the iPad for itself.
    func left() {
        inkReading?.cancel()
        Task { await NoteInk.device.leave() }
    }

    /// A lookup is valid for just this listing and these two roots. Never accept a path from the page.
    func lookup(rootID: String, search: Bool, in owner: NotebookController) async -> [[String: Any]] {
        guard let root, handles[rootID] == root, let shown else { return [] }
        let ticket = generation, local = owner.local, chosen = owner.notesFolder
        let visits = RecentNotes.read()
        let rows = await Task.detached(priority: .utility) {
            LibraryIndex.lookup(local: local, chosen: chosen, recent: visits, search: search, excluding: shown)
        }.value
        guard ticket == generation, handles[rootID] == root, chosen == owner.notesFolder else { return [] }
        var results = [[String: Any]](), kept = bodies
        var ids = Dictionary(uniqueKeysWithValues: lookups.map { ($0.value, $0.key) })
        let open = openPaths(in: owner)
        for row in rows {
            let item = row.entry
            let id = ids[item.url] ?? UUID().uuidString
            ids[item.url] = id
            lookups[id] = item.url
            let key = bookmarkKey(item.url, local: local), body = item.folder ? "" : NoteCache.name(for: key)
            if !item.folder { kept.insert(body) }
            results.append(["id": id, "name": item.name, "location": row.location, "folder": item.folder,
                            "modified": item.modified, "opened": visits[key] ?? 0, "cloudOnly": item.cloudOnly,
                            "cover": item.folder ? "" : CoverCache.device.address(for: key, modified: item.modified) ?? "",
                            "body": body, "open": open.contains(item.url.path)])
        }
        // A search has seen every note there is. The names do not wait for a note which is being read.
        if search { Task { [kept] in await NoteTexts.device.keep(only: kept) } }
        return results
    }
    private func openPaths(in owner: NotebookController) -> Set<String> {
        Set(owner.openDocuments.map { $0.fileURL.standardizedFileURL.path })
    }
    /// The words of a note of the listing or of the last lookup (`NoteTexts`), and after them those which are written by hand, as far
    /// as they were read (`NoteInk`). One which is open has them as it is on the screen. A note which is still in the cloud has none
    /// here, and is not fetched for this.
    func text(_ id: String, in owner: NotebookController) async -> String? {
        guard let url = previewURL(id), let key = key(url, in: owner), let entry = LibraryIndex.entry(url), !entry.folder else { return nil }
        let open = owner.openDocuments.first { $0.fileURL.standardizedFileURL.path == entry.url.path }
        guard open != nil || !entry.cloudOnly else { return nil }
        let text = if let open { await NoteTexts.device.text(in: open.latest) } else { await NoteTexts.device.text(of: entry.url, key: key, modified: entry.modified) }
        guard let text else { return nil }
        let name = NoteCache.name(for: key)
        return text + (await NoteInk.device.kept([name])[name] ?? "")
    }

    func openLookup(_ id: String, in owner: NotebookController) {
        guard let url = lookups[id], key(url, in: owner) != nil, let entry = LibraryIndex.entry(url) else {
            owner.status("見つかりません。もう一度読み込んでください")
            return
        }
        if entry.folder {
            follow(url, in: owner)
            current = url
            handle([:], in: owner)
        } else { owner.requestOpen(url) }
    }

    /// The file behind a handle of the listing which is shown.
    func url(for id: String) -> URL? { handles[id] }
    func previewURL(_ id: String) -> URL? { handles[id] ?? lookups[id] }
    /// The folder the listing shows.
    var shown: URL? { current ?? root }
    /// Whether a file lies in the place of the library which is shown, at any depth.
    func holds(_ url: URL) -> Bool { root.map { contains(url, in: $0) } ?? false }
    func isInside(_ url: URL, _ folder: URL) -> Bool { contains(url, in: folder) }

    private var undos = [String: () async -> Void]()
    /// What was just done can be taken back from the message which says so. Only the last one is kept.
    /// `label` says what comes back.
    func undoable(_ message: String, undo label: String, in owner: NotebookController, _ undo: @escaping () async -> Void) {
        let token = UUID().uuidString
        undos = [token: undo]
        owner.dispatch("sigma-undoable", ["message": message, "undo": label, "token": token])
    }

    /// A note or a folder gets another name in its place. An empty one changes nothing.
    private func rename(_ item: URL, to name: String, in owner: NotebookController, takesBack: Bool) async throws {
        let isFolder = (try? item.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
        guard !Self.clean(name).isEmpty else { return }
        let next = free(name, folder: isFolder, in: item.deletingLastPathComponent(), besides: item)
        guard next.standardizedFileURL.path != item.path else { return }
        try await move(item, to: next, in: owner)
        guard takesBack else { return }
        undoable("「\(next.shownName(folder: isFolder))」に名前を変更しました", undo: "前の名前に戻す", in: owner) { [weak self, weak owner] in
            guard let self, let owner else { return }
            await relocateBack(next, as: item, in: owner)
        }
    }
    /// The name which was being typed when the app went away is given now.
    func finishNaming(in owner: NotebookController) async {
        guard let left = PendingName.take(in: owner.roots) else { return }
        do { try await rename(left.url, to: left.name, in: owner, takesBack: true) } catch { owner.status("名前を変更できませんでした") }
    }
    /// What was deleted comes back from the trash to its folder, with its bookmark.
    private func bringBack(_ gone: URL, as old: URL, marks: Set<String>, in owner: NotebookController) async {
        let isFolder = (try? gone.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
        let back = free(isFolder ? old.lastPathComponent : old.shownName, folder: isFolder, in: old.deletingLastPathComponent())
        do { try await move(gone, to: back, in: owner) } catch {
            owner.status("戻せませんでした。「ファイル」アプリの「最近削除した項目」から戻せます")
            return
        }
        let was = bookmarkKey(old, local: owner.local), now = bookmarkKey(back.standardizedFileURL, local: owner.local)
        bookmarks.formUnion(marks.filter { $0 == was || $0.hasPrefix(was + "/") }.map { now + $0.dropFirst(was.count) })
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
            undoable(name + "「\(where_)」に移動しました", undo: "元のフォルダに戻す", in: owner) { [weak self, weak owner] in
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
    /// A note which the app writes by itself, beside the others: on this iPad when the chosen folder cannot take it.
    func keep(_ note: Data, as name: String, in owner: NotebookController) throws -> URL {
        func write(into folder: URL) throws -> URL {
            let next = free(name, folder: false, in: folder)
            try note.write(to: next, options: .withoutOverwriting)
            kept = next
            return next
        }
        do { return try write(into: owner.notesFolder) } catch { return try write(into: owner.local) }
    }
    /// A file which the app kept for itself becomes a note among the others. Its tab and the strokes waiting for it go along.
    func adopt(_ file: URL, as name: String, in owner: NotebookController) async throws -> URL {
        let next = free(name, folder: false, in: owner.notesFolder), strokes = owner.inkKey(file)
        try await move(file, to: next, in: owner)
        owner.inkMoved(strokes, to: owner.inkKey(next))
        return next
    }
    /// A note which is a shared material from now on goes into the trash. False: it could not.
    func putAway(_ note: URL, in owner: NotebookController) async -> Bool {
        do { _ = try await remove(note, in: owner); return true } catch { return false }
    }
    /// Files which were brought in, taken out again into the trash.
    func discard(_ items: [URL], in owner: NotebookController) async {
        for item in items { _ = try? await remove(item, in: owner) }
    }

    /// A reference names another note by its docId, which stays when the note is renamed or moved.
    /// The notes of this iPad and of the chosen folder are looked through; nothing else is read.
    func openNote(docId: String, in owner: NotebookController) {
        guard !docId.isEmpty, docId.count <= 200, !docId.contains("\"") else { return }
        if owner.document.map({ Self.docId(of: $0.bytes) == docId }) == true { owner.dispatch("sigma-return", true); return }
        let folders = Array(Set([owner.local.standardizedFileURL, owner.notesFolder.standardizedFileURL])), kept = kept
        Task { [weak owner] in
            let found = await Task.detached(priority: .userInitiated) { () -> URL? in
                // The one which was asked for just now, often.
                if let kept, Self.docId(of: Self.head(of: kept)) == docId { return kept.standardizedFileURL }
                return Self.find(docId, in: folders)
            }.value
            guard let owner else { return }
            if let found { owner.requestOpen(found) } else { owner.status("ノートが見つかりません") }
        }
    }
    private nonisolated static func find(_ wanted: String, in folders: [URL]) -> URL? {
        for folder in folders {
            guard let files = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: [.isSymbolicLinkKey],
                                                            options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { continue }
            for case let url as URL in files where url.pathExtension.lowercased() == "sigma" {
                guard (try? url.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) != true else { continue }
                if docId(of: head(of: url)) == wanted { return url.standardizedFileURL }
            }
        }
        return nil
    }
    /// The docId is written near the start of the file.
    private nonisolated static func head(of url: URL) -> Data? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        return try? handle.read(upToCount: 4096)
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
        CoverCache.device.move(old, to: new)
        RecentNotes.move(old, to: new)
        Task { await NoteInk.device.move(old, to: new) }
        owner.inkMoved(old, to: new)
        bookmarks = Set(bookmarks.map { $0 == old ? new : $0.hasPrefix(old+"/") ? new+$0.dropFirst(old.count) : $0 })
        owner.moved(from: item, to: next)
    }
    /// Where it lies in the trash, when the system says so.
    private func remove(_ item: URL, in owner: NotebookController) async throws -> URL? {
        await owner.closeDocument(under: item)
        let gone = try await Task.detached {
            var refused: NSError?, failed: Error?, gone: NSURL?
            NSFileCoordinator().coordinate(writingItemAt: item, options: .forDeleting, error: &refused) { url in
                do { try FileManager.default.trashItem(at: url, resultingItemURL: &gone) } catch { failed = error }
            }
            if let error = refused ?? failed { throw error }
            return gone as URL?
        }.value
        let key = bookmarkKey(item, local: owner.local)
        CoverCache.device.remove(key)
        Task { await NoteTexts.device.forget(key); await NoteInk.device.forget(key) }
        RecentNotes.move(key, to: nil)
        InkJournal.forget(key)
        bookmarks = bookmarks.filter { $0 != key && !$0.hasPrefix(key+"/") }
        return gone
    }

    // The sandbox container's UUID can change after an application update.
    private func bookmarkKey(_ url:URL, local:URL) -> String {
        LibraryIndex.key(url, local: local)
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
}
