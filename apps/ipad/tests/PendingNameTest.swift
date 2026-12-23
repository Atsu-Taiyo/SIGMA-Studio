import Foundation

@main struct PendingNameTest {
    static func main() throws {
        let files = FileManager.default, folder = files.temporaryDirectory.appendingPathComponent("pending-name-" + UUID().uuidString)
        let suite = "pending-name-test-" + UUID().uuidString, defaults = UserDefaults(suiteName: suite)!
        defer { try? files.removeItem(at: folder); defaults.removePersistentDomain(forName: suite) }
        let roots: [LastNote.Root: URL] = [.local: folder], maths = folder.appendingPathComponent("数学")
        try files.createDirectory(at: maths, withIntermediateDirectories: true)
        let note = maths.appendingPathComponent("積分.sigma")
        try Data(#"{"version":"2.1","docId":"doc_1"}"#.utf8).write(to: note)
        func take() -> String? { PendingName.take(in: roots, defaults: defaults).map { $0.url.lastPathComponent + " → " + $0.name } }
        func keep(_ name: String, _ url: URL, id: String? = nil) { PendingName.keep(name, for: url, id: id, in: roots, defaults: defaults) }

        precondition(take() == nil, "nothing was typed")
        for typed in ["積", "積分", "積分の", "積分の応用"] { keep(typed, note, id: "doc_1") }
        // The app went away here: another object reads the same store.
        precondition(PendingName.take(in: roots, defaults: UserDefaults(suiteName: suite)!)?.name == "積分の応用", "the last letters are there")
        precondition(take() == nil, "it is given once")

        keep("解析", maths)
        precondition(take() == "数学 → 解析", "a folder is found by its place")
        keep("  ", note)
        precondition(take() == nil, "an empty field changes nothing")
        keep("微分", note, id: "doc_2")
        precondition(take() == nil, "another note with the old name keeps it")
        keep("微分", note, id: "doc_1")
        PendingName.forget(defaults: defaults)
        precondition(take() == nil, "a name given when the dialog closed is not given again")
        keep("外", files.temporaryDirectory.appendingPathComponent("elsewhere.sigma"))
        precondition(take() == nil, "nothing is kept about files from outside the library")
        keep("微分", note)
        try files.removeItem(at: note)
        precondition(take() == nil, "a note which is gone")
        print("PendingName: ok")
    }
}
