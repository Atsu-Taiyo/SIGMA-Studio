import Foundation

/// Times on this device, independent of document changes and server timestamps.
enum RecentNotes {
    private static func storage(_ actor: String?) -> String { actor.map { "recent-shared-" + $0 } ?? "recent-notes" }
    static func read(actor: String? = nil, defaults: UserDefaults = .standard) -> [String: Double] {
        defaults.dictionary(forKey: storage(actor)) as? [String: Double] ?? [:]
    }
    static func opened(_ key: String, actor: String? = nil, defaults: UserDefaults = .standard) {
        var notes = read(actor: actor, defaults: defaults)
        notes[key] = Date().timeIntervalSince1970 * 1000
        let recent = notes.sorted { $0.value > $1.value }.prefix(50)
        defaults.set(Dictionary(uniqueKeysWithValues: recent.map { ($0.key, $0.value) }), forKey: storage(actor))
    }
    static func move(_ old: String, to new: String?, defaults: UserDefaults = .standard) {
        var notes = read(defaults: defaults)
        for (key, time) in notes where key == old || key.hasPrefix(old + "/") {
            notes.removeValue(forKey: key)
            if let new { notes[new + key.dropFirst(old.count)] = time }
        }
        defaults.set(notes, forKey: storage(nil))
    }
}

/// Only directory metadata is visited. Recents use the recorded locations directly, even in large libraries.
enum LibraryIndex {
    static func key(_ url: URL, local: URL) -> String {
        let prefix = local.standardizedFileURL.path + "/"
        return url.path.hasPrefix(prefix) ? "local:" + url.path.dropFirst(prefix.count) : url.path
    }
    struct Result: Sendable { let entry: Entry; let location: String }

    static func lookup(local: URL, chosen: URL, recent: [String: Double], search: Bool, excluding current: URL) -> [Result] {
        let roots = [local, chosen].map { $0.standardizedFileURL }
        let here = current.standardizedFileURL.path
        var results = [Result]()
        func append(_ item: Entry) {
            let parent = item.url.deletingLastPathComponent().path
            guard parent != here, let root = roots.first(where: { parent == $0.path || parent.hasPrefix($0.path + "/") }) else { return }
            let components = item.url.deletingLastPathComponent().pathComponents.dropFirst(root.pathComponents.count)
            let location = ([root == roots[0] ? "このiPad内" : root.lastPathComponent] + components).joined(separator: " / ")
            results.append(Result(entry: item, location: location))
        }
        if search {
            for item in all(in: roots).entries { append(item) }
        } else {
            for key in recent.keys {
                let url = key.hasPrefix("local:") ? roots[0].appendingPathComponent(String(key.dropFirst(6))) : URL(fileURLWithPath: key)
                let resolved = url.resolvingSymlinksInPath().standardizedFileURL
                guard roots.contains(where: { resolved.path.hasPrefix($0.resolvingSymlinksInPath().path + "/") }),
                      let item = entry(url), !item.folder else { continue }
                append(item)
            }
        }
        return results
    }

    /// What is in these places, at any depth. `whole`: each folder could be read.
    static func all(in roots: [URL]) -> (entries: [Entry], whole: Bool) {
        var pending = roots, visited = Set<String>(), entries = [Entry](), whole = true
        while let folder = pending.popLast() {
            guard visited.insert(folder.path).inserted else { continue }
            guard let children = try? list(folder) else { whole = false; continue }
            pending += children.filter(\.folder).map(\.url)
            entries += children
        }
        return (entries, whole)
    }

    struct Entry: Sendable {
        let url:URL
        let name:String
        let folder:Bool
        let modified:Double
        let cloudOnly:Bool
    }
    private static let keys: Set<URLResourceKey> = [.isDirectoryKey, .isRegularFileKey, .isSymbolicLinkKey, .isPackageKey,
                                          .contentModificationDateKey, .ubiquitousItemDownloadingStatusKey]
    static func list(_ folder: URL) throws -> [Entry] {
        let urls = try FileManager.default.contentsOfDirectory(at:folder,includingPropertiesForKeys:Array(keys),options:[.skipsHiddenFiles])
        return urls.compactMap(entry)
    }
    /// The folders from the place of the notes down to this one, without the place itself.
    static func trail(to folder: URL, from base: URL) -> [URL] {
        // The same place may be given with /private in front of it or without.
        func place(_ url: URL) -> String { url.resolvingSymlinksInPath().standardizedFileURL.path }
        let top = place(base) + "/"
        var folders: [URL] = [], parent = folder
        while place(parent).hasPrefix(top) {
            folders.insert(parent, at: 0)
            parent.deleteLastPathComponent()
        }
        return folders
    }
    static func entry(_ url: URL) -> Entry? {
        guard let meta = try? url.resourceValues(forKeys:keys), meta.isSymbolicLink != true, meta.isPackage != true else { return nil }
        let directory = meta.isDirectory == true
        guard directory || (meta.isRegularFile == true && ["sigma","sigmadoc"].contains(url.pathExtension.lowercased())) else { return nil }
        let name = url.shownName(folder: directory)
        return Entry(url:url.standardizedFileURL,name:name,folder:directory,
                     modified:(meta.contentModificationDate?.timeIntervalSince1970 ?? 0)*1000,
                     cloudOnly:meta.ubiquitousItemDownloadingStatus == .notDownloaded || !directory && isAway(url))
    }
    /// The file has its name and its date here, but not its contents. This is also so for clouds other than iCloud (TN3150).
    private static func isAway(_ file: URL) -> Bool {
        var meta = stat()
        return stat(file.path, &meta) == 0 && meta.st_flags & UInt32(SF_DATALESS) != 0
    }
}

extension URL {
    /// The name of a note as it is typed. The file system hands out voiced kana as two characters.
    var shownName: String { shownName(folder: false) }
    func shownName(folder: Bool) -> String {
        (folder ? lastPathComponent : deletingPathExtension().lastPathComponent).precomposedStringWithCanonicalMapping
    }
}
