import Foundation

/// The handwriting of one shared material on this iPad: what the server has not taken yet, and a copy of what it has for the time
/// without a connection. The page names each text and reads it back (`InkStore` of the page); each is a file of `folder`.
/// The shelf of materials (`shelfFiles`) is kept in the same way.
@MainActor
struct SharedInkFiles {
    let folder: URL
    /// Away from the main thread, one after another in the order they were asked for.
    private static let queue = DispatchQueue(label: "shared-ink", qos: .userInitiated)

    /// Names come from the page, so they are checked before they touch a path.
    nonisolated static func safeName(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z0-9_-]{1,160}\\.json$", options: .regularExpression) != nil
    }

    /// What is kept. A folder which cannot be read is not an empty one: strokes wait in it.
    func names() async throws -> [String] {
        try await run { [folder] in
            guard FileManager.default.fileExists(atPath: folder.path) else { return [] }
            return try FileManager.default.contentsOfDirectory(atPath: folder.path).filter(Self.safeName)
        }
    }
    func read(_ name: String) async throws -> String? {
        let file = try file(name)
        return try await run {
            guard FileManager.default.fileExists(atPath: file.path) else { return nil }
            return try String(contentsOf: file, encoding: .utf8)
        }
    }
    /// Written to a new file which then takes the old one's place: a crash leaves the old or the new, never half.
    func write(_ text: String, as name: String) async throws {
        let file = try file(name)
        try await run { [folder] in
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                    attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
            try Data(text.utf8).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        }
    }
    func remove(_ name: String) async throws {
        let file = try file(name)
        try await run {
            guard FileManager.default.fileExists(atPath: file.path) else { return }
            try FileManager.default.removeItem(at: file)
        }
    }

    private func file(_ name: String) throws -> URL {
        guard Self.safeName(name) else { throw SharedFailure("INVALID_REQUEST") }
        return folder.appendingPathComponent(name)
    }
    private func run<Value: Sendable>(_ work: @escaping @Sendable () throws -> Value) async throws -> Value {
        try await withCheckedThrowingContinuation { done in Self.queue.async { done.resume(with: Result(catching: work)) } }
    }
}
