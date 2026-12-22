import Foundation

/// The order of tabs, which one comes to the front, and how tabs follow their files.
/// `xcrun swiftc apps/ipad/Notebook/NoteTabList.swift apps/ipad/tests/NoteTabListTest.swift -o tmp/ipad/check-tabs && tmp/ipad/check-tabs`
@main
struct NoteTabListTest {
    static func check(_ ok: Bool, _ what: String, line: Int = #line) {
        if !ok { print("FAIL \(line): \(what)"); exit(1) }
    }
    static func main() {
        let root = URL(fileURLWithPath: "/notes")
        let a = root.appendingPathComponent("a.sigma"), b = root.appendingPathComponent("math/b.sigma"), c = root.appendingPathComponent("c.sigma")
        var list = NoteTabList()
        let ta = list.show(a, id: "a"), tb = list.show(b, id: "b")
        check(list.tabs.map(\.id) == ["a", "b"] && list.front == "b", "a new note opens at the end of the row")
        list.show(a)
        check(list.tabs.count == 2 && list.front == "a", "a note which is open comes to the front in its own tab")
        list.show(c, id: "c")
        check(list.tabs.map(\.id) == ["a", "b", "c"], "the new tab goes to the end, as on the desktop app")
        check(list.neighbor(of: "b")?.id == "a" && list.neighbor(of: "a")?.id == "b", "the tab before, or else the next")
        list.order(["b", "a"])
        check(list.tabs.map(\.id) == ["b", "a", "c"], "pulled tabs keep the new order, others follow")
        list.moved(from: root.appendingPathComponent("math"), to: root.appendingPathComponent("数学"))
        check(list.tab("b")?.url?.path == "/notes/数学/b.sigma", "a tab follows its folder when that is renamed")
        list.moved(from: a, to: root.appendingPathComponent("a2.sigma"))
        check(list.tab("a")?.url?.lastPathComponent == "a2.sigma" && list.tab("c")?.url == c, "only the renamed note changes")
        let gone = list.remove(under: root.appendingPathComponent("数学"))
        check(gone.map(\.id) == ["b"] && list.tabs.map(\.id) == ["a", "c"], "deleting a folder closes the tabs in it")
        list.show(c)
        list.close("c")
        check(list.front == nil && list.tabs.map(\.id) == ["a"], "closing the tab in front leaves none in front")
        // Kept between launches; a file which is gone is left out.
        list.show(b, id: "b2")
        let place = { (tab: NoteTab) -> [String: Any]? in tab.url.map { ["path": $0.path] } }
        let stored = list.stored(place: place)
        let back = NoteTabList.restore(stored, actor: nil) { item in
            let path = item["path"] as! String
            return path.hasSuffix("b.sigma") ? nil : URL(fileURLWithPath: path)
        }
        check(back.tabs.map(\.id) == ["a"] && back.front == "a", "a missing file loses its tab, and another comes to the front")
        // Shared materials sit in the same row, one tab per material of an account.
        var mixed = NoteTabList()
        mixed.show(a, id: "a")
        let m = SharedMaterial(actor: "alice", document: "d1", name: "極限")
        mixed.show(m, id: "m")
        mixed.show(SharedMaterial(actor: "alice", document: "d1", name: "極限（改）"))
        check(mixed.tabs.map(\.id) == ["a", "m"] && mixed.front == "m" && mixed.tab("m")?.material?.name == "極限（改）",
              "the same material comes back to its tab, under its name of now")
        mixed.show(SharedMaterial(actor: "bob", document: "d1", name: "極限"), id: "n")
        check(mixed.tabs.count == 3, "another account's copy of a material is another tab")
        let kept = mixed.stored(place: place)
        let again = NoteTabList.restore(kept, actor: "alice") { URL(fileURLWithPath: $0["path"] as! String) }
        check(again.tabs.map(\.id) == ["a", "m"] && again.tab("m")?.material == SharedMaterial(actor: "alice", document: "d1", name: "極限（改）"),
              "after a launch, only the materials of the account signed in come back")
        check(again.front == "m", "a material in front stays in front")
        let dropped = mixed.keepMaterials(of: nil)
        check(dropped.map(\.id) == ["m", "n"] && mixed.tabs.map(\.id) == ["a"] && mixed.front == nil, "signing out takes every material's tab away")
        mixed.moved(from: root, to: URL(fileURLWithPath: "/other"))
        check(mixed.tab("a")?.url?.path == "/other/a.sigma", "notes still follow their files")
        _ = (ta, tb)
        print("NoteTabList: ok")
    }
}
