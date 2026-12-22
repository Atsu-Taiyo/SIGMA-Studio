import Foundation

/// A note which is open in a tab, by the place of its file.
struct NoteTab: Equatable {
    let id: String
    var url: URL
}

/// The notes open in tabs, in their order, and the one in front. Only the place of each file is kept here: which
/// notes have a screen and an open file is decided by the controller (the one in front and the one shown before it).
struct NoteTabList: Equatable {
    private(set) var tabs: [NoteTab] = []
    private(set) var front: String?

    private static func same(_ a: URL, _ b: URL) -> Bool { a.standardizedFileURL.path == b.standardizedFileURL.path }
    private static func under(_ url: URL, _ item: URL) -> Bool {
        let path = url.standardizedFileURL.path, place = item.standardizedFileURL.path
        return path == place || path.hasPrefix(place + "/")
    }

    func tab(_ id: String) -> NoteTab? { tabs.first { $0.id == id } }
    func tab(for url: URL) -> NoteTab? { tabs.first { Self.same($0.url, url) } }
    var frontTab: NoteTab? { front.flatMap(tab) }

    /// The note comes to the front: in its own tab if it has one, otherwise in a new tab next to the one in front.
    @discardableResult
    mutating func show(_ url: URL, id: String = UUID().uuidString) -> NoteTab {
        if let known = tab(for: url) { front = known.id; return known }
        let tab = NoteTab(id: id, url: url.standardizedFileURL)
        let at = front.flatMap { id in tabs.firstIndex { $0.id == id } }.map { $0 + 1 } ?? tabs.count
        tabs.insert(tab, at: at)
        front = tab.id
        return tab
    }

    /// The tab which comes to the front when this one closes: the next one, or else the one before.
    func neighbor(of id: String) -> NoteTab? {
        guard let at = tabs.firstIndex(where: { $0.id == id }) else { return nil }
        return at + 1 < tabs.count ? tabs[at + 1] : at > 0 ? tabs[at - 1] : nil
    }

    /// Takes the tab away. The one in front stays in front; when it was this one, none is until another is shown.
    mutating func close(_ id: String) {
        tabs.removeAll { $0.id == id }
        if front == id { front = nil }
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
        for i in tabs.indices where Self.under(tabs[i].url, old) {
            let rest = tabs[i].url.standardizedFileURL.path.dropFirst(place.count)
            tabs[i].url = URL(fileURLWithPath: new.standardizedFileURL.path + rest)
        }
    }

    /// A file or a folder was deleted: the tabs of the notes in it close. Returns what was closed.
    @discardableResult
    mutating func remove(under item: URL) -> [NoteTab] {
        let gone = tabs.filter { Self.under($0.url, item) }
        for tab in gone { close(tab.id) }
        return gone
    }

    // MARK: Kept between launches

    /// The tabs as they are kept: their ids and the bookmarks of their files.
    func stored(bookmark: (URL) -> Data?) -> [String: Any] {
        ["tabs": tabs.compactMap { tab in bookmark(tab.url).map { ["id": tab.id, "bookmark": $0] as [String: Any] } },
         "front": front ?? ""]
    }
    /// A tab whose file cannot be found any more is left out.
    static func restore(_ stored: [String: Any]?, resolve: (Data) -> URL?) -> NoteTabList {
        var list = NoteTabList()
        for item in stored?["tabs"] as? [[String: Any]] ?? [] {
            guard let id = item["id"] as? String, let data = item["bookmark"] as? Data, let url = resolve(data),
                  list.tab(for: url) == nil else { continue }
            list.tabs.append(NoteTab(id: id, url: url.standardizedFileURL))
        }
        let front = stored?["front"] as? String
        list.front = list.tabs.contains { $0.id == front } ? front : list.tabs.last?.id
        return list
    }
}
