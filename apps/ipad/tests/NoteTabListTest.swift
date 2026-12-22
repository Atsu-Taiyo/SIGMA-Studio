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
        check(list.tabs.map(\.id) == ["a", "b"] && list.front == "b", "a new note opens next to the one in front")
        list.show(a)
        check(list.tabs.count == 2 && list.front == "a", "a note which is open comes to the front in its own tab")
        list.show(c, id: "c")
        check(list.tabs.map(\.id) == ["a", "c", "b"], "the new tab goes right of the one in front")
        check(list.neighbor(of: "c")?.id == "b" && list.neighbor(of: "b")?.id == "c", "the next tab, or else the one before")
        list.order(["b", "a"])
        check(list.tabs.map(\.id) == ["b", "a", "c"], "pulled tabs keep the new order, others follow")
        list.moved(from: root.appendingPathComponent("math"), to: root.appendingPathComponent("数学"))
        check(list.tab("b")?.url.path == "/notes/数学/b.sigma", "a tab follows its folder when that is renamed")
        list.moved(from: a, to: root.appendingPathComponent("a2.sigma"))
        check(list.tab("a")?.url.lastPathComponent == "a2.sigma" && list.tab("c")?.url == c, "only the renamed note changes")
        let gone = list.remove(under: root.appendingPathComponent("数学"))
        check(gone.map(\.id) == ["b"] && list.tabs.map(\.id) == ["a", "c"], "deleting a folder closes the tabs in it")
        list.show(c)
        list.close("c")
        check(list.front == nil && list.tabs.map(\.id) == ["a"], "closing the tab in front leaves none in front")
        // Kept between launches; a file which is gone is left out.
        list.show(b, id: "b2")
        let stored = list.stored { Data($0.path.utf8) }
        let back = NoteTabList.restore(stored) { data in
            let path = String(decoding: data, as: UTF8.self)
            return path.hasSuffix("b.sigma") ? nil : URL(fileURLWithPath: path)
        }
        check(back.tabs.map(\.id) == ["a"] && back.front == "a", "a missing file loses its tab, and another comes to the front")
        _ = (ta, tb)
        print("NoteTabList: ok")
    }
}
