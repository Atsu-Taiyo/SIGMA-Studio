import Foundation
import CryptoKit

/// Only the index is read when listing a folder. Files are opened by the URL scheme handler on demand.
@MainActor
final class CoverCache {
    static let device = CoverCache(folder: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("Covers", isDirectory: true))

    private struct Entry: Codable {
        let name: String
        let bytes: Int
        var used: Date
        var modified: Double?
    }
    private let folder: URL
    private let limit: Int
    private var index: URL { folder.appendingPathComponent("index.plist") }
    private var entries = [String: Entry]()
    private var readable: Set<String>?
    private var saveTask: Task<Void, Never>?
    private let files = FileManager.default

    init(folder: URL, limit: Int = 16 * 1024 * 1024) {
        self.folder = folder
        self.limit = limit
        if let data = try? Data(contentsOf: index), let rows = try? PropertyListDecoder().decode([String: Entry].self, from: data) {
            entries = rows.filter { Self.valid($0.value.name) }
        }
        // Include old, unindexed JPEGs and files left behind if the app stopped before the index was saved.
        let names = Set(entries.values.map(\.name))
        if let disk = try? files.contentsOfDirectory(atPath: folder.path) {
            for name in disk where name.hasSuffix(".jpg") && !names.contains(name) {
                try? files.removeItem(at: folder.appendingPathComponent(name))
            }
            let existing = Set(disk)
            entries = entries.filter { existing.contains($0.value.name) }
        }
        trim()
    }

    private static func valid(_ name: String) -> Bool {
        name.count == 68 && name.hasSuffix(".jpg") && name.dropLast(4).allSatisfy(\.isHexDigit)
    }
    static func sharedKey(actor: String, id: String) -> String { "shared:" + actor + ":" + id }

    /// Copies with identical content can share a JPEG. Shared documents are always account-scoped.
    static func name(for key: String, id: String, page: String) -> String {
        SHA256.hash(data: Data([key.hasPrefix("shared:") ? key : "local",id,page].joined(separator: "\0").utf8)).map { String(format: "%02x", $0) }.joined() + ".jpg"
    }
    private func persist() {
        try? files.createDirectory(at: folder, withIntermediateDirectories: true)
        try? PropertyListEncoder().encode(entries).write(to: index, options: .atomic)
    }

    func address(for key: String, modified: Double? = nil) -> String? {
        guard let entry = entries[key], modified == nil || entry.modified == nil || entry.modified == modified else { return nil }
        return "sigma-app://local/cover/" + entry.name
    }
    func file(at request: URL) -> URL? {
        guard request.scheme == "sigma-app", request.host == "local", request.path.hasPrefix("/cover/"),
              let key = entries.first(where: { $0.value.name == request.lastPathComponent })?.key else { return nil }
        entries[key]?.used = Date()
        // Batch touches while scrolling. Deletions and account changes are always persisted immediately.
        if saveTask == nil {
            saveTask = Task { [weak self] in
                try? await Task.sleep(for: .seconds(2))
                self?.persist()
                self?.saveTask = nil
            }
        }
        return folder.appendingPathComponent(request.lastPathComponent)
    }

    func reuse(_ name: String, for key: String, modified: Double?) -> Bool {
        guard entries[key]?.name == name, files.fileExists(atPath: folder.appendingPathComponent(name).path) else { return false }
        if entries[key]?.modified != modified {
            entries[key]?.modified = modified
            persist()
        }
        return true
    }
    func store(_ data: Data, name: String, for key: String, modified: Double? = nil) {
        guard Self.valid(name), data.count <= limit else { return }
        do {
            try files.createDirectory(at: folder, withIntermediateDirectories: true)
            try data.write(to: folder.appendingPathComponent(name), options: .atomic)
        } catch { return }
        if entries[key]?.name != name { discard(key) }
        entries[key] = Entry(name: name, bytes: data.count, used: Date(), modified: modified)
        trim()
        persist()
    }
    private func trim() {
        var bytes = entries.values.reduce(0) { $0 + $1.bytes }
        guard bytes > limit else { return }
        for (key, entry) in entries.sorted(by: { $0.value.used < $1.value.used }) {
            discard(key)
            bytes -= entry.bytes
            if bytes <= limit { break }
        }
    }
    private func discard(_ key: String) {
        if let entry = entries.removeValue(forKey: key), !entries.values.contains(where: { $0.name == entry.name }) { try? files.removeItem(at: folder.appendingPathComponent(entry.name)) }
    }
    func move(_ from: String, to: String, copy: Bool = false) {
        guard from != to else { return }
        for (key, entry) in entries where key == from || key.hasPrefix(from + "/") {
            let destination = to + key.dropFirst(from.count)
            discard(destination)
            if !copy { entries.removeValue(forKey: key) }
            entries[destination] = entry
        }
        trim()
        persist()
    }
    func remove(_ key: String) {
        for name in entries.keys where name == key || name.hasPrefix(key + "/") { discard(name) }
        persist()
    }

    func canStoreShared(_ key: String) -> Bool { readable?.contains(key) != false }

    func revoke(actor: String, id: String) {
        let key = Self.sharedKey(actor: actor, id: id)
        readable?.remove(key)
        remove(key)
    }

    /// A successful catalog is authoritative. A failed refresh must retain the last readable set.
    func retainShared(actor: String?, ids: Set<String>? = nil) {
        let prefix = actor.map { Self.sharedKey(actor: $0, id: "") }
        readable = ids.map { Set($0.map { (prefix ?? "") + $0 }) }
        for key in entries.keys where key.hasPrefix("shared:") {
            if let prefix, key.hasPrefix(prefix), ids?.contains(String(key.dropFirst(prefix.count))) != false { continue }
            discard(key)
        }
        persist()
    }
}
