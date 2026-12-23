import CryptoKit
import Foundation

/// A note on its way from the library to the shared items: where it was, and what it held when the page read it. The page keeps
/// this as a text beside the share it began, so that the right note goes also after the app was started again.
struct NoteHandover: Codable {
    let place: LastNote
    private let file: String
    private let strokes: Set<String>

    /// `waiting`: the strokes which the file does not have yet (`InkJournal`). `nil` for a note from outside the library.
    init?(_ url: URL, holding note: Data, waiting: [String], in roots: [LastNote.Root: URL]) {
        guard let place = LastNote(url, id: LastNote.identifier(in: note), in: roots) else { return nil }
        self.place = place
        file = Self.hash(note)
        strokes = Set(waiting.map { Self.hash(Data($0.utf8)) })
    }
    private static func hash(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }

    /// Whether the note has nothing which the page did not read. Strokes may wait no more by now: a save took them in.
    func covers(_ note: Data, waiting: [String]) -> Bool {
        Self.hash(note) == file && strokes.isSuperset(of: waiting.map { Self.hash(Data($0.utf8)) })
    }

    var text: String { (try? JSONEncoder().encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? "" }
    init?(text: String) {
        guard let known = try? JSONDecoder().decode(Self.self, from: Data(text.utf8)) else { return nil }
        self = known
    }
}
