import CryptoKit
import Foundation
import JavaScriptCore

/// What was read of the notes, one file for each note, under the name by which the page knows it. The key of the note comes first in
/// it: what goes away or moves with a folder is found by that. It can be made again at any time and lies in Caches, which no backup
/// takes and the system may empty. Nothing of it goes into a note, to iCloud or to the shared service.
struct NoteCache {
    private let place: URL
    private let files = FileManager.default

    /// What another version has made is not taken for what this one makes.
    init(folder: URL, version: String) {
        place = folder.appendingPathComponent(version, isDirectory: true)
        for old in (try? files.contentsOfDirectory(atPath: folder.path)) ?? [] where old != version {
            try? files.removeItem(at: folder.appendingPathComponent(old))
        }
    }
    /// It tells nothing of where the note is.
    static func name(for key: String) -> String { hex(Data(key.utf8)) }
    static func hex(_ data: Data) -> String {
        SHA256.hash(data: data).reduce(into: "") { $0 += String($1 >> 4, radix: 16) + String($1 & 15, radix: 16) }
    }
    private var names: [String] { (try? files.contentsOfDirectory(atPath: place.path)) ?? [] }

    func read(_ name: String) -> (key: String, note: Data)? {
        guard name.count == 64, name.allSatisfy(\.isHexDigit), let data = try? Data(contentsOf: place.appendingPathComponent(name), options: .mappedIfSafe),
              let end = data.firstIndex(of: 0) else { return nil }
        return (String(decoding: data[..<end], as: UTF8.self), data[(end + 1)...])
    }
    func write(_ note: Data, for key: String) {
        try? files.createDirectory(at: place, withIntermediateDirectories: true)
        try? (Data(key.utf8) + [0] + note).write(to: place.appendingPathComponent(Self.name(for: key)), options: .atomic)
    }
    /// Only these stay. The others are not in the library any more, or at another place in it.
    func keep(only stay: Set<String>) {
        for name in names where !stay.contains(name) { try? files.removeItem(at: place.appendingPathComponent(name)) }
    }
    /// A note goes away, or a folder with the notes in it.
    func forget(_ key: String) { move(key, to: nil) }
    /// A note has another name or place, or the folder it is in.
    func move(_ old: String, to new: String?) {
        for name in names where old != new {
            guard let (key, note) = read(name), key == old || key.hasPrefix(old + "/") else { continue }
            if let new { write(note, for: new + key.dropFirst(old.count)) }
            try? files.removeItem(at: place.appendingPathComponent(name))
        }
    }
}

/// The words of the notes, for the search of the library. The page looks through them by the rules of the desktop app
/// (`body-search.ts`). Here they are read out of the files, one note at a time and away from the main thread, by the code
/// with which the desktop app reads its materials (`note-text.ts`).
///
/// What was read is kept (`NoteCache`), so that only a note which changed is read again.
actor NoteTexts {
    static let device = NoteTexts(
        folder: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("NoteTexts", isDirectory: true),
        script: WebResources.bundled.directory.appendingPathComponent("note-text.js"))

    struct Text: Equatable, Sendable {
        /// When its file was changed last, as it was read.
        let modified: Double
        /// What the script made of it: the identifier of the note, and its words.
        let read: String
    }

    private let folder: URL
    private let script: URL
    /// The functions which read a note. They go when nothing was read for a while.
    private var reader: JSContext?
    private var rest: Task<Void, Never>?
    private lazy var cache = NoteCache(folder: folder, version: version)
    /// Another version of the script may read something else in the same note.
    private(set) lazy var version = NoteCache.hex((try? Data(contentsOf: script)) ?? Data())

    init(folder: URL, script: URL) {
        self.folder = folder
        self.script = script
    }

    /// The words of a note as they were kept, or read now if its file has changed since. `nil`: it cannot be read here.
    func text(of file: URL, key: String, modified: Double) -> String? {
        if let kept = kept(NoteCache.name(for: key)), kept.modified == modified { return kept.read }
        guard let note = Self.contents(of: file), let read = text(in: note) else { return nil }
        cache.write(Data("\(modified)\0\(read)".utf8), for: key)
        return read
    }
    /// The words of a note which is open, as it is now. They are not kept: its file may not have them yet.
    func text(in note: Data) -> String? { read(note, with: "noteText") }
    /// What is written by hand in a note, for `NoteInk` to read its letters.
    func ink(in note: Data) -> String? { read(note, with: "noteInk") }
    func ink(of file: URL) -> String? { Self.contents(of: file).flatMap(ink) }

    private func read(_ note: Data, with function: String) -> String? {
        rest?.cancel()
        rest = Task { [weak self] in
            try? await Task.sleep(for: .seconds(10))
            if !Task.isCancelled { await self?.letGo() }
        }
        return autoreleasepool {
            if reader == nil, let source = try? String(contentsOf: script, encoding: .utf8) {
                reader = JSContext()
                reader?.evaluateScript(source)
            }
            guard let read = reader?.objectForKeyedSubscript(function)?.call(withArguments: [String(decoding: Self.lean(note), as: UTF8.self)]), read.isString else { return nil }
            return read.toString()
        }
    }
    private func letGo() { reader = nil }

    /// What is kept of these notes, also of those whose files have changed since.
    func kept(_ names: [String]) -> [String: Text] {
        names.reduce(into: [:]) { $0[$1] = kept($1) }
    }
    private func kept(_ name: String) -> Text? {
        guard let note = cache.read(name)?.note, let end = note.firstIndex(of: 0), let modified = Double(String(decoding: note[..<end], as: UTF8.self)) else { return nil }
        return Text(modified: modified, read: String(decoding: note[(end + 1)...], as: UTF8.self))
    }
    func keep(only names: Set<String>) { cache.keep(only: names) }
    func forget(_ key: String) { cache.forget(key) }

    /// A file which is on this iPad. One which is still in the cloud is refused by the system then, instead of being fetched
    /// (developer.apple.com, TN3150). A file coordinator would fetch it as well.
    private static func contents(of file: URL) -> Data? {
        let before = getiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_THREAD)
        guard setiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_THREAD, IOPOL_MATERIALIZE_DATALESS_FILES_OFF) == 0 else { return nil }
        defer { setiopolicy_np(IOPOL_TYPE_VFS_MATERIALIZE_DATALESS_FILES, IOPOL_SCOPE_THREAD, before) }
        return try? Data(contentsOf: file, options: .mappedIfSafe)
    }

    /// A note without the bytes of its pictures and PDF pages. They hold no words, and are most of a file: read with them, a
    /// note of 20 MB takes several times as long and five times its size in memory.
    static func lean(_ note: Data) -> Data {
        note.withUnsafeBytes { bytes in
            guard let start = bytes.baseAddress else { return Data() }
            let mark = Array("\"data:".utf8), encoded = Array(";base64,".utf8), end = bytes.count
            var lean = Data(), from = 0, at = 0
            while let found = memmem(start + at, end - at, mark, mark.count) {
                at = UnsafeRawPointer(found) - start + mark.count
                // Base64 has no quote in it: the next one is the end of the picture. A short one is no picture worth the trouble.
                guard let body = memmem(start + at, min(end - at, 128), encoded, encoded.count),
                      let quote = memchr(body, 0x22, end - (UnsafeRawPointer(body) - start)), quote - body > 4096 else { continue }
                lean.append(contentsOf: bytes[from..<at])
                from = UnsafeRawPointer(quote) - start
                at = from
            }
            lean.append(contentsOf: bytes[from...])
            return lean
        }
    }
}
