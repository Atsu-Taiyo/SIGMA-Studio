import Foundation

@main
enum CoverCacheTest {
    @MainActor static func main() throws {
        let files = FileManager.default
        let folder = files.temporaryDirectory.appendingPathComponent("covers-" + UUID().uuidString)
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: folder) }
        let old = folder.appendingPathComponent("old.jpg")
        try Data([1]).write(to: old)
        let cache = CoverCache(folder: folder, limit: 12)
        precondition(!files.fileExists(atPath: old.path))
        let a = "local:数学/微分", b = "local:積分", c = "local:数列"
        func name(_ key: String) -> String { CoverCache.name(for: key, id: key, page: "page-a") }
        let bytes = Data(repeating: 1, count: 6)
        cache.store(bytes, name: name(a), for: a, modified: 1)
        let first = URL(string: cache.address(for: a, modified: 1)!)!
        precondition(cache.address(for: a, modified: 2) == nil)
        precondition(cache.reuse(name(a), for: a, modified: 2))
        precondition(cache.address(for: a, modified: 2) == first.absoluteString)
        precondition(!cache.reuse(CoverCache.name(for: a, id: a, page: "page-b"), for: a, modified: 2))
        cache.store(bytes, name: name(b), for: b)
        precondition(cache.file(at: first) != nil)
        cache.store(bytes, name: name(c), for: c)
        precondition(cache.address(for: b) == nil && cache.address(for: a) != nil)
        cache.move("local:数学", to: "local:演習")
        precondition(cache.address(for: "local:演習/微分") == first.absoluteString)
        cache.remove("local:演習")
        precondition(cache.file(at: first) == nil)
        precondition(!files.fileExists(atPath: folder.appendingPathComponent(first.lastPathComponent).path))
        let shared = CoverCache.sharedKey(actor: "one", id: "doc")
        cache.store(bytes, name: name(shared), for: shared)
        let link = URL(string: cache.address(for: shared)!)!
        let restored = CoverCache(folder: folder, limit: 12)
        precondition(restored.file(at: link) != nil)
        restored.retainShared(actor: "one", ids: [])
        precondition(restored.file(at: link) == nil && !restored.canStoreShared(shared))
        restored.store(bytes, name: name(shared), for: shared)
        restored.retainShared(actor: "two")
        precondition(restored.file(at: link) == nil)
        restored.store(bytes, name: name(shared), for: shared)
        restored.retainShared(actor: nil)
        precondition(restored.file(at: link) == nil && restored.address(for: c) != nil)
        print("Cover cache passed")
    }
}
