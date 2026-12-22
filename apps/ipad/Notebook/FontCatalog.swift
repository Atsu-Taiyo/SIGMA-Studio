import CryptoKit
import Foundation

/// Only the font files of schema 1 are installable. A menu is never passed to the page.
enum FontFailure: Error { case invalid, denied, busy }

private func requireFont(_ condition: Bool) throws {
    if !condition { throw FontFailure.invalid }
}

extension String {
    func fontMatches(_ pattern: String) -> Bool {
        range(of: "\\A(?:\(pattern))\\z", options: .regularExpression) != nil
    }
    var isPackageID: Bool { fontMatches("[a-z][a-z0-9-]{0,63}") }
    var isFontHash: Bool { fontMatches("[a-f0-9]{64}") }
    var isCustomFontID: Bool { fontMatches("font_[a-f0-9]{16}") }
    var isPackageVersion: Bool { fontMatches(#"(0|[1-9][0-9]{0,5})(\.(0|[1-9][0-9]{0,5})){2}"#) }
}

struct FontGrant: Decodable {
    struct Organization: Decodable {
        let id, name: String
        let logoPath: String?
    }
    let userId: String
    let plugins: [String]
    let organizations: [Organization]?

    static func read(_ data: Data, actor: String) throws -> Set<String> {
        let grant = try JSONDecoder().decode(Self.self, from: data)
        guard actor == grant.userId, !actor.isEmpty, grant.plugins.count <= 32,
              grant.plugins.allSatisfy(\.isPackageID), (grant.organizations ?? []).count <= 256 else { throw FontFailure.denied }
        for group in grant.organizations ?? [] {
            try requireFont(UUID(uuidString: group.id) != nil && group.name.utf16.count <= 160 &&
                            !group.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                            group.name.rangeOfCharacter(from: .controlCharacters) == nil)
            if let path = group.logoPath {
                try requireFont(path.hasPrefix(group.id + "/") && path.fontMatches(#"[a-f0-9-]{36}/[a-f0-9]{64}\.(png|jpg|webp)"#))
            }
        }
        return Set(grant.plugins)
    }
}

struct FontAsset: Decodable {
    let path, kind, sha256: String
    let bytes: Int
    let family, displayName: String?
    let complete, portable: Bool?

    static func hash(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    func check(_ data: Data) throws {
        try requireFont(kind == "font" && data.count == bytes && Self.hash(data) == sha256)
    }
}

struct FontPackage: Decodable {
    let id, name, description, version, minAppVersion, entry: String
    let capabilities: [String]
    let files: [FontAsset]
    let ownFontFamilyPrefixes: [String]?
    let contributes: Contributions?
    struct Contributions: Decodable {
        let menu: Menu?
        struct Menu: Decodable { let sections: [Section] }
        struct Section: Decodable { let title: String?; let items: [Item] }
        struct Item: Decodable {
            let type: String
            let id, label, description, icon, text: String?
            let action: Action?
        }
        struct Action: Decodable { let type, command: String; let extensions: [String] }
    }

    func validate() throws {
        try requireFont(id.isPackageID && version.isPackageVersion && minAppVersion.isPackageVersion &&
                        !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && name.utf16.count <= 100 &&
                        description.utf16.count <= 500 && entry == "worker.cjs" && (1...4).contains(capabilities.count) &&
                        capabilities.allSatisfy { $0 == "document-conversion" })
        try requireFont((1...1024).contains(files.count) && Set(files.map(\.path)).count == files.count &&
                        files.filter { $0.kind == "code" }.count == 1)
        let prefixes = ownFontFamilyPrefixes ?? []
        try requireFont(prefixes.count <= 8 && prefixes.allSatisfy { $0.fontMatches(#"[\p{L}\p{N} _-]{1,40}"#) })
        for file in files {
            try requireFont(file.sha256.isFontHash && (13...64*1024*1024).contains(file.bytes))
            if file.kind == "code" { try requireFont(file.path == entry); continue }
            try requireFont(file.kind == "font" && file.path == "fonts/\(file.sha256).ttf" &&
                            file.family?.fontMatches(#"[\p{L}\p{N} _-]{1,160}"#) == true &&
                            file.portable != nil && (file.displayName?.utf16.count ?? 161) <= 160)
        }
        try requireFont(files.reduce(0) { $0 + $1.bytes } <= 2*1024*1024*1024)
        guard let sections = contributes?.menu?.sections else { return }
        func text(_ value: String, _ limit: Int) -> Bool {
            !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            value.utf16.count <= limit && value.rangeOfCharacter(from: .controlCharacters) == nil
        }
        var buttons = Set<String>()
        let icons = ["file-input","folder-open","download","upload","sparkles","puzzle","file-text","image","table","book-open"]
        try requireFont((1...8).contains(sections.count) && sections.flatMap(\.items).count <= 32)
        for section in sections {
            try requireFont(!section.items.isEmpty && section.title.map { text($0, 60) } != false)
            for item in section.items {
                if item.type == "separator" { continue }
                if item.type == "text" { try requireFont(text(item.text ?? "", 300)); continue }
                guard item.type == "button", let id = item.id, id.isPackageID, buttons.insert(id).inserted,
                      text(item.label ?? "", 80), item.description.map({ text($0, 200) }) != false,
                      item.icon.map(icons.contains) != false, let action = item.action,
                      ["import-file","import-folder"].contains(action.type), action.command.isPackageID,
                      (1...8).contains(action.extensions.count),
                      action.extensions.allSatisfy({ $0.fontMatches(#"\.[a-zA-Z0-9]{1,16}"#) }) else { throw FontFailure.invalid }
            }
        }
    }

    var fonts: [FontAsset] { files.filter { $0.kind == "font" } }
    // Same choice as desktop selectEditingFonts. Keep all the other hashes available to document references.
    var editing: [FontAsset] {
        var best = [String: FontAsset]()
        for file in fonts {
            let key = file.displayName ?? ""
            if let old = best[key] {
                if old.complete == true && file.complete != true { continue }
                if (old.complete == true) == (file.complete == true) && old.bytes >= file.bytes { continue }
            }
            best[key] = file
        }
        return fonts.filter { best[$0.displayName ?? ""]?.sha256 == $0.sha256 }
    }
}

struct FontCatalog: Decodable {
    let schema, sequence: Int
    let plugins: [FontPackage]
    struct Envelope: Decodable { let payload, signature: Data }

    static func verify(_ data: Data, key: Data, minimum: Int) throws -> Self {
        try requireFont(data.count <= 1024*1024)
        let envelope = try JSONDecoder().decode(Envelope.self, from: data)
        let publicKey = try Curve25519.Signing.PublicKey(rawRepresentation: key)
        try requireFont(publicKey.isValidSignature(envelope.signature, for: envelope.payload))
        let catalog = try JSONDecoder().decode(Self.self, from: envelope.payload)
        try requireFont(catalog.schema == 1 && (1...9007199254740991).contains(catalog.sequence) &&
                        catalog.sequence >= minimum && catalog.plugins.count <= 32 &&
                        Set(catalog.plugins.map(\.id)).count == catalog.plugins.count)
        for item in catalog.plugins { try item.validate() }
        return catalog
    }
}
