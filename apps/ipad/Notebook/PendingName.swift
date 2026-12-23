import Foundation

/// A new name being typed in the dialog, which takes hold when the dialog closes. It is kept from the first letter on,
/// so that it is not lost when the app goes away with the dialog still open: the next start gives the name.
/// Only the last one is kept, by the place of the note or folder in the library (`LastNote`).
struct PendingName: Codable, Equatable {
    var place: LastNote
    var name: String

    private static let storage = "pending-name"

    static func keep(_ name: String, for url: URL, id: String?, in roots: [LastNote.Root: URL], defaults: UserDefaults = .standard) {
        guard let place = LastNote(url, id: id, in: roots), let data = try? JSONEncoder().encode(PendingName(place: place, name: name)) else { return }
        defaults.set(data, forKey: storage)
    }
    static func forget(defaults: UserDefaults = .standard) { defaults.removeObject(forKey: storage) }

    /// What was typed when the app went away, once. Nothing for a note which is not at its place any more, and nothing
    /// for a field which was left empty.
    static func take(in roots: [LastNote.Root: URL], defaults: UserDefaults = .standard) -> (url: URL, name: String)? {
        guard let data = defaults.data(forKey: storage) else { return nil }
        forget(defaults: defaults)
        guard let kept = try? JSONDecoder().decode(PendingName.self, from: data), let url = kept.place.here(in: roots),
              !kept.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return (url, kept.name)
    }
}
