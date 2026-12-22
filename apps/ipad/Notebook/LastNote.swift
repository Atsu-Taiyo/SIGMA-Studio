import Foundation

/// A note which was open in a tab, so that the app goes back to it. A note of the library is remembered by its place in
/// the library and by its own identifier.
///
/// A bookmark is not enough for one. iPadOS makes it from a number which its file provider service gave the file, and
/// every save puts a new file with a new number in the place of the old one. Only the memory of that service leads from
/// the old number to the new: when the service has started again, as after a restart of the iPad, the bookmark of a
/// note which was written in ends in "no such file". A note from outside the library cannot be opened without its
/// bookmark, which is kept apart (`NotebookController.publishTabs`).
struct LastNote: Codable, Equatable {
    /// Which folder of the library: the one of this iPad, or the one chosen for the notes.
    enum Root: String, Codable, CaseIterable { case local, chosen }
    var root: Root
    /// The way from that folder to the file. The folder itself moves with an update of the app.
    var path: String
    /// The identifier of the note (`docId`). Two notes can have had the same name one after the other.
    var id: String?

    /// `nil` for a file from outside the library.
    init?(_ url: URL, id: String?, in roots: [Root: URL]) {
        let place = Self.plain(url)
        // A folder chosen inside the one of this iPad is the nearer one.
        let found = roots.compactMap { root, folder -> (Root, String)? in
            let folder = Self.plain(folder)
            return place.hasPrefix(folder + "/") ? (root, String(place.dropFirst(folder.count + 1))) : nil
        }.min { $0.1.count == $1.1.count ? $0.0 == .local : $0.1.count < $1.1.count }
        guard let found else { return nil }
        (root, path) = found
        self.id = id
    }
    private static func plain(_ url: URL) -> String { url.resolvingSymlinksInPath().standardizedFileURL.path }

    /// The file at the place which was remembered, unless another note has taken that place.
    func here(in roots: [Root: URL]) -> URL? {
        guard let folder = roots[root] else { return nil }
        let url = folder.appendingPathComponent(path)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        // Reading a file which is only in iCloud would wait for the network.
        guard let id, Self.downloaded(url), let other = Self.identifier(of: url) else { return url }
        return other == id ? url : nil
    }
    /// The same note under another name or in another folder, as after a rename in Files. Of copies, the newest.
    /// It reads the beginning of every note, so it does not belong on the main thread.
    func elsewhere(in roots: [Root: URL]) -> URL? {
        guard let id else { return nil }
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .contentModificationDateKey]
        var newest: (url: URL, date: Date)?
        for folder in Set(roots.values.map { $0.standardizedFileURL }) {
            let files = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: Array(keys), options: [.skipsHiddenFiles, .skipsPackageDescendants])
            while let url = files?.nextObject() as? URL {
                guard ["sigma", "sigmadoc"].contains(url.pathExtension.lowercased()),
                      let meta = try? url.resourceValues(forKeys: keys), meta.isRegularFile == true,
                      Self.downloaded(url), Self.identifier(of: url) == id else { continue }
                let date = meta.contentModificationDate ?? .distantPast
                if date > newest?.date ?? .distantPast || newest == nil { newest = (url, date) }
            }
        }
        return newest?.url
    }

    private static func downloaded(_ url: URL) -> Bool {
        (try? url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey]))?.ubiquitousItemDownloadingStatus != .notDownloaded
    }
    /// The identifier stands at the beginning of a note, before what is written in it.
    static func identifier(in note: Data) -> String? {
        let head = String(decoding: note.prefix(4096), as: UTF8.self)
        guard let range = head.range(of: "\"docId\"\\s*:\\s*\"[^\"]+\"", options: .regularExpression) else { return nil }
        return head[range].split(separator: "\"").last.map(String.init)
    }
    /// Of a file which is on this iPad. One only in iCloud is not waited for.
    static func identifier(at url: URL) -> String? { downloaded(url) ? identifier(of: url) : nil }
    private static func identifier(of url: URL) -> String? {
        guard let file = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? file.close() }
        return (try? file.read(upToCount: 4096)).flatMap { $0 }.flatMap(identifier(in:))
    }
}
