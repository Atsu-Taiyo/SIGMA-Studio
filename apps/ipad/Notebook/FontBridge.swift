import WebKit

@MainActor
final class FontBridge: NSObject, WKURLSchemeHandler {
    static let shared = FontBridge()
    private let source = FontSource()
    private let account = AccountStore.shared
    private lazy var library = FontLibrary(directory: URL.applicationSupportDirectory.appendingPathComponent("AddedFonts"),
                                           key: source?.key, version: source?.version ?? "0.0.0")
    private let windows = NSHashTable<NotebookController>.weakObjects()
    private var permitted = [String: InstalledFont]()
    private var generation = -1
    private var reads = [ObjectIdentifier: Task<Void, Never>]()

    func accountChanged(reload: Bool = true) {
        permitted = permitted.filter { $0.value.id.isCustomFontID }
        for owner in windows.allObjects { owner.dispatch("sigma-font-account", ["reload": reload]) }
    }

    private func fetch(_ path: String, limit: Int, actor: String, generation: Int) async throws -> Data {
        guard let source, generation == account.generation else { throw FontFailure.denied }
        let url = source.base.appendingPathComponent(path)
        var request = URLRequest(url: url)
        request.setValue(try await account.keeper.authorization(for: actor), forHTTPHeaderField: "Authorization")
        guard generation == account.generation else { throw FontFailure.denied }
        let (stream, response) = try await account.network.bytes(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200, http.url == url,
              http.expectedContentLength <= limit else { throw FontFailure.denied }
        let data = try await Self.collect(stream, limit: limit)
        guard generation == account.generation else { throw FontFailure.denied }
        return data
    }

    nonisolated private static func collect(_ stream: URLSession.AsyncBytes, limit: Int) async throws -> Data {
        var data = Data()
        for try await byte in stream {
            guard data.count < limit else { throw FontFailure.invalid }
            data.append(byte)
        }
        return data
    }

    func handle(_ body: [String: Any], owner: NotebookController?) async throws -> Any {
        guard let owner, let action = body["operation"] as? String,
              ["add","remove","enable","disable","check","list","poll","install"].contains(action) else { throw FontFailure.invalid }
        windows.add(owner)
        let current = account.generation
        let actor = account.user?.id ?? ""
        let fetch: FontLibrary.Fetch = { path, limit in
            try await self.fetch(path, limit: limit, actor: actor, generation: current)
        }
        do {
            let listing = try await library.perform(action, id: body["id"] as? String ?? "", name: body["name"] as? String ?? "",
                                                     encoded: body["data"] as? String ?? "", actor: actor, fetch: source == nil ? nil : fetch)
            guard current == account.generation else { throw FontFailure.denied }
            generation = current
            let next = Dictionary(listing.fonts.map { ($0.hash, $0) }, uniquingKeysWith: { first, _ in first })
            let changed = Set(next.keys) != Set(permitted.keys)
            permitted = next
            if changed || !["check","list","poll"].contains(action) {
                for window in windows.allObjects where window !== owner { window.dispatch("sigma-font-refresh", [:]) }
            }
            return try JSONSerialization.jsonObject(with: JSONEncoder().encode(listing))
        } catch FontFailure.busy {
            throw SharedFailure("FONT_BUSY")
        } catch {
            if current == account.generation { accountChanged(reload: false) }
            throw FontFailure.invalid
        }
    }

    private func allowed(_ hash: String) -> InstalledFont? {
        guard let font = permitted[hash], font.id.isCustomFontID || generation == account.generation else { return nil }
        return font
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, let hash = url.host, let font = allowed(hash),
              url.absoluteString == "sigma-app-font://\(hash)/" || url.absoluteString == "sigma-app-font://\(hash)/face.\(font.format)"
        else { task.didFailWithError(URLError(.fileDoesNotExist)); return }
        let id = ObjectIdentifier(task)
        reads[id] = Task {
            let data = try? await library.bytes(hash)
            guard reads.removeValue(forKey: id) != nil else { return }
            guard let data, allowed(hash) != nil, let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil,
                headerFields: ["Content-Type":"font/\(font.format)", "Content-Length":String(data.count),
                               "Cache-Control":"no-store", "Access-Control-Allow-Origin":"*"]) else {
                task.didFailWithError(URLError(.cannotDecodeContentData)); return
            }
            task.didReceive(response)
            task.didReceive(data)
            task.didFinish()
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        reads.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }
}
