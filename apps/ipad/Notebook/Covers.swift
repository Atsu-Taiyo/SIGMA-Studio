import CryptoKit
import UIKit
import WebKit

/// Small pictures of the first pages for the library. They are only a cache: a note without one shows a plain sheet.
enum Covers {
    private static let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("Covers", isDirectory: true)

    static func sharedKey(actor: String, id: String) -> String { "shared:" + actor + ":" + id }

    static func file(for key: String) -> URL {
        folder.appendingPathComponent(SHA256.hash(data: Data(key.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined() + ".jpg")
    }
    static func store(_ image: UIImage, for key: String) {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? image.jpegData(compressionQuality: 0.82)?.write(to: file(for: key), options: .atomic)
    }
    static func move(_ from: String, to: String, copy: Bool = false) {
        let old = file(for: from), new = file(for: to)
        try? FileManager.default.removeItem(at: new)
        if copy { try? FileManager.default.copyItem(at: old, to: new) } else { try? FileManager.default.moveItem(at: old, to: new) }
    }
    static func remove(_ key: String) { try? FileManager.default.removeItem(at: file(for: key)) }

    private static let prefix = "/cover/"
    /// The address changes with the picture, so that the page never shows an older one.
    static func address(for key: String) -> String? {
        let file = file(for: key)
        guard let changed = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate else { return nil }
        return "sigma-app://local\(prefix)\(file.lastPathComponent)?\(Int(changed.timeIntervalSince1970*1000))"
    }
    static func file(at request: URL) -> URL? {
        guard request.scheme == WebResources.entry.scheme, request.host == WebResources.entry.host, request.path.hasPrefix(prefix) else { return nil }
        let name = request.path.dropFirst(prefix.count)
        guard name.hasSuffix(".jpg"), name.dropLast(4).allSatisfy(\.isHexDigit) else { return nil }
        return folder.appendingPathComponent(String(name))
    }
}

extension NotebookController {
    /// Photographs the first page before the library or another note opens. A still picture of the screen hides the page while that happens.
    func takeCover(leaving: Bool = false) async {
        // A shared editor may be shown over a local document. Never photograph one into the other's cache.
        guard leaving || !switching, let still = web.snapshotView(afterScreenUpdates: false) else { return }
        let account = AccountStore.shared, generation = account.generation
        let local = document, bytes = local?.bytes
        let localKey = local.flatMap { library.key($0.fileURL, in: self) }
        let needLocal = localKey != nil && bytes?.isEmpty == false && covered != bytes
        guard needLocal || account.user != nil else { return }
        still.frame = web.frame
        stage.addSubview(still)
        defer { still.removeFromSuperview() }
        let ask = """
            // The list of notes lies over the page: there is nothing to photograph.
            const editor = document.querySelector(".tablet-editor:not([inert])");
            if (!editor) return null;
            const {sharedDocument: id, sharedActor: actor} = editor.dataset;
            if (!id && !needLocal) return null;
            const detail = {};
            window.dispatchEvent(new CustomEvent("sigma-cover", { detail }));
            if (!detail.done) return null;
            const size = await Promise.race([detail.done, new Promise(done => setTimeout(done, 1500))]);
            if (!size || !editor.isConnected || editor.inert) return null;
            return {width: size.width, height: size.height, id: id || "", actor: actor || ""};
            """
        let page = try? await web.callAsyncJavaScript(ask, arguments: ["needLocal": needLocal], in: nil, contentWorld: .page) as? [String: Any]
        if let page, let width = page["width"] as? CGFloat, let height = page["height"] as? CGFloat,
           width > 0, height > 0, let id = page["id"] as? String, let actor = page["actor"] as? String {
            let config = WKSnapshotConfiguration()
            config.rect = CGRect(x: 0, y: 0, width: width, height: height)
            if let image = try? await web.takeSnapshot(configuration: config), generation == account.generation {
                if id.isEmpty, actor.isEmpty, let localKey, local === document {
                    Covers.store(image, for: localKey)
                    covered = bytes
                } else if actor == account.user?.id, SharedRoutes.safeName(id) {
                    Covers.store(image, for: Covers.sharedKey(actor: actor, id: id))
                }
            }
        }
        _ = try? await web.callAsyncJavaScript("""
            window.dispatchEvent(new CustomEvent("sigma-cover-done"));
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            """, arguments: [:], in: nil, contentWorld: .page)
    }
}
