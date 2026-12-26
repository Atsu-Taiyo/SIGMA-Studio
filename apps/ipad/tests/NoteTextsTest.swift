import Foundation

/// The words of the notes as the app keeps them, read by the script which is in the app: `build-web.mjs` makes it.
@main
enum NoteTextsTest {
    static func main() async throws {
        precondition(CommandLine.arguments.count == 2, "Usage: note-texts apps/ipad/Web/note-text.js")
        let script = URL(fileURLWithPath: CommandLine.arguments[1]), files = FileManager.default
        let root = files.temporaryDirectory.appendingPathComponent("note-texts-" + UUID().uuidString)
        let notes = root.appendingPathComponent("Notes"), cache = root.appendingPathComponent("Caches/NoteTexts")
        try files.createDirectory(at: notes, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: root) }

        let picture = "data:image/png;base64," + String(repeating: "QUJD", count: 5000)
        func note(_ words: String) throws -> Data {
            let line: [String: Any] = ["type": "paragraph", "id": "p", "children": [["type": "text", "text": words], ["type": "mathInline", "id": "m", "tex": "\\frac{1}{6}"]]]
            return try JSONSerialization.data(withJSONObject: ["docId": "doc_1", "version": "2.1", "metadata": ["title": "題名"], "content": [line],
                "ink": ["chunks": [["id": "c", "strokes": "筆跡"]]], "assets": [picture, "\"data:" + words, picture]], options: .withoutEscapingSlashes)
        }
        // The bytes of a picture go before the note is read. Every other word stays, also one which begins as a picture does.
        let whole = try note("data:image/png;base64,ではない"), lean = NoteTexts.lean(whole)
        let read = try JSONSerialization.jsonObject(with: lean) as? [String: Any]
        precondition(lean.count < 1000 && whole.count > 40000)
        precondition(read?["assets"] as? [String] == ["data:", "\"data:data:image/png;base64,ではない", "data:"])
        precondition(NoteTexts.lean(Data()).isEmpty && NoteTexts.lean(Data("\"data:image/png;base64,AA".utf8)) == Data("\"data:image/png;base64,AA".utf8))

        let file = notes.appendingPathComponent("確率.sigma"), key = "local:数学/確率.sigma", name = NoteCache.name(for: key)
        try note("サイコロ").write(to: file)
        var texts = NoteTexts(folder: cache, script: script)
        let first = await texts.text(of: file, key: key, modified: 1)
        precondition(first == "doc_1\nサイコロ \\frac{1}{6}")
        // A note which has not changed is not read again, also after the app has started again.
        let same = try note("書き換え")
        try same.write(to: file)
        texts = NoteTexts(folder: cache, script: script)
        let again = await texts.text(of: file, key: key, modified: 1), kept = await texts.kept([name, "../\(name)"])
        precondition(again == first && kept == [name: .init(modified: 1, read: first!)])
        let changed = await texts.text(of: file, key: key, modified: 2.5), now = await texts.kept([name])[name]
        precondition(changed == "doc_1\n書き換え \\frac{1}{6}" && now == .init(modified: 2.5, read: changed!))
        // One which is open is read as it is on the screen, and that is not kept in the place of its file.
        let open = try await texts.text(in: note("いま書いた語")), still = await texts.kept([name])[name]
        precondition(open == "doc_1\nいま書いた語 \\frac{1}{6}" && still == now)

        // A damaged file has no words, and is not tried again and again. One which is gone has no answer.
        try Data("{\"docId\":".utf8).write(to: file)
        let damaged = await texts.text(of: file, key: "local:壊れた.sigma", modified: 1)
        let gone = await texts.text(of: notes.appendingPathComponent("無い.sigma"), key: "local:無い.sigma", modified: 1)
        precondition(damaged == "\n" && gone == nil)

        // What goes out of the library goes from here too: with its folder, and with whatever else a search does not see any more.
        try same.write(to: file)
        let keys = ["local:数学/一.sigma", "local:数学/式/二.sigma", "local:数学2/三.sigma", "local:四.sigma"], names = keys.map(NoteCache.name)
        for key in keys { _ = await texts.text(of: file, key: key, modified: 1) }
        await texts.forget("local:数学")
        var left = await Set(texts.kept(names + [name]).keys)
        precondition(left == Set(names[2...]))
        await texts.keep(only: [names[3]])
        left = await Set(texts.kept(names).keys)
        precondition(left == [names[3]])

        // Another version of the script reads everything again. The notes themselves have nothing of all this.
        let next = root.appendingPathComponent("next.js")
        try Data("function noteText() { return 'x\\ny' }".utf8).write(to: next)
        let other = NoteTexts(folder: cache, script: next)
        let none = await other.kept(names), new = await other.text(of: file, key: keys[3], modified: 1)
        let caches = try files.contentsOfDirectory(atPath: cache.path), untouched = try files.contentsOfDirectory(atPath: notes.path), bytes = try Data(contentsOf: file)
        precondition(none.isEmpty && new == "x\ny" && caches.count == 1)
        precondition(untouched.map(\.precomposedStringWithCanonicalMapping) == ["確率.sigma"] && bytes == same)
        print("Note texts passed")
    }
}
