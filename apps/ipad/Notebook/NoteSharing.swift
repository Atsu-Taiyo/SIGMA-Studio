import Foundation

/// A note of the library becomes a shared material: the page reads it, sends it to the shared service, and asks for it to go once the
/// service has all of it. One note is never synced by iCloud and by SIGMA at once.
extension NotebookController {
    /// The note behind a handle of the listing, or on a screen of the page. Only one of the library: any other file stays where it is.
    func noteToShare(id: String?, screen: String?) async throws -> [String: Any] {
        let place = screen.map { document(for: $0)?.fileURL } ?? id.flatMap(library.url(for:))
        guard let url = place?.standardizedFileURL, library.key(url, in: self) != nil else { throw SharedFailure("NOT_FOUND") }
        let (note, waiting) = try await contents(of: url)
        guard let json = String(data: note, encoding: .utf8),
              let handover = NoteHandover(url, holding: note, waiting: waiting, in: roots) else { throw SharedFailure("NOT_FOUND") }
        return ["json": json, "strokes": waiting, "name": url.shownName, "mark": handover.text]
    }

    /// The service has the note. True when it is gone from the library, into the trash or before. False when it holds more than the
    /// service was sent, or cannot be put into the trash: then it stays. `cover`: where the shared items look for theirs.
    func noteShared(_ handover: NoteHandover, cover: String) async throws -> Bool {
        let place = handover.place, roots = roots
        var found = place.here(in: roots)
        if found == nil { found = await Task.detached { place.elsewhere(in: roots) }.value }
        guard let url = found?.standardizedFileURL else { return true }
        func same() async throws -> Bool {
            let (note, waiting) = try await contents(of: url)
            return handover.covers(note, waiting: waiting)
        }
        guard try await same() else { return false }
        // An open one is saved as it closes.
        if openDocuments.contains(where: { $0.fileURL.standardizedFileURL.path == url.path }) {
            await closeDocument(under: url)
            guard try await same() else { return false }
        }
        if let key = library.key(url, in: self) { CoverCache.device.move(key, to: cover, copy: true) }
        return await library.putAway(url, in: self)
    }

    /// The file, and the strokes which wait for it. The page of an open note is asked first: the last strokes may still be on it.
    private func contents(of url: URL) async throws -> (note: Data, waiting: [String]) {
        let note: Data
        if let open = openDocuments.first(where: { $0.fileURL.standardizedFileURL.path == url.path }) {
            await settlePage()
            guard !open.documentState.contains(.inConflict) else { throw SharedFailure("NOTE_IN_CONFLICT") }
            note = open.waiting ?? open.bytes
        } else {
            // What another device wrote at the same time would go with the file. The note says so when it is open.
            guard NSFileVersion.unresolvedConflictVersionsOfItem(at: url)?.isEmpty != false else { throw SharedFailure("NOTE_IN_CONFLICT") }
            // One which is only in iCloud arrives first.
            note = try await Task.detached {
                var refused: NSError?, result: Result<Data, Error> = .failure(CocoaError(.fileReadUnknown))
                NSFileCoordinator().coordinate(readingItemAt: url, options: .withoutChanges, error: &refused) { url in
                    result = Result { try Data(contentsOf: url) }
                }
                guard refused == nil, let data = try? result.get() else { throw SharedFailure("NOTE_UNAVAILABLE") }
                return data
            }.value
        }
        return (note, InkJournal.strokes(for: inkKey(url)))
    }
}
