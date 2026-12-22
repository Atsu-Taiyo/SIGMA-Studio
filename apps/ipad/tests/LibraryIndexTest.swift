import Foundation

@main
enum LibraryIndexTest {
    static func main() throws {
        let files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent("library-" + UUID().uuidString)
        let local = root.appendingPathComponent("Local"), chosen = root.appendingPathComponent("Cloud")
        let nested = local.appendingPathComponent("数学")
        for folder in [nested, chosen, local.appendingPathComponent(".hidden")] {
            try files.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        defer { try? files.removeItem(at: root) }
        let first = nested.appendingPathComponent("演習.sigma"), second = chosen.appendingPathComponent("微分.sigmadoc")
        let outside = root.appendingPathComponent("別の場所.sigma")
        for file in [first, second, outside, local.appendingPathComponent("直下.sigma"), nested.appendingPathComponent("画像.png"),
                     local.appendingPathComponent(".hidden/非表示.sigma")] {
            try Data().write(to: file)
        }
        try files.createSymbolicLink(at: nested.appendingPathComponent("リンク.sigma"), withDestinationURL: outside)
        try files.createSymbolicLink(at: nested.appendingPathComponent("戻る"), withDestinationURL: local)
        let key = LibraryIndex.key(first, local: local)
        precondition(key == "local:数学/演習.sigma")
        let visits = [key: 2.0, outside.path: 3.0, "local:数学/リンク.sigma": 4.0]
        let recent = LibraryIndex.lookup(local: local, chosen: chosen, recent: visits, search: false, excluding: local)
        precondition(recent.map { $0.entry.name } == ["演習"])
        precondition(recent.first?.location == "このiPad内 / 数学")
        let all = LibraryIndex.lookup(local: local, chosen: chosen, recent: visits, search: true, excluding: local)
        precondition(all.map { $0.entry.name }.sorted() == ["微分","演習"].sorted())
        let overlap = LibraryIndex.lookup(local: local, chosen: nested, recent: [:], search: true, excluding: local)
        precondition(overlap.map { $0.entry.name } == ["演習"])
        let suite = "library-test-" + UUID().uuidString, store = UserDefaults(suiteName: suite)!
        defer { store.removePersistentDomain(forName: suite) }
        RecentNotes.opened(key, defaults: store)
        RecentNotes.opened("doc", actor: "one", defaults: store)
        let date = RecentNotes.read(defaults: store)[key]
        precondition(date != nil && RecentNotes.read(actor: "two", defaults: store).isEmpty)
        RecentNotes.move("local:数学", to: "local:数学2", defaults: store)
        precondition(RecentNotes.read(defaults: store)["local:数学2/演習.sigma"] == date)
        RecentNotes.move("local:数学2", to: nil, defaults: store)
        precondition(RecentNotes.read(defaults: store).isEmpty && RecentNotes.read(actor: "one", defaults: store)["doc"] != nil)
        // One place has two paths on an iPad, with and without /private. The place itself is no folder of its own path.
        let real = URL(fileURLWithPath: "/private/tmp/" + UUID().uuidString), short = URL(fileURLWithPath: String(real.path.dropFirst("/private".count)))
        try files.createDirectory(at: real.appendingPathComponent("数学/微分"), withIntermediateDirectories: true)
        defer { try? files.removeItem(at: real) }
        for (one, other) in [(real, short), (short, real), (short, short)] {
            precondition(LibraryIndex.trail(to: one, from: other).isEmpty)
            precondition(LibraryIndex.trail(to: one.appendingPathComponent("数学/微分"), from: other).map(\.lastPathComponent) == ["数学", "微分"])
        }
        print("Library index passed")
    }
}
