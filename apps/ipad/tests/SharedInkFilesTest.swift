import Foundation

/// The handwriting of a shared material as files: what is written comes back, in the order it was asked for, and nothing the page
/// names reaches another folder.
@main
@MainActor
struct SharedInkFilesTest {
    static func main() async throws {
        let base = FileManager.default.temporaryDirectory.appendingPathComponent("shared-ink-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: base) }
        let files = SharedInkFiles(folder: base.appendingPathComponent("material.ink/3", isDirectory: true))

        let none = try await files.names(), missing = try await files.read("stash.json")
        precondition(none.isEmpty && missing == nil, "nothing is kept before the first stroke")

        let commit = "000000000001-00000000-0000-4000-8000-000000000001.json"
        try await files.write("{\"線\":1}", as: commit)
        try await files.write("[]", as: "accepted-chunk-ink_a-b.json")
        try await files.write("{\"線\":2}", as: commit)
        let names = try await files.names().sorted(), text = try await files.read(commit)
        precondition(names == [commit, "accepted-chunk-ink_a-b.json"], "\(names)")
        precondition(text == "{\"線\":2}", "the last text replaces the one before it")

        // What a crash leaves behind while a file is replaced is not one of the texts.
        try Data("half".utf8).write(to: files.folder.appendingPathComponent(".dat.nosync0001"))
        let after = try await files.names().sorted()
        precondition(after == names, "\(after)")

        // Asked for one after another without waiting, as the page does: the last one stands.
        let tasks = (0..<200).map { step in Task { @MainActor in try await files.write(String(step), as: "pairs.json") } }
        for task in tasks { try await task.value }
        let last = try await files.read("pairs.json")
        precondition(last == "199", last ?? "nil")

        try await files.remove(commit)
        try await files.remove(commit)
        let removed = try await files.read(commit)
        precondition(removed == nil)

        // A folder in the place of a text cannot be read. It is not "none", so nobody takes the strokes for sent.
        try FileManager.default.createDirectory(at: files.folder.appendingPathComponent("stash.json"), withIntermediateDirectories: true)
        do { _ = try await files.read("stash.json"); preconditionFailure("read a folder") } catch {}

        for name in ["../x.json", "a/b.json", ".json", "x.txt", "", "x.json/..", "\(String(repeating: "a", count: 161)).json"] {
            precondition(!SharedInkFiles.safeName(name), name)
            do { try await files.write("x", as: name); preconditionFailure("wrote \(name)") }
            catch let failure as SharedFailure { precondition(failure.code == "INVALID_REQUEST") }
        }
        print("SharedInkFilesTest: ok")
    }
}
