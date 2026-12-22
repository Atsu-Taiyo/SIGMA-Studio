import CryptoKit
import Foundation

/// The strokes of a note which its file does not have yet, one line each, from the moment the pencil leaves the glass.
/// The page takes strokes into the note when the hand rests; until then, and until a saved file has them, they live
/// here, so that a crash of the page or of the whole app loses none. Only strokes are written, never the note.
///
/// The files lie in the app's own Application Support: other apps and Files do not see them, and they are left out of
/// backups and iCloud. A file starts with the key of its note, so that it follows the note when that moves.
enum InkJournal {
    private static let queue = DispatchQueue(label: "ink-journal", qos: .userInitiated)
    private static let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("Ink", isDirectory: true)
    private static let header = "#"

    private static func file(for key: String) -> URL {
        folder.appendingPathComponent(SHA256.hash(data: Data(key.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined() + ".lines")
    }
    private static func prepare() {
        guard !FileManager.default.fileExists(atPath: folder.path) else { return }
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var url = folder
        try? url.setResourceValues(values)
    }

    /// A line is the id of the stroke, a tab, and the stroke as the page wrote it. A line cut short by a crash is left out.
    private static func entries(in url: URL) -> (key: String, lines: [(id: String, json: Substring)])? {
        guard let data = try? Data(contentsOf: url), let text = String(data: data, encoding: .utf8) else { return nil }
        var rows = text.split(separator: "\n", omittingEmptySubsequences: false)
        // The last row is complete only when the file ends with a new line.
        rows.removeLast()
        guard let first = rows.first, first.hasPrefix(header) else { return nil }
        let lines = rows.dropFirst().compactMap { row -> (id: String, json: Substring)? in
            guard let tab = row.firstIndex(of: "\t") else { return nil }
            return (String(row[..<tab]), row[row.index(after: tab)...])
        }
        return (String(first.dropFirst(header.count)), lines)
    }
    private static func write(_ key: String, _ lines: [(id: String, json: Substring)], to url: URL) {
        guard !lines.isEmpty else { try? FileManager.default.removeItem(at: url); return }
        let text = header + key + "\n" + lines.map { $0.id + "\t" + $0.json + "\n" }.joined()
        try? Data(text.utf8).write(to: url, options: .atomic)
    }

    /// The pencil left the glass. It costs the page nothing: the file is written on a queue of its own.
    static func add(_ id: String, json: String, for key: String) {
        guard !id.contains("\t"), !id.contains("\n") else { return }
        queue.async {
            prepare()
            let url = file(for: key)
            let line = Data((id + "\t" + json.replacingOccurrences(of: "\n", with: " ") + "\n").utf8)
            if let handle = try? FileHandle(forWritingTo: url) {
                defer { try? handle.close() }
                _ = try? handle.seekToEnd()
                try? handle.write(contentsOf: line)
            } else {
                try? (Data((header + key + "\n").utf8) + line).write(to: url, options: .atomic)
            }
        }
    }
    /// Strokes which are not written any more: undone, erased, or in a saved file.
    static func remove(_ ids: Set<String>, for key: String) {
        guard !ids.isEmpty else { return }
        queue.async {
            let url = file(for: key)
            guard let (stored, lines) = entries(in: url) else { return }
            write(stored, lines.filter { !ids.contains($0.id) }, to: url)
        }
    }
    /// What the file of a note does not have yet, in the order it was written.
    static func strokes(for key: String) -> [String] {
        queue.sync { entries(in: file(for: key))?.lines.map { String($0.json) } ?? [] }
    }
    /// Lets go of the strokes a saved file has. `written` is what was saved; it is read here, off the main thread.
    static func settle(_ ids: Set<String>, written: Data, for key: String, done: @escaping @MainActor (Set<String>) -> Void) {
        guard !ids.isEmpty else { return }
        queue.async {
            var found = Set<String>()
            func look(_ value: Any) {
                if let object = value as? [String: Any] {
                    if let id = object["id"] as? String, ids.contains(id) { found.insert(id) }
                    object.values.forEach(look)
                } else if let list = value as? [Any] { list.forEach(look) }
            }
            if let json = try? JSONSerialization.jsonObject(with: written) { look(json) }
            guard !found.isEmpty else { return }
            let url = file(for: key)
            if let (stored, lines) = entries(in: url) { write(stored, lines.filter { !found.contains($0.id) }, to: url) }
            DispatchQueue.main.async { MainActor.assumeIsolated { done(found) } }
        }
    }

    /// The note, or a folder with notes in it, moved. Its strokes go with it.
    static func move(_ old: String, to new: String) {
        queue.async {
            for (url, key, lines) in stored() where key == old || key.hasPrefix(old + "/") {
                let next = new + key.dropFirst(old.count)
                let target = file(for: next)
                // Strokes already kept at the new place come first.
                let before = entries(in: target)?.lines ?? []
                write(next, before + lines, to: target)
                if target != url { try? FileManager.default.removeItem(at: url) }
            }
        }
    }
    /// The note, or a folder with notes in it, was deleted.
    static func forget(_ old: String) {
        queue.async {
            for (url, key, _) in stored() where key == old || key.hasPrefix(old + "/") { try? FileManager.default.removeItem(at: url) }
        }
    }
    private static func stored() -> [(URL, String, [(id: String, json: Substring)])] {
        let urls = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return urls.compactMap { url in entries(in: url).map { (url, $0.key, $0.lines) } }
    }
}
