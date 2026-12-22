import Foundation

@main
enum LastNoteTest {
    static func main() throws {
        let files = FileManager.default
        let home = files.temporaryDirectory.appendingPathComponent("last-note-" + UUID().uuidString)
        let local = home.appendingPathComponent("Documents"), cloud = home.appendingPathComponent("Cloud/Notes")
        for folder in [local.appendingPathComponent("数学"), cloud] { try files.createDirectory(at: folder, withIntermediateDirectories: true) }
        defer { try? files.removeItem(at: home) }
        func note(_ id: String?) -> Data { Data((id.map { "{\"version\":\"2.1\",\"docId\":\"\($0)\",\"content\":[]}" } ?? "{\"version\":\"2.1\"}").utf8) }
        func write(_ id: String?, _ url: URL) throws { try note(id).write(to: url, options: .atomic) }
        let roots: [LastNote.Root: URL] = [.local: local, .chosen: cloud]
        func same(_ a: URL?, _ b: URL) -> Bool { a?.resolvingSymlinksInPath().path == b.resolvingSymlinksInPath().path }

        // The identifier is read from the beginning of the note, as it is written.
        precondition(LastNote.identifier(in: note("doc_a")) == "doc_a")
        precondition(LastNote.identifier(in: Data("{ \"docId\" : \"doc b\" }".utf8)) == "doc b")
        precondition(LastNote.identifier(in: note(nil)) == nil)
        precondition(LastNote.identifier(in: Data(repeating: 0xFF, count: 9000)) == nil)
        // The head is cut in the middle of a letter of three bytes.
        precondition(LastNote.identifier(in: Data(("{\"docId\":\"doc_c\",\"t\":\"" + String(repeating: "あ", count: 3000)).utf8)) == "doc_c")

        // By its place, also after it was saved again as a new file.
        let first = local.appendingPathComponent("数学/微分.sigma")
        try write("doc_1", first)
        let last = LastNote(first, id: "doc_1", in: roots)!
        precondition(last.root == .local && last.path == "数学/微分.sigma")
        try write("doc_1", first)
        precondition(same(last.here(in: roots), first))
        let kept = try JSONDecoder().decode(LastNote.self, from: JSONEncoder().encode(last))
        precondition(kept == last)

        // The folder of the app has another path after an update.
        let moved = home.appendingPathComponent("Documents after an update")
        try files.moveItem(at: local, to: moved)
        precondition(last.here(in: roots) == nil)
        precondition(same(last.here(in: [.local: moved]), moved.appendingPathComponent("数学/微分.sigma")))
        try files.moveItem(at: moved, to: local)

        // Renamed in Files, or the app ended between the move and remembering it: found by its identifier.
        let renamed = local.appendingPathComponent("積分.sigma")
        try files.moveItem(at: first, to: renamed)
        precondition(last.here(in: roots) == nil && same(last.elsewhere(in: roots), renamed))
        // Another note has taken its old name.
        try write("doc_2", first)
        precondition(last.here(in: roots) == nil && same(last.elsewhere(in: roots), renamed))
        // Of two copies, the one written last. One in the chosen folder counts too.
        let copy = cloud.appendingPathComponent("積分.sigma")
        try write("doc_1", copy)
        try files.setAttributes([.modificationDate: Date(timeIntervalSinceNow: 60)], ofItemAtPath: copy.path)
        precondition(same(last.elsewhere(in: roots), copy))
        // Deleted: nothing else is opened instead.
        for url in [renamed, copy] { try files.removeItem(at: url) }
        precondition(last.here(in: roots) == nil && last.elsewhere(in: roots) == nil)

        // A note without an identifier is known by its place only.
        let plain = cloud.appendingPathComponent("古いノート.sigma")
        try write(nil, plain)
        let old = LastNote(plain, id: nil, in: roots)!
        precondition(old.root == .chosen && same(old.here(in: roots), plain))
        try files.removeItem(at: plain)
        precondition(old.here(in: roots) == nil && old.elsewhere(in: roots) == nil)
        // The chosen folder cannot be reached now.
        precondition(LastNote(cloud.appendingPathComponent("a.sigma"), id: nil, in: roots)!.here(in: [.local: local]) == nil)

        // From outside the library. A folder whose name begins the same is outside.
        precondition(LastNote(home.appendingPathComponent("Downloads/a.sigma"), id: "x", in: roots) == nil)
        precondition(LastNote(home.appendingPathComponent("Documents 2/a.sigma"), id: "x", in: roots) == nil)
        print("last note: ok")
    }
}
