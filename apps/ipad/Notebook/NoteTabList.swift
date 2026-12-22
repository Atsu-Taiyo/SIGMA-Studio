import Foundation

/// A shared material of an account, opened through the shared service rather than from a file.
struct SharedMaterial: Equatable {
    let actor: String
    let document: String
    var name: String
}

/// What is open in a tab: a note of this iPad by the place of its file, or a shared material.
struct NoteTab: Equatable {
    let id: String
    var url: URL?
    /// The identifier which the note has in its file (`docId`), once it is known.
    var note: String?
    var material: SharedMaterial?
    init(id: String, url: URL) { self.id = id; self.url = url }
    init(id: String, material: SharedMaterial) { self.id = id; self.material = material }
}

/// The notes and shared materials open in tabs, in their order, and the one in front. Only what each tab shows is
/// kept here: which have a screen is decided by the controller (the one in front and the one shown before it).
struct NoteTabList: Equatable {
    private(set) var tabs: [NoteTab] = []
    private(set) var front: String?

    private static func same(_ a: URL, _ b: URL) -> Bool { a.standardizedFileURL.path == b.standardizedFileURL.path }
    private static func under(_ url: URL, _ item: URL) -> Bool {
        let path = url.standardizedFileURL.path, place = item.standardizedFileURL.path
        return path == place || path.hasPrefix(place + "/")
    }

    func tab(_ id: String) -> NoteTab? { tabs.first { $0.id == id } }
    func tab(for url: URL) -> NoteTab? { tabs.first { $0.url.map { Self.same($0, url) } == true } }
    func tab(for material: SharedMaterial) -> NoteTab? {
        tabs.first { $0.material?.actor == material.actor && $0.material?.document == material.document }
    }
    var frontTab: NoteTab? { front.flatMap(tab) }

    /// The note comes to the front: in its own tab if it has one, otherwise in a new tab at the end of the row, as on
    /// the desktop app.
    @discardableResult
    mutating func show(_ url: URL, id: String = UUID().uuidString) -> NoteTab {
        if let known = tab(for: url) { front = known.id; return known }
        return add(NoteTab(id: id, url: url.standardizedFileURL))
    }
    /// The same for a shared material. Its name is the one it has now.
    @discardableResult
    mutating func show(_ material: SharedMaterial, id: String = UUID().uuidString) -> NoteTab {
        if let at = tabs.firstIndex(where: { $0.material?.actor == material.actor && $0.material?.document == material.document }) {
            tabs[at].material = material
            front = tabs[at].id
            return tabs[at]
        }
        return add(NoteTab(id: id, material: material))
    }
    private mutating func add(_ tab: NoteTab) -> NoteTab {
        tabs.append(tab)
        front = tab.id
        return tab
    }

    /// The tab which comes to the front when this one closes: the one before, or else the next, as on the desktop app.
    func neighbor(of id: String) -> NoteTab? {
        guard let at = tabs.firstIndex(where: { $0.id == id }) else { return nil }
        return at > 0 ? tabs[at - 1] : at + 1 < tabs.count ? tabs[at + 1] : nil
    }

    /// Takes the tab away. The one in front stays in front; when it was this one, none is until another is shown.
    mutating func close(_ id: String) {
        tabs.removeAll { $0.id == id }
        if front == id { front = nil }
    }

    mutating func identify(_ id: String, as note: String?) {
        if let at = tabs.firstIndex(where: { $0.id == id }) { tabs[at].note = note }
    }

    /// The tabs in the order they were pulled into. Tabs it does not name keep their place after the named ones.
    mutating func order(_ ids: [String]) {
        let named = ids.compactMap(tab)
        let named_ = Set(named.map(\.id))
        tabs = named + tabs.filter { !named_.contains($0.id) }
    }

    /// A file or a folder was moved or renamed: the tabs of the notes in it follow.
    mutating func moved(from old: URL, to new: URL) {
        let place = old.standardizedFileURL.path
        for i in tabs.indices {
            guard let url = tabs[i].url, Self.under(url, old) else { continue }
            let rest = url.standardizedFileURL.path.dropFirst(place.count)
            tabs[i].url = URL(fileURLWithPath: new.standardizedFileURL.path + rest)
        }
    }

    /// A file or a folder was deleted: the tabs of the notes in it close. Returns what was closed.
    @discardableResult
    mutating func remove(under item: URL) -> [NoteTab] {
        let gone = tabs.filter { $0.url.map { Self.under($0, item) } == true }
        for tab in gone { close(tab.id) }
        return gone
    }

    /// Signed out, or another account signed in: the shared materials of any other account leave the row.
    @discardableResult
    mutating func keepMaterials(of actor: String?) -> [NoteTab] {
        let gone = tabs.filter { $0.material.map { $0.actor != actor } == true }
        for tab in gone { close(tab.id) }
        return gone
    }

    // MARK: Kept between launches

    /// The tabs as they are kept: their ids with what leads back to the file (`place`), or the account and id of a material.
    func stored(place: (NoteTab) -> [String: Any]?) -> [String: Any] {
        ["tabs": tabs.compactMap { tab -> [String: Any]? in
            if let material = tab.material {
                return ["id": tab.id, "actor": material.actor, "document": material.document, "name": material.name]
            }
            guard var item = place(tab) else { return nil }
            item["id"] = tab.id
            return item
        }, "front": front ?? ""]
    }
    /// A tab whose file cannot be found any more is left out, and so is a material of an account not signed in now.
    static func restore(_ stored: [String: Any]?, actor: String?, resolve: ([String: Any]) -> URL?) -> NoteTabList {
        var list = NoteTabList()
        for item in stored?["tabs"] as? [[String: Any]] ?? [] {
            guard let id = item["id"] as? String else { continue }
            if let owner = item["actor"] as? String, let document = item["document"] as? String {
                let material = SharedMaterial(actor: owner, document: document, name: item["name"] as? String ?? "")
                if owner == actor, list.tab(for: material) == nil { list.tabs.append(NoteTab(id: id, material: material)) }
                continue
            }
            guard let url = resolve(item), list.tab(for: url) == nil else { continue }
            list.tabs.append(NoteTab(id: id, url: url.standardizedFileURL))
        }
        let front = stored?["front"] as? String
        list.front = list.tabs.contains { $0.id == front } ? front : list.tabs.last?.id
        return list
    }
}
