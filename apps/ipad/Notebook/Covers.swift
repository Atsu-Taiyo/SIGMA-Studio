import UIKit
import WebKit

/// The editor and idle renderer both use NoteCover's first sheet, never an image in a document or a journal.
@MainActor
private enum Cover {
    struct Sheet {
        let width, height: CGFloat
        let actor, sharedID, id, page: String
        init?(_ result: Any?) {
            guard let values = result as? [String: Any],
                  let width = values["width"] as? CGFloat, let height = values["height"] as? CGFloat,
                  width > 0, height > 0, let page = values["page"] as? String,
                  let id = values["docId"] as? String else { return nil }
            self.width = width
            self.height = height
            self.page = page
            self.id = id
            actor = values["actor"] as? String ?? ""
            sharedID = values["id"] as? String ?? ""
        }
    }

    static func prepare(_ web: WKWebView) async -> Sheet? {
        let result = try? await web.callAsyncJavaScript("""
            const editor = document.querySelector(".tablet-editor:not([inert])");
            if (!editor) return null;
            const {sharedDocument: id, sharedActor: actor} = editor.dataset;
            const detail = {};
            window.dispatchEvent(new CustomEvent("sigma-cover", {detail}));
            if (!detail.done) return null;
            const size = await Promise.race([detail.done, new Promise(done => setTimeout(done, 1800))]);
            if (!size || !editor.isConnected || editor.inert) return null;
            return {...size, id: id || "", actor: actor || ""};
            """, arguments: [:], in: nil, contentWorld: .page)
        return Sheet(result)
    }
    static func finish(_ web: WKWebView) async {
        _ = try? await web.callAsyncJavaScript("""
            window.dispatchEvent(new CustomEvent("sigma-cover-done"));
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            """, arguments: [:], in: nil, contentWorld: .page)
    }

    static func capture(_ sheet: Sheet, in web: WKWebView, key: String, modified: Double?, valid: () -> Bool) async {
        let cache = CoverCache.device
        let name = CoverCache.name(for: key, id: sheet.sharedID.isEmpty ? sheet.id : sheet.sharedID, page: sheet.page)
        guard valid(), !cache.reuse(name, for: key, modified: modified) else { return }
        let config = WKSnapshotConfiguration()
        config.rect = CGRect(x: 0, y: 0, width: sheet.width, height: sheet.height)
        let scale = 384 / max(sheet.width, sheet.height)
        config.snapshotWidth = NSNumber(value: Double(sheet.width * scale / web.traitCollection.displayScale))
        guard let image = try? await web.takeSnapshot(configuration: config), valid(),
              let bytes = image.jpegData(compressionQuality: 0.74) else { return }
        cache.store(bytes, name: name, for: key, modified: modified)
    }
}

extension NotebookController {
    /// A still picture hides the sheet while the editor leaves. A shared editor can lie over a local document.
    func takeCover(leaving: Bool = false) async {
        guard leaving || !switching, let still = web.snapshotView(afterScreenUpdates: false) else { return }
        let account = AccountStore.shared, generation = account.generation
        let local = document
        still.frame = web.frame
        stage.addSubview(still)
        defer { still.removeFromSuperview() }
        if let sheet = await Cover.prepare(web) {
            if sheet.sharedID.isEmpty, sheet.actor.isEmpty, let local, let key = library.key(local.fileURL, in: self) {
                let date = LibraryIndex.entry(local.fileURL)?.modified
                await Cover.capture(sheet, in: web, key: key, modified: date) {
                    local === document && generation == account.generation && library.key(local.fileURL, in: self) == key
                }
            } else if sheet.actor == account.user?.id, SharedRoutes.safeName(sheet.sharedID) {
                let key = CoverCache.sharedKey(actor: sheet.actor, id: sheet.sharedID)
                await Cover.capture(sheet, in: web, key: key, modified: nil) {
                    generation == account.generation && CoverCache.device.canStoreShared(key)
                }
            }
        }
        await Cover.finish(web)
    }

    func makeLibraryCover(_ id: String) async -> String? {
        guard !switching, let url = library.previewURL(id), let key = library.key(url, in: self),
              let row = LibraryIndex.entry(url), !row.folder, !row.cloudOnly else { return nil }
        let cache = CoverCache.device
        if let address = cache.address(for: key, modified: row.modified),
           let request = URL(string: address), let file = cache.file(at: request),
           FileManager.default.fileExists(atPath: file.path) { return address }
        let valid = {
            !self.switching && self.library.previewURL(id) == url && self.library.key(url, in: self) == key
                && LibraryIndex.entry(url)?.modified == row.modified
        }
        let ticket = coverRenderer.generation
        guard let json = await Task.detached(priority: .utility, operation: {
            try? String(contentsOf: url, encoding: .utf8)
        }).value, ticket == coverRenderer.generation, valid() else { return nil }
        await coverRenderer.render(json, in: stage, key: key, modified: row.modified, valid: valid)
        return cache.address(for: key, modified: row.modified)
    }
}

/// A cache miss never touches the live editor, its undo stack, credentials, ink journal or file bridge.
/// Reuse one isolated view for the visible batch, then release it as soon as the queue goes quiet.
@MainActor
final class LibraryCoverRenderer: NSObject, WKScriptMessageHandler {
    private(set) var generation = 0
    private var view: WKWebView?
    private var ready = false
    private var busy = false
    private var release: Task<Void, Never>?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if (message.body as? [String: Any])?["action"] as? String == "ready" { ready = true }
    }

    func stop() {
        generation += 1
        view?.configuration.userContentController.removeScriptMessageHandler(forName: "notebook")
        view?.removeFromSuperview()
        view = nil
        ready = false
    }

    func render(_ json: String, in stage: UIView, key: String, modified: Double, valid: () -> Bool) async {
        guard !busy else { return }
        busy = true
        release?.cancel()
        defer {
            busy = false
            release = Task { [weak self] in
                try? await Task.sleep(for: .seconds(1))
                if !Task.isCancelled { self?.stop() }
            }
        }
        if view == nil {
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            config.setURLSchemeHandler(NotebookAssets(), forURLScheme: "sigma-app")
            config.userContentController.add(self, name: "notebook")
            let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 834, height: 1194), configuration: config)
            web.isUserInteractionEnabled = false
            web.accessibilityElementsHidden = true
            stage.insertSubview(web, at: 0)
            view = web
            web.load(URLRequest(url: WebResources.entry))
        }
        guard let web = view else { return }
        for _ in 0..<80 where !ready && view === web { try? await Task.sleep(for: .milliseconds(50)) }
        guard ready, view === web, valid() else { return }
        let loaded = try? await web.callAsyncJavaScript("""
            window.dispatchEvent(new CustomEvent("sigma-open", { detail: { session, json } }));
            for (let i = 0; i < 90; ++i) {
                await new Promise(done => setTimeout(done, 40));
                if (document.querySelector(".tablet-editor .notebook-preview")) {
                    await document.fonts.ready;
                    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
                    return true;
                }
            }
            return false;
            """, arguments: ["json": json, "session": UUID().uuidString], in: nil, contentWorld: .page)
        if loaded as? Bool == true, view === web, valid(), let sheet = await Cover.prepare(web) {
            await Cover.capture(sheet, in: web, key: key, modified: modified) { view === web && valid() }
        }
        if view === web { await Cover.finish(web) }
    }
}
