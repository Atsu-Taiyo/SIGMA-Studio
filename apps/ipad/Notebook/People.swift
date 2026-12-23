import CryptoKit
import Foundation

/// Someone's picture: the one which the person chose, or their Google photo.
enum Picture: Codable, Hashable, Sendable {
    case chosen(person: String, version: Int)
    /// By a name which says nothing of where the photo is.
    case photo(String)

    /// The address which the page asks for (`collaborationAvatarSource`).
    init?(_ address: URL) {
        guard let parts = URLComponents(url: address, resolvingAgainstBaseURL: false), parts.host == "avatar" else { return nil }
        func value(_ name: String) -> String? { parts.queryItems?.first { $0.name == name }?.value }
        if let person = value("user"), SharedRoutes.safeName(person), let version = value("v").flatMap(Int.init), version > 0 {
            self = .chosen(person: person, version: version)
        } else if let name = value("url"), name.range(of: "^photo-[0-9a-f]{64}$", options: .regularExpression) != nil {
            self = .photo(name)
        } else { return nil }
    }
    fileprivate var file: String {
        switch self {
        case .chosen(let person, let version): "\(person)-\(version)"
        case .photo(let name): name
        }
    }
    /// Only the kinds which the service and Google have (`profiles.ts`), by what they begin with.
    static func type(of data: Data) -> String? {
        let head = [UInt8](data.prefix(12))
        if head.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return "image/png" }
        if head.starts(with: [0xFF, 0xD8, 0xFF]) { return "image/jpeg" }
        if head.starts(with: "GIF8".utf8) { return "image/gif" }
        return head.starts(with: "RIFF".utf8) && head.dropFirst(8).elementsEqual("WEBP".utf8) ? "image/webp" : nil
    }
}

/// The names and the pictures of the people who share, as the desktop app has them (`electron/collaboration/profiles.ts`). They are kept
/// on this iPad for the account which is signed in, so that they show without a connection, and go with it. The page names a picture:
/// it never learns the address of a photo.
@MainActor
final class People {
    /// What goes out: a route of the shared service with the sign-in of the account, or the address of a photo without it.
    enum Source: Equatable, Sendable { case service(String), photo(URL) }
    typealias Fetch = @MainActor (_ source: Source, _ account: String) async throws -> Data

    /// The person signed in, and the picture which is here already. The next one replaces it once it has arrived.
    private struct Me: Codable {
        var name: String?
        var googleName: String?
        var picture: Picture?
    }
    private let root: URL
    private let fetch: Fetch
    private let changed: @MainActor () -> Void
    private let files = FileManager.default
    private var account: String?
    private var me = Me()
    private var photos = [String: URL]()
    private var loading = [Picture: Task<Data?, Never>]()
    private var refreshing: Task<Void, Never>?

    init(root: URL, fetch: @escaping Fetch, changed: @escaping @MainActor () -> Void) {
        self.root = root
        self.fetch = fetch
        self.changed = changed
    }

    /// Who is signed in now. Nothing of another account stays.
    func open(_ account: String?) {
        self.account = account.flatMap { SharedRoutes.safeName($0) ? $0 : nil }
        refreshing?.cancel()
        refreshing = nil
        loading.values.forEach { $0.cancel() }
        loading = [:]
        photos = [:]
        for name in (try? files.contentsOfDirectory(atPath: root.path)) ?? [] where name != self.account {
            try? files.removeItem(at: root.appendingPathComponent(name))
        }
        me = place("me.json").flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode(Me.self, from: $0) } ?? Me()
    }
    private func place(_ name: String) -> URL? {
        account.map { root.appendingPathComponent($0, isDirectory: true).appendingPathComponent(name) }
    }
    private func keep(_ data: Data, as name: String) {
        guard let file = place(name) else { return }
        let folder = file.deletingLastPathComponent()
        try? files.createDirectory(at: folder, withIntermediateDirectories: true)
        try? data.write(to: file, options: .atomic)
        // Those of people who have changed theirs, or whom nobody has met for long.
        let kept = (try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        guard kept.count > 200 else { return }
        func age(_ file: URL) -> Date { (try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast }
        for old in kept.sorted(by: { age($0) < age($1) }).prefix(kept.count - 150) where old.lastPathComponent != "me.json" { try? files.removeItem(at: old) }
    }

    /// What the page knows of the person signed in, beside the id and the email.
    var page: [String: Any] {
        var page = [String: Any]()
        page["displayName"] = me.name ?? me.googleName
        if me.name != nil { page["providerDisplayName"] = me.googleName }
        guard let picture = me.picture, place(picture.file).map({ files.fileExists(atPath: $0.path) }) == true else { return page }
        switch picture {
        case .chosen(_, let version): page["avatarVersion"] = version
        case .photo(let name): page["avatarUrl"] = name
        }
        return page
    }

    /// The picture, from this iPad or from where it is.
    func data(for picture: Picture) async -> Data? {
        guard let account, let file = place(picture.file) else { return nil }
        if let data = try? Data(contentsOf: file) { return data }
        if let task = loading[picture] { return await task.value }
        let source: Source
        switch picture {
        case .chosen(let person, _): source = .service("/profiles/\(person)/avatar")
        case .photo(let name):
            guard let photo = photos[name] else { return nil }
            source = .photo(photo)
        }
        let task = Task { () -> Data? in
            guard let data = try? await fetch(source, account), data.count <= 2 * 1024 * 1024, Picture.type(of: data) != nil,
                  !Task.isCancelled, account == self.account else { return nil }
            keep(data, as: picture.file)
            return data
        }
        loading[picture] = task
        let data = await task.value
        if account == self.account { loading[picture] = nil }
        return data
    }

    /// Asks for the name and the picture of the person signed in again. The page hears of them once they are here.
    func refresh() {
        guard let account, refreshing == nil else { return }
        refreshing = Task {
            if let answer = try? await fetch(.service("/profile"), account), !Task.isCancelled { await learn(answer) }
            if !Task.isCancelled { refreshing = nil }
        }
    }
    /// The service's answer to what the page asked or changed. What was asked before it is older.
    func take(_ answer: Data) async {
        refreshing?.cancel()
        refreshing = nil
        await learn(answer)
    }
    private func learn(_ answer: Data) async {
        guard let account, let value = try? JSONSerialization.jsonObject(with: answer), let row = named(value) as? [String: Any],
              (row["userId"] as? String)?.lowercased() == account.lowercased() else { return }
        func text(_ key: String, _ length: Int) -> String? {
            let text = (row[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return text.isEmpty ? nil : String(text.prefix(length))
        }
        let before = page as NSDictionary, version = (row["avatarVersion"] as? NSNumber)?.intValue ?? 0
        me.name = text("displayName", 60)
        me.googleName = text("providerDisplayName", 120)
        let next = version > 0 ? Picture.chosen(person: account, version: version) : (row["providerAvatarUrl"] as? String).map(Picture.photo)
        if let next {
            let here = await data(for: next) != nil
            guard account == self.account else { return }
            if here { me.picture = next }
        } else { me.picture = nil }
        if let kept = try? JSONEncoder().encode(me) { keep(kept, as: "me.json") }
        if before != page as NSDictionary { changed() }
    }

    /// An answer or a message of the service for the page. In place of the address of a photo, it has the name of the photo.
    func forPage(_ text: String) -> String {
        // Most messages of a page which is being written have none and can be large: `String.contains` takes 40 ms for 1 MB, this less than one.
        let bytes = Data(text.utf8)
        guard bytes.range(of: Data("vatarUrl\"".utf8)) != nil, let value = try? JSONSerialization.jsonObject(with: bytes),
              let data = try? JSONSerialization.data(withJSONObject: named(value)) else { return text }
        return String(decoding: data, as: UTF8.self)
    }
    private func named(_ value: Any) -> Any {
        if let list = value as? [Any] { return list.map(named) }
        guard let fields = value as? [String: Any] else { return value }
        var next = fields.mapValues(named)
        for key in ["avatarUrl", "providerAvatarUrl"] where fields[key] != nil { next[key] = photo(fields[key]) }
        return next
    }
    /// Google's own host for photos only, as on the desktop (`sanitizeGoogleAvatarUrl`).
    private func photo(_ value: Any?) -> String? {
        guard let text = value as? String, let url = URL(string: text), url.scheme == "https", url.user == nil, url.password == nil,
              let host = url.host()?.lowercased(), host == "googleusercontent.com" || host.hasSuffix(".googleusercontent.com") else { return nil }
        let name = "photo-" + SHA256.hash(data: Data(url.absoluteString.utf8)).map { String(format: "%02x", $0) }.joined()
        photos[name] = url
        return name
    }
}
