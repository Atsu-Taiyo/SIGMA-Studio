import Foundation

struct FontSource {
    let base: URL
    let key: Data
    let version: String

    init?(bundle: Bundle = .main) {
        guard let address = bundle.object(forInfoDictionaryKey: "SigmaFontCatalog") as? String,
              let url = URL(string: address), url.scheme == "https", url.host != nil,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              url.absoluteString.hasSuffix("/catalog"),
              let raw = bundle.object(forInfoDictionaryKey: "SigmaFontPublicKey") as? String,
              let bytes = Data(base64Encoded: raw), bytes.count == 32,
              let version = bundle.object(forInfoDictionaryKey: "SigmaFontCompatibility") as? String,
              version.isPackageVersion else { return nil }
        base = url.deletingLastPathComponent()
        key = bytes
        self.version = version
    }
}

struct InstalledFont: Codable {
    var id, name, hash, format: String
    var enabled: Bool
}

struct FontListing: Encodable {
    struct Row: Encodable {
        var id, name: String
        var enabled: Bool
        var version: String?
        var update: Bool = false
        var repair: Bool = false
        var installed: Bool = true
    }
    var rows = [Row]()
    var fonts = [InstalledFont]()
    var failed = false
}

/// Files are addressed by content. Replacing the index is the only commit point, including for updates.
actor FontLibrary {
    typealias Fetch = @Sendable (String, Int) async throws -> Data
    struct Package: Codable { let envelope: Data; var enabled: Bool }
    struct Index: Codable {
        var local = [InstalledFont]()
        var packages = [String: Package]()
        var sequence = 0
    }
    let directory: URL
    let key: Data?
    let version: String
    private var busy = false
    private var indexURL: URL { directory.appendingPathComponent("index.json") }

    init(directory: URL, key: Data?, version: String) {
        self.directory = directory
        self.key = key
        self.version = version
    }

    private func read() throws -> Index {
        if !FileManager.default.fileExists(atPath: indexURL.path) { return Index() }
        let state = try JSONDecoder().decode(Index.self, from: Data(contentsOf: indexURL))
        guard state.local.allSatisfy({ $0.id.isCustomFontID && $0.hash.isFontHash &&
            ["ttf","otf","woff","woff2"].contains($0.format) }) else { throw FontFailure.invalid }
        return state
    }

    private func file(_ hash: String) throws -> URL {
        guard hash.isFontHash else { throw FontFailure.invalid }
        return directory.appendingPathComponent(hash)
    }

    func bytes(_ hash: String) throws -> Data {
        let data = try Data(contentsOf: file(hash))
        guard FontAsset.hash(data) == hash else { throw FontFailure.invalid }
        return data
    }

    private func package(_ item: Package, _ id: String) throws -> FontPackage {
        guard let key, let plugin = try FontCatalog.verify(item.envelope, key: key, minimum: 1).plugins.first(where: { $0.id == id }),
              version.compare(plugin.minAppVersion, options: .numeric) != .orderedAscending else { throw FontFailure.invalid }
        return plugin
    }

    private func prune(_ state: Index) throws {
        var keep = Set(state.local.map(\.hash))
        for (id, item) in state.packages {
            keep.formUnion(try package(item, id).fonts.map(\.sha256))
        }
        for hash in try FileManager.default.contentsOfDirectory(atPath: directory.path) where hash.isFontHash && !keep.contains(hash) {
            try FileManager.default.removeItem(at: file(hash))
        }
    }

    private func access(_ fetch: Fetch, _ actor: String) async throws -> Set<String> {
        try FontGrant.read(await fetch("access", 1024*1024), actor: actor)
    }

    func perform(_ action: String, id: String, name: String, encoded: String, actor: String, fetch: Fetch?) async throws -> FontListing {
        guard !busy else { throw FontFailure.busy }
        busy = true
        defer { busy = false }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var folder = directory
        var options = URLResourceValues()
        options.isExcludedFromBackup = true
        try folder.setResourceValues(options)
        var state = try read()
        let original = state
        var committed = false
        defer { if !committed { try? prune(original) } }
        let local = state.local.firstIndex { $0.id == id }
        if action == "add" {
            let format = (name as NSString).pathExtension.lowercased()
            guard ["ttf","otf","woff","woff2"].contains(format), name.utf16.count <= 255,
                  id.isEmpty || id.isCustomFontID, encoded.count < 90_000_000,
                  let data = Data(base64Encoded: encoded), (13...64*1024*1024).contains(data.count) else { throw FontFailure.invalid }
            let hash = FontAsset.hash(data)
            try data.write(to: file(hash), options: .atomic)
            let newID = id.isEmpty ? "font_" + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "").prefix(16) : id
            let font = InstalledFont(id: newID, name: (name as NSString).deletingPathExtension,
                                     hash: hash, format: format, enabled: local.map { state.local[$0].enabled } ?? true)
            if let local { state.local[local] = font } else { state.local.append(font) }
        } else if let local {
            switch action {
            case "remove": state.local.remove(at: local)
            case "enable","disable": state.local[local].enabled = action == "enable"
            default: throw FontFailure.invalid
            }
        }
        var result = FontListing()
        var allowed = Set<String>()
        var available = [FontPackage]()
        var signed = Data()
        if let key, let fetch, !actor.isEmpty, action != "list" || !state.packages.isEmpty {
            do {
                allowed = try await access(fetch, actor)
                if !allowed.isEmpty && action != "list" && action != "poll" {
                    signed = try await fetch("catalog", 1024*1024)
                    let catalog = try FontCatalog.verify(signed, key: key, minimum: state.sequence)
                    state.sequence = catalog.sequence
                    available = catalog.plugins.filter { allowed.contains($0.id) && !$0.fonts.isEmpty &&
                        version.compare($0.minAppVersion, options: .numeric) != .orderedAscending }
                    // Keep the high water mark even if the subsequent download fails.
                    var checkpoint = original
                    checkpoint.sequence = state.sequence
                    try JSONEncoder().encode(checkpoint).write(to: indexURL, options: .atomic)
                }
            } catch {
                result.failed = true
                allowed.removeAll()
                available.removeAll()
            }
        }
        if !id.isEmpty && local == nil && action != "add" {
            guard allowed.contains(id), let fetch else { throw FontFailure.denied }
            switch action {
            case "install":
                guard let item = available.first(where: { $0.id == id }) else { throw FontFailure.invalid }
                if let old = state.packages[id] {
                    guard item.version.compare(try package(old, id).version, options: .numeric) != .orderedAscending else { throw FontFailure.invalid }
                }
                for font in item.fonts {
                    let target = try file(font.sha256)
                    if let data = try? Data(contentsOf: target), (try? font.check(data)) != nil { continue }
                    let data = try await fetch("assets/\(id)/\(item.version)/\(font.path)", font.bytes)
                    try font.check(data)
                    try data.write(to: target, options: .atomic)
                }
                allowed = try await access(fetch, actor)
                guard allowed.contains(id) else { throw FontFailure.denied }
                state.packages[id] = Package(envelope: signed, enabled: state.packages[id]?.enabled ?? true)
            case "remove": state.packages.removeValue(forKey: id)
            case "enable","disable": state.packages[id]?.enabled = action == "enable"
            default: throw FontFailure.invalid
            }
        }
        if !["list","poll","check"].contains(action) {
            try JSONEncoder().encode(state).write(to: indexURL, options: .atomic)
        }
        committed = true
        if action != "poll" { try? prune(state) }
        for font in state.local {
            result.rows.append(.init(id: font.id, name: font.name, enabled: font.enabled))
            if font.enabled && (try? bytes(font.hash)) != nil { result.fonts.append(font) }
        }
        for id in allowed.sorted() {
            let offer = available.first { $0.id == id }
            if let installed = state.packages[id] {
                guard let item = try? package(installed, id) else { result.failed = true; continue }
                let broken = installed.enabled && item.fonts.contains { font in
                    (try? font.check(Data(contentsOf: file(font.sha256)))) == nil
                }
                result.rows.append(.init(id: id, name: item.name, enabled: installed.enabled, version: item.version,
                                         update: offer.map { $0.version.compare(item.version, options: .numeric) == .orderedDescending } == true,
                                         repair: broken && offer?.version == item.version))
                if installed.enabled && !broken {
                    let editing = Set(item.editing.map(\.sha256))
                    for font in item.fonts {
                        result.fonts.append(.init(id: "plugin-" + font.sha256, name: font.displayName ?? "",
                                                  hash: font.sha256, format: "ttf", enabled: editing.contains(font.sha256)))
                    }
                }
            } else if let offer {
                result.rows.append(.init(id: id, name: offer.name, enabled: false, version: offer.version, installed: false))
            }
        }
        return result
    }
}
