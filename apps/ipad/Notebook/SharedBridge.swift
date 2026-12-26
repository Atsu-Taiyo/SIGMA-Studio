import Foundation
import WebKit
import UIKit

/// The page's only way to the shared service. It names a route and the account it acts for; this side adds the
/// sign-in, so no token, refresh token or service address ever reaches the page (`window`, messages or logs).
@MainActor
final class SharedBridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var owner: NotebookController? { didSet { ai.owner = owner } }
    let ai = SigmaAIRelay()
    private let account = AccountStore.shared
    private var sockets = [String: SharedSocket]()
    /// Journals this window is writing. One window writes a material's journal, as one browser tab does on the web.
    private static var held = [String: ObjectIdentifier]()

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, owner?.launch.isEntry(message.frameInfo.request.url) == true,
              let body = message.body as? [String: Any], let method = body["method"] as? String else {
            replyHandler(nil, "INVALID_REQUEST"); return
        }
        Task { @MainActor in
            do { replyHandler(try await self.handle(method, body), nil) }
            catch let failure as SharedFailure { replyHandler(nil, failure.code) }
            catch { replyHandler(nil, "SHARED_REQUEST_FAILED") }
        }
    }

    private func handle(_ method: String, _ body: [String: Any]) async throws -> Any {
        let actor = body["actorId"] as? String ?? ""
        switch method {
        // What is on this iPad only. Never send the index, the words of the notes, visits or thumbnails over the network.
        case "libraryIndex":
            guard let owner, let root = body["root"] as? String else { throw SharedFailure("INVALID_REQUEST") }
            return await owner.library.lookup(rootID: root, search: body["search"] as? Bool == true, in: owner)
        // The words of the notes for the search: those which are kept, and those of one note, read again if it has changed.
        case "libraryTexts":
            guard let names = body["bodies"] as? [String] else { throw SharedFailure("INVALID_REQUEST") }
            let texts = await NoteTexts.device.kept(names), written = await NoteInk.device.kept(Array(texts.keys))
            return texts.map { ["body": $0.key, "modified": $0.value.modified, "text": $0.value.read + (written[$0.key] ?? "")] as [String: Any] }
        case "libraryText":
            guard let owner, let id = body["id"] as? String else { throw SharedFailure("INVALID_REQUEST") }
            return await owner.library.text(id, in: owner) as Any? ?? NSNull()
        // The library is searched now, or not any more: for this the handwriting in all of its notes is read at once. How many they are.
        case "libraryInk":
            guard let owner else { throw SharedFailure("INVALID_REQUEST") }
            let search = body["search"] as? Bool == true
            await NoteInk.device.search(search)
            return search ? await owner.library.readInk(in: owner) : 0
        // What is written on some sheets of a note which is open, or of a shared material. Only of a note it is kept.
        case "handwriting":
            guard let owner, let writing = body["writing"] as? String else { throw SharedFailure("INVALID_REQUEST") }
            let key = (body["session"] as? String).flatMap(owner.document(for:)).flatMap { owner.library.key($0.fileURL, in: owner) }
            let read = await NoteInk.device.words(of: writing, in: key, waits: body["waits"] as? Bool == true)
            return read.map { $0.map { ["text": $0.text, "at": $0.at] as [String: Any] } as Any? ?? NSNull() }
        case "libraryCoverStop":
            owner?.coverRenderer.stop()
            owner?.library.left()
            return NSNull()
        case "libraryCover":
            guard let owner, let id = body["id"] as? String else { throw SharedFailure("INVALID_REQUEST") }
            return await owner.makeLibraryCover(id) as Any? ?? NSNull()
        case "libraryOpen":
            guard let owner, let id = body["id"] as? String else { throw SharedFailure("INVALID_REQUEST") }
            owner.library.openLookup(id, in: owner)
            return NSNull()
        case "sharedVisit":
            _ = try current(actor)
            guard let id = body["id"] as? String, SharedRoutes.safeName(id) else { throw SharedFailure("INVALID_REQUEST") }
            RecentNotes.opened(id, actor: actor)
            return NSNull()
        case "sharedPreviews":
            _ = try current(actor)
            guard let ids = body["ids"] as? [String] else { throw SharedFailure("INVALID_REQUEST") }
            CoverCache.device.retainShared(actor: actor, ids: Set(ids))
            let visits = RecentNotes.read(actor: actor)
            var previews = [String: [String: Any]]()
            for id in ids where SharedRoutes.safeName(id) {
                let cover = CoverCache.device.address(for: CoverCache.sharedKey(actor: actor, id: id))
                if cover != nil || visits[id] != nil { previews[id] = ["cover": cover ?? "", "opened": visits[id] ?? 0] }
            }
            return previews
        case "fonts": return try await FontBridge.shared.handle(body, owner: owner)
        case "account":
            People.shared.refresh()
            return account.page
        case "signIn":
            _ = try await account.signIn(from: owner?.view.window)
            announce()
            return account.page
        case "cancelSignIn": account.cancelSignIn(); return NSNull()
        case "signOut":
            await account.signOut()
            closeSockets()
            ai.reset()
            announce()
            return account.page
        case "request":
            return try await request(body["route"] as? String ?? "", method: body["httpMethod"] as? String ?? "GET",
                                     text: body["body"] as? String, data: nil, type: nil, actor: actor)
        case "asset":
            let data = try (body["data"] as? String).map { value -> Data in
                guard let bytes = Data(base64Encoded: value) else { throw SharedFailure("INVALID_ASSET") }
                return bytes
            }
            return try await request(body["route"] as? String ?? "", method: data == nil ? "GET" : "PUT", text: nil, data: data,
                                     type: body["type"] as? String, actor: actor)
        case "socketOpen": return try await openSocket(body["sharedDocumentId"] as? String ?? "", actor: actor)
        case "socketSend":
            try await sockets[body["id"] as? String ?? ""]?.send(body["data"] as? String ?? "")
            return NSNull()
        case "socketPing": sockets[body["id"] as? String ?? ""]?.ping(); return NSNull()
        case "socketClose":
            if let id = body["id"] as? String, let socket = sockets.removeValue(forKey: id) { socket.close(code: body["code"] as? Int) }
            return NSNull()
        case "journalGet", "draftGet":
            let file = try place(method == "draftGet" ? "Drafts" : "Shared", actor: actor, id: body["id"] as? String, ext: method == "draftGet" ? "sigma" : "json")
            return (try? String(contentsOf: file, encoding: .utf8)) ?? NSNull()
        case "journalPut", "draftPut":
            let file = try place(method == "draftPut" ? "Drafts" : "Shared", actor: actor, id: body["id"] as? String, ext: method == "draftPut" ? "sigma" : "json")
            guard let text = body["json"] as? String, text.utf8.count <= 64 * 1024 * 1024 else { throw SharedFailure("INVALID_REQUEST") }
            try write(Data(text.utf8), to: file)
            return NSNull()
        case "draftOpen":
            let file = try place("Drafts", actor: actor, id: body["id"] as? String, ext: "sigma")
            guard FileManager.default.fileExists(atPath: file.path) else { throw SharedFailure("NOT_FOUND") }
            owner?.requestOpen(file)
            return NSNull()
        // The draft is taken over: its tab closes first, so that the file has all which was written in it.
        case "draftTake":
            let file = try place("Drafts", actor: actor, id: body["id"] as? String, ext: "sigma").standardizedFileURL
            guard let owner, FileManager.default.fileExists(atPath: file.path) else { return NSNull() }
            await owner.closeDocument(under: file)
            guard let text = try? String(contentsOf: file, encoding: .utf8) else { throw SharedFailure("JOURNAL_UNAVAILABLE") }
            return ["json": text, "strokes": InkJournal.strokes(for: owner.inkKey(file))]
        case "draftKeep":
            let file = try place("Drafts", actor: actor, id: body["id"] as? String, ext: "sigma").standardizedFileURL
            guard let owner, let name = body["name"] as? String, FileManager.default.fileExists(atPath: file.path) else { throw SharedFailure("NOT_FOUND") }
            do { return try await owner.library.adopt(file, as: name, in: owner).shownName }
            catch { throw SharedFailure("JOURNAL_UNAVAILABLE") }
        case "draftDrop":
            let file = try place("Drafts", actor: actor, id: body["id"] as? String, ext: "sigma").standardizedFileURL
            await owner?.closeDocument(under: file)
            if let key = owner?.inkKey(file) { InkJournal.forget(key) }
            try? FileManager.default.removeItem(at: file)
            return NSNull()
        // A document which belongs to the person alone from now on.
        case "noteKeep":
            _ = try current(actor)
            guard let owner, let name = body["name"] as? String, let text = body["json"] as? String, text.utf8.count <= 64 * 1024 * 1024
            else { throw SharedFailure("INVALID_REQUEST") }
            do { return try owner.library.keep(Data(text.utf8), as: name, in: owner).shownName }
            catch { throw SharedFailure("JOURNAL_UNAVAILABLE") }
        // A note of the library which is to be shared, and one which is a shared material now.
        case "noteRead":
            _ = try current(actor)
            guard let owner else { throw SharedFailure("INVALID_REQUEST") }
            return try await owner.noteToShare(id: body["id"] as? String, screen: body["session"] as? String)
        case "noteShared":
            _ = try current(actor)
            guard let owner, let id = body["id"] as? String, let handover = (body["mark"] as? String).flatMap(NoteHandover.init(text:))
            else { throw SharedFailure("INVALID_REQUEST") }
            return try await owner.noteShared(handover, cover: CoverCache.sharedKey(actor: actor, id: id))
        // The page of an app may not write to the clipboard.
        case "copy":
            UIPasteboard.general.string = body["text"] as? String
            return NSNull()
        // The pages of 「出力する」 as a PDF (`pdf-output.ts`).
        case "pdf":
            guard let owner, let surface = body["surface"] as? String, let revision = body["revision"] as? Int, let name = body["name"] as? String
            else { throw SharedFailure("INVALID_REQUEST") }
            do { return try await owner.savePDF(surface: surface, revision: revision, name: name) } catch { throw SharedFailure("WRITE_FAILED") }
        // A TeX project (`tex-output.ts`).
        case "texBegin":
            guard let owner, let width = body["width"] as? Double, let height = body["height"] as? Double, width > 0, height > 0
            else { throw SharedFailure("INVALID_REQUEST") }
            do { try await owner.beginTex(paper: CGSize(width: width, height: height)) } catch { throw SharedFailure("WRITE_FAILED") }
            return NSNull()
        case "texSheet":
            guard let owner, let project = owner.texProject, let sheets = (body["sheets"] as? String).flatMap(TexProject.Sheets.init),
                  let width = body["width"] as? Double, let height = body["height"] as? Double, let scale = body["scale"] as? Double
            else { throw SharedFailure("INVALID_REQUEST") }
            do { try await project.print(owner.web, to: sheets, size: CGSize(width: width, height: height), scale: scale) }
            catch { throw SharedFailure("PRINT_FAILED") }
            return NSNull()
        case "texSave":
            guard let owner, let name = body["name"] as? String, let sources = body["sources"] as? [String: String] else { throw SharedFailure("INVALID_REQUEST") }
            do { return try await owner.saveTex(sources, name: name) } catch { throw SharedFailure("WRITE_FAILED") }
        case "texEnd": owner?.endTex(); return NSNull()
        case "md5":
            guard let text = body["text"] as? String else { throw SharedFailure("INVALID_REQUEST") }
            return TexProject.md5(text)
        case "strokes":
            _ = try current(actor)
            guard let key = SharedRoutes.strokes("shared:\(actor)/\(body["id"] as? String ?? "")") else { throw SharedFailure("INVALID_REQUEST") }
            return InkJournal.strokes(for: key)
        case "journalList":
            // The materials this account has journals of. Another account's are not listed.
            let folder = try place("Shared", actor: actor, id: "list", ext: "json").deletingLastPathComponent()
            let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
            return names.filter { $0.hasSuffix(".json") }.map { String($0.dropLast(5)) }.filter { SharedRoutes.socket($0) != nil }
        // The handwriting of a material of version 2.1, one file for each text the page names (`InkStore`), and the shelf of
        // materials to put in (`materials.ts`), which belongs to this iPad and not to an account.
        case "inkNames", "inkRead", "inkWrite", "inkRemove", "shelfNames", "shelfRead", "shelfWrite", "shelfRemove":
            let shelf = method.hasPrefix("shelf"), step = method.dropFirst(shelf ? 5 : 3)
            let files = shelf ? try shelfFiles() : try inkFiles(actor, id: body["id"] as? String, epoch: body["epoch"] as? Int)
            do {
                if step == "Names" { return try await files.names() }
                guard let name = body["name"] as? String else { throw SharedFailure("INVALID_REQUEST") }
                switch step {
                case "Read": return try await files.read(name) as Any? ?? NSNull()
                case "Remove": try await files.remove(name)
                default:
                    guard let text = body["text"] as? String, text.utf8.count <= 64 * 1024 * 1024 else { throw SharedFailure("INVALID_REQUEST") }
                    try await files.write(text, as: name)
                }
                return NSNull()
            } catch let failure as SharedFailure { throw failure }
            catch { throw SharedFailure("JOURNAL_UNAVAILABLE") }
        case "journalAcquire":
            let key = try journalKey(actor, body["id"] as? String)
            if let holder = Self.held[key], holder != ObjectIdentifier(self) { throw SharedFailure("DOCUMENT_ALREADY_OPEN") }
            Self.held[key] = ObjectIdentifier(self)
            return NSNull()
        case "journalRelease":
            let key = try journalKey(actor, body["id"] as? String)
            if Self.held[key] == ObjectIdentifier(self) { Self.held[key] = nil }
            return NSNull()
        case "aiUsage", "aiAsk", "aiStop": return try await ai.handle(method, body)
        default: throw SharedFailure("INVALID_REQUEST")
        }
    }

    /// The page learns who is signed in now. Work for the previous account stops on its side as well.
    /// The tabs of another account's shared materials leave first, so that none of them is seen with the new one.
    func announce() {
        owner?.keepShared(of: account.user?.id)
        Task { await NoteInk.device.forgetShared() }
        owner?.dispatch("sigma-account", account.page)
    }

    /// A new page has none of the journals or sockets of the old one.
    func reset() {
        closeSockets()
        ai.reset()
        owner?.endTex()
        let me = ObjectIdentifier(self)
        Self.held = Self.held.filter { $0.value != me }
    }
    private func closeSockets() {
        sockets.values.forEach { $0.close(code: nil) }
        sockets.removeAll()
    }

    private func current(_ actor: String) throws -> (SigmaServiceConfig, Int) {
        guard let config = account.config else { throw SharedFailure("COLLABORATION_NOT_CONFIGURED") }
        guard let user = account.user else { throw SharedFailure("AUTH_REQUIRED") }
        guard user.id == actor else { throw SharedFailure("ACCOUNT_CHANGED") }
        return (config, account.generation)
    }

    private func request(_ route: String, method: String, text: String?, data: Data?, type: String?, actor: String) async throws -> [String: Any] {
        let (config, generation) = try current(actor)
        guard SharedRoutes.permitted(route, method: method) else { throw SharedFailure("ROUTE_NOT_PERMITTED") }
        let payload = data ?? text.map { Data($0.utf8) }
        guard (payload?.count ?? 0) <= SharedRoutes.maxBody(route, method: method) else { throw SharedFailure("PAYLOAD_LIMIT") }
        let authorization = try await account.keeper.authorization(for: actor)
        guard generation == account.generation, account.user?.id == actor else { throw SharedFailure("ACCOUNT_CHANGED") }
        var request = URLRequest(url: URL(string: config.apiURL.absoluteString + route)!)
        request.httpMethod = method
        request.timeoutInterval = SharedRoutes.patience(route, method: method)
        request.setValue(authorization, forHTTPHeaderField: "Authorization")
        if let payload {
            request.httpBody = payload
            let contentType = data == nil ? "application/json" : (type ?? "application/octet-stream")
            request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        let (bytes, response): (Data, URLResponse)
        do { (bytes, response) = try await account.network.data(for: request) }
        catch { throw SharedFailure(generation == account.generation ? "NETWORK_UNAVAILABLE" : "ACCOUNT_CHANGED") }
        guard generation == account.generation, account.user?.id == actor else { throw SharedFailure("ACCOUNT_CHANGED") }
        guard let http = response as? HTTPURLResponse, bytes.count <= SharedRoutes.maxResponse(route) else { throw SharedFailure("RESPONSE_LIMIT") }
        if http.statusCode == 403 || http.statusCode == 404 {
            let parts = route.split(separator: "/")
            if parts.count == 3, parts[0] == "documents", ["snapshot", "sync", "updates"].contains(parts[2]) {
                let id = String(parts[1])
                CoverCache.device.revoke(actor: actor, id: id)
                owner?.dispatch("sigma-revoked", ["actorId": actor, "id": id])
            }
        }
        let contentType = http.value(forHTTPHeaderField: "Content-Type") ?? ""
        // The server has deleted the account: its sign-in here is gone as well.
        if route == "/account/delete", (200...299).contains(http.statusCode),
           (try? JSONSerialization.jsonObject(with: bytes) as? [String: Any])?["deleted"] as? Bool == true {
            await account.signOut()
            closeSockets()
            ai.reset()
            announce()
        }
        if ["/profile", "/profile/avatar"].contains(route), (200...299).contains(http.statusCode) { Task { await People.shared.take(bytes) } }
        var result: [String: Any] = ["status": http.statusCode, "type": contentType]
        if let retry = http.value(forHTTPHeaderField: "Retry-After") { result["retryAfter"] = retry }
        if method == "GET" && route.contains("/assets/") && (200...299).contains(http.statusCode) {
            result["data"] = bytes.base64EncodedString()
        } else {
            let body = String(data: bytes, encoding: .utf8) ?? ""
            result["body"] = route.hasPrefix("/profile") ? People.shared.forPage(body) : body
        }
        return result
    }

    private func openSocket(_ sharedDocumentId: String, actor: String) async throws -> String {
        let (config, generation) = try current(actor)
        guard let route = SharedRoutes.socket(sharedDocumentId) else { throw SharedFailure("INVALID_DOCUMENT_ID") }
        let authorization = try await account.keeper.authorization(for: actor)
        guard generation == account.generation else { throw SharedFailure("ACCOUNT_CHANGED") }
        var parts = URLComponents(url: config.apiURL, resolvingAgainstBaseURL: false)!
        parts.scheme = parts.scheme == "https" ? "wss" : "ws"
        parts.path += route
        var request = URLRequest(url: parts.url!)
        // A WebSocket of the page cannot carry this header. That is why the socket lives here.
        request.setValue(authorization, forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 10
        let id = UUID().uuidString
        let socket = SharedSocket(request: request) { [weak self] event in
            guard let self else { return }
            if event["event"] as? String == "close" { self.sockets[id] = nil }
            guard generation == self.account.generation else { return }
            var detail = event
            detail["id"] = id
            if let message = event["data"] as? String { detail["data"] = People.shared.forPage(message) }
            self.owner?.dispatch("sigma-shared-socket", detail)
        }
        sockets[id] = socket
        socket.start()
        return id
    }

    private func journalKey(_ actor: String, _ id: String?) throws -> String {
        _ = try current(actor)
        guard let id, SharedRoutes.safeName(id), SharedRoutes.safeName(actor) else { throw SharedFailure("INVALID_REQUEST") }
        return actor + "/" + id
    }
    /// `Application Support/<kind>/<account>/<material>`: outside iCloud Drive, and only for the account signed in now.
    private func place(_ kind: String, actor: String, id: String?, ext: String) throws -> URL {
        _ = try current(actor)
        guard let id, SharedRoutes.safeName(id), SharedRoutes.safeName(actor) else { throw SharedFailure("INVALID_REQUEST") }
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let folder = base.appendingPathComponent(kind, isDirectory: true).appendingPathComponent(actor, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        return folder.appendingPathComponent(id).appendingPathExtension(ext)
    }
    private func inkFiles(_ actor: String, id: String?, epoch: Int?) throws -> SharedInkFiles {
        guard let epoch, epoch >= 0 else { throw SharedFailure("INVALID_REQUEST") }
        return SharedInkFiles(folder: try place("Shared", actor: actor, id: id, ext: "ink").appendingPathComponent(String(epoch), isDirectory: true))
    }
    /// `Application Support/Shelf`: one file for each material of the shelf, outside iCloud Drive.
    private func shelfFiles() throws -> SharedInkFiles {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return SharedInkFiles(folder: base.appendingPathComponent("Shelf", isDirectory: true))
    }
    /// Written to a new file which then takes the old one's place: a crash leaves the old or the new, never half.
    private func write(_ data: Data, to file: URL) throws {
        do { try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]) }
        catch { throw SharedFailure("JOURNAL_UNAVAILABLE") }
    }
}

/// One WebSocket of a shared material, with this device's sign-in on its opening request.
@MainActor
final class SharedSocket: NSObject, URLSessionWebSocketDelegate {
    private var task: URLSessionWebSocketTask?
    private var session: URLSession?
    private let request: URLRequest
    private let emit: @MainActor ([String: Any]) -> Void
    private var closed = false

    init(request: URLRequest, emit: @escaping @MainActor ([String: Any]) -> Void) {
        self.request = request
        self.emit = emit
    }
    func start() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: .main)
        let task = session.webSocketTask(with: request)
        // A whole document of 16 MiB in base64, as the desktop app accepts.
        task.maximumMessageSize = Int(Double(16 * 1024 * 1024) * 1.4)
        self.session = session
        self.task = task
        task.resume()
        receive()
    }
    func send(_ text: String) async throws {
        guard let task, !closed else { return }
        try await task.send(.string(text))
    }
    /// The service's network closes a connection on which nothing moves. The answer can be told more than once, or never.
    func ping() {
        guard !closed else { return }
        task?.sendPing { [weak self] error in
            if error != nil { Task { @MainActor in self?.finish(1006) } }
        }
    }
    func close(code: Int?) {
        guard !closed else { return }
        closed = true
        task?.cancel(with: URLSessionWebSocketTask.CloseCode(rawValue: code ?? 1000) ?? .normalClosure, reason: nil)
        session?.invalidateAndCancel()
    }
    private func receive() {
        task?.receive { [weak self] result in
            Task { @MainActor in
                guard let self, !self.closed else { return }
                switch result {
                case .success(.string(let text)):
                    self.emit(["event": "message", "data": text])
                    self.receive()
                case .success:
                    // The service sends text frames only.
                    self.finish(1003)
                case .failure:
                    let code = self.task?.closeCode ?? .invalid
                    self.finish(code == .invalid ? 1006 : code.rawValue)
                }
            }
        }
    }
    private func finish(_ code: Int) {
        guard !closed else { return }
        closed = true
        emit(["event": "close", "code": code])
        task?.cancel()
        session?.invalidateAndCancel()
    }
    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        MainActor.assumeIsolated { if !closed { emit(["event": "open"]) } }
    }
    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                                didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        MainActor.assumeIsolated { finish(closeCode.rawValue) }
    }
    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        // A refused upgrade never opened: the page sees an ordinary close and tries again later, as in a browser.
        MainActor.assumeIsolated { finish(1006) }
    }
}
