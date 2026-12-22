import Foundation
import CryptoKit

@main
enum FontLibraryTest {
    static func main() async throws {
        let key = Curve25519.Signing.PrivateKey()
        let directory = URL(fileURLWithPath: CommandLine.arguments[1]).appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let id = "sample"
        let data = Data(repeating: 7, count: 512)
        let hash = FontAsset.hash(data)
        func catalog(_ sequence: Int, version: String = "1.0.0", bytes: Data = data, valid: Bool = true) throws -> Data {
            let digest = FontAsset.hash(bytes)
            let plugin: [String: Any] = [
                "id":id, "name":"Test", "description":"", "version":version, "minAppVersion":"1.0.0",
                "entry":"worker.cjs", "capabilities":["document-conversion"],
                "files":[["kind":"code","path":"worker.cjs","sha256":hash,"bytes":42],
                         ["kind":"font","path":"fonts/\(digest).ttf","family":"Sample","displayName":"Example",
                          "sha256":digest,"bytes":bytes.count,"portable":false]]
            ]
            let payload = try JSONSerialization.data(withJSONObject:["schema":1,"sequence":sequence,"plugins":[plugin]])
            let signature = try key.signature(for: valid ? payload : Data())
            return try JSONSerialization.data(withJSONObject:["payload":payload.base64EncodedString(),"signature":signature.base64EncodedString()])
        }
        func store() -> FontLibrary { FontLibrary(directory: directory, key: key.publicKey.rawRepresentation, version:"1.0.0") }
        let signed = try catalog(2)
        func run(_ operation: String, envelope: Data = signed, user: String = "one", grant: Bool = true) async throws -> FontListing {
            try await store().perform(operation, id:["check","list"].contains(operation) ? "" : id, name:"", encoded:"", actor:user) { path, _ in
                if path == "access" { return try JSONSerialization.data(withJSONObject:["userId":"one","plugins":grant ? [id] : []]) }
                if path == "catalog" { return envelope }
                precondition(path.hasPrefix("assets/sample/") && path.hasSuffix(".ttf"))
                return data
            }
        }
        func refused(_ operation: () async throws -> FontListing) async {
            do { let result = try await operation(); precondition(result.failed && result.fonts.isEmpty) }
            catch {}
        }
        await refused { try await run("check", envelope: catalog(2,valid:false)) }
        await refused { try await run("install", user:"two") }
        await refused { try await run("install", grant:false) }
        let installed = try await run("install")
        precondition(installed.fonts.first?.hash == hash)
        let hidden = try await run("list",grant:false)
        precondition(hidden.fonts.isEmpty && hidden.rows.isEmpty)
        await refused { try await run("install",envelope:catalog(1)) }
        await refused { try await run("install",envelope:catalog(3,version:"0.9.0")) }
        await refused { try await run("install",envelope:catalog(4,version:"2.0.0",bytes:Data(repeating:8,count:512))) }
        let old = try await run("list")
        precondition(old.rows.first?.version == "1.0.0" && old.fonts.first?.hash == hash)
        let update = try catalog(5,version:"2.0.0")
        let available = try await run("check",envelope:update)
        precondition(available.rows.first?.update == true)
        let next = try await run("install",envelope:update)
        precondition(next.rows.first?.version == "2.0.0" && next.rows.first?.update == false)
        let off = try await run("disable",envelope:update)
        precondition(off.fonts.isEmpty)
        let on = try await run("enable",envelope:update)
        precondition(on.fonts.count == 1)
        try Data(repeating:8,count:512).write(to:directory.appendingPathComponent(hash))
        let corrupt = try await run("check",envelope:update)
        precondition(corrupt.fonts.isEmpty && corrupt.rows.first?.repair == true && corrupt.rows.first?.update == false)
        _ = try await run("install",envelope:update)
        let removed = try await run("remove",envelope:update)
        precondition(removed.fonts.isEmpty && !FileManager.default.fileExists(atPath:directory.appendingPathComponent(hash).path))
        let local = try await store().perform("add", id:"", name:"Local.ttf", encoded:data.base64EncodedString(), actor:"", fetch:nil)
        let newID = local.fonts[0].id
        precondition(newID.isCustomFontID)
        let replaced = try await store().perform("add", id:newID, name:"New.ttf", encoded:data.base64EncodedString(), actor:"", fetch:nil)
        precondition(replaced.rows.count == 1 && replaced.fonts.first?.id == newID && replaced.rows.first?.name == "New")
        print("Font library OK")
    }
}
