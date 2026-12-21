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

    func handle(_ message: [String:Any], in owner: NotebookController) {
        let operation = message["operation"] as? String ?? "show"
        let target = handles[message["id"] as? String ?? ""]
        if operation == "local" || operation == "default" {
            localOnly = operation == "local"
            current = nil
        }
        let base = (localOnly ? owner.local : owner.notesFolder).standardizedFileURL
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
            guard let name = (message["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !name.isEmpty, !name.hasPrefix("."), !name.contains("/"), !name.contains(":"),
                  name.rangeOfCharacter(from:.controlCharacters) == nil, name.utf8.count <= 220,
                  contains(directory, in:base) else {
                owner.status("名前を変更してもう一度お試しください")
                return
            }
            let folder = message["folder"] as? Bool == true
            let url = directory.appendingPathComponent(folder ? name : name + ".sigma", isDirectory: folder)
            do {
                if folder {
                    try FileManager.default.createDirectory(at:url,withIntermediateDirectories:false)
                } else {
                    guard let json = message["json"] as? String else { return }
                    try Data(json.utf8).write(to:url, options:.withoutOverwriting)
                    if message["open"] as? Bool == true {
                        owner.requestOpen(url)
                        return
                    }
                }
            } catch {
                owner.status(FileManager.default.fileExists(atPath:url.path) ? "同じ名前の項目があります" : "この場所には作成できませんでした")
                return
            }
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
                path.insert(["id": token(parent), "name":parent.lastPathComponent],at:0)
                parent.deleteLastPathComponent()
            }
            let stars = bookmarks
            let items: [[String:Any]] = rows.map { entry in
                let opened = entry.url.path == owner.document?.fileURL.standardizedFileURL.path
                return ["id":token(entry.url), "name":entry.name, "folder":entry.folder, "modified":entry.modified,
                        "starred":stars.contains(bookmarkKey(entry.url,local:owner.local)), "active":opened, "cloudOnly":entry.cloudOnly]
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
            let name = directory ? url.lastPathComponent : url.deletingPathExtension().lastPathComponent
            return Entry(url:url.standardizedFileURL,name:name,folder:directory,
                         modified:(meta.contentModificationDate?.timeIntervalSince1970 ?? 0)*1000,
                         cloudOnly:meta.ubiquitousItemDownloadingStatus == .notDownloaded)
        }
    }
}
