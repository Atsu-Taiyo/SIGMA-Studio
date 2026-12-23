import Foundation

/// A note goes from the library once it is shared, but only the one which was read, and only while it holds nothing more.
@main
enum NoteHandoverTest {
    static func main() throws {
        let home = URL(fileURLWithPath: "/private/tmp/note-handover"), roots: [LastNote.Root: URL] = [.local: home]
        let url = home.appendingPathComponent("数学/微分.sigma"), note = Data("{\"docId\":\"doc_1\",\"content\":[]}".utf8)
        let read = NoteHandover(url, holding: note, waiting: ["{\"id\":\"a\"}", "{\"id\":\"b\"}"], in: roots)!
        precondition(read.place.path == "数学/微分.sigma" && read.place.id == "doc_1")

        // The page keeps it as a text, also over a restart of the app.
        let kept = NoteHandover(text: read.text)!
        precondition(kept.place == read.place)
        precondition(kept.covers(note, waiting: ["{\"id\":\"b\"}", "{\"id\":\"a\"}"]))
        // A save has taken some of the strokes in since: they wait no more.
        precondition(kept.covers(note, waiting: ["{\"id\":\"b\"}"]) && kept.covers(note, waiting: []))
        // One more stroke, one which was changed, or another content.
        precondition(!kept.covers(note, waiting: ["{\"id\":\"c\"}"]))
        precondition(!kept.covers(note, waiting: ["{\"id\":\"a\",\"w\":2}"]))
        precondition(!kept.covers(Data("{\"docId\":\"doc_1\",\"content\":[1]}".utf8), waiting: []))

        // A file from outside the library is not one to share, and a text of something else is none.
        precondition(NoteHandover(URL(fileURLWithPath: "/private/tmp/elsewhere.sigma"), holding: note, waiting: [], in: roots) == nil)
        precondition(NoteHandover(text: "") == nil && NoteHandover(text: "{\"file\":\"x\"}") == nil)
        print("NoteHandoverTest: ok")
    }
}
