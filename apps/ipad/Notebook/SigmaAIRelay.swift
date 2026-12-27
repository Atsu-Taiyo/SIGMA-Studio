import Foundation
import UIKit

/// SIGMA AI for a lasso selection or an answer written by hand. The page asks with words, about the selection it was
/// shown, about some strokes of the note, or about both; this side sends them with the pictures and the sign-in to the
/// gateway, and hands the answer back as it arrives (`sigma-ai` events). All pictures are made here: no token, address
/// or other picture leaves.
@MainActor
final class SigmaAIRelay {
    weak var owner: NotebookController?
    private let account = AccountStore.shared
    /// A request from the moment the page makes it: one which is stopped before it is sent is not sent any more.
    private struct Request { let selection: Bool; var task: Task<Void, Never>? }
    private var asking = [String: Request]()

    func handle(_ method: String, _ body: [String: Any]) async throws -> Any {
        let actor = body["actorId"] as? String ?? ""
        switch method {
        case "aiUsage":
            let (gateway, generation) = try current(actor)
            var request = URLRequest(url: gateway.appendingPathComponent("usage"))
            request.timeoutInterval = 20
            let authorization = try await signIn(actor, generation)
            request.setValue(authorization, forHTTPHeaderField: "Authorization")
            let (data, response): (Data, URLResponse)
            do { (data, response) = try await account.network.data(for: request) }
            catch { throw SharedFailure("NETWORK_UNAVAILABLE") }
            guard generation == account.generation else { throw SharedFailure("ACCOUNT_CHANGED") }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard data.count <= 64 * 1024 else { throw SharedFailure("RESPONSE_LIMIT") }
            return (200...299).contains(status) ? ["status": status, "body": String(data: data, encoding: .utf8) ?? ""]
                : SigmaAI.refusal(status: status, body: data)
        case "aiAsk":
            guard let id = body["request"] as? String, SharedRoutes.safeName(id), asking[id] == nil,
                  let system = body["system"] as? String, let turns = body["turns"] as? [[String: Any]] else {
                throw SharedFailure("INVALID_REQUEST")
            }
            // The formulas of a page may be read one after the other, each while the ones before it are still on their way.
            guard asking.count < 8 else { throw SharedFailure("RATE_LIMITED") }
            asking[id] = Request(selection: body["selection"] != nil)
            do {
                let long = body["long"] as? Bool == true
                let (request, generation) = try await request(actor, system: system, turns: turns, body, long: long)
                guard asking[id] != nil else { throw SharedFailure("REQUEST_STOPPED") }
                asking[id]?.task = Task { [weak self] in
                    await self?.stream(request, id: id, generation: generation, longest: (long ? SigmaAI.maxLongOutput : SigmaAI.maxOutput) * 8)
                }
            } catch {
                asking[id] = nil
                throw error
            }
            return NSNull()
        case "aiStop":
            if let id = body["request"] as? String { asking.removeValue(forKey: id)?.task?.cancel() }
            return NSNull()
        default: throw SharedFailure("INVALID_REQUEST")
        }
    }

    /// A new page or another account: nothing asked before goes on.
    func reset() { stop { _ in true } }
    /// The selection is closed, and the questions about it with it. Strokes which are being read are not part of it.
    func closeSelection() { stop(\.selection) }
    private func stop(_ which: (Request) -> Bool) {
        for (id, request) in asking where which(request) {
            request.task?.cancel()
            asking[id] = nil
        }
    }

    private func request(_ actor: String, system: String, turns: [[String: Any]], _ body: [String: Any], long: Bool) async throws -> (URLRequest, Int) {
        let pictures = try await pictures(body), tools = body["tools"] as? [[String: Any]] ?? []
        let payload = try SigmaAI.body(system: system, turns: turns, pictures: pictures, tools: tools, long: long)
        let (gateway, generation) = try current(actor)
        let authorization = try await signIn(actor, generation)
        var request = URLRequest(url: gateway.appendingPathComponent("chat/completions"))
        request.httpMethod = "POST"
        request.timeoutInterval = 90
        request.httpBody = payload
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.setValue(authorization, forHTTPHeaderField: "Authorization")
        return (request, generation)
    }

    private func current(_ actor: String) throws -> (URL, Int) {
        guard account.config != nil, let gateway = SigmaAIService.gateway else { throw SharedFailure("AI_NOT_CONFIGURED") }
        guard let user = account.user else { throw SharedFailure("AUTH_REQUIRED") }
        guard user.id == actor else { throw SharedFailure("ACCOUNT_CHANGED") }
        return (gateway, account.generation)
    }
    private func signIn(_ actor: String, _ generation: Int) async throws -> String {
        let authorization = try await account.keeper.authorization(for: actor)
        guard generation == account.generation, account.user?.id == actor else { throw SharedFailure("ACCOUNT_CHANGED") }
        return authorization
    }

    private func stream(_ request: URLRequest, id: String, generation: Int, longest: Int) async {
        var received = 0
        var pending = ""
        var flushed = Date()
        let send = { [weak self] (detail: [String: Any]) in
            guard let self, self.account.generation == generation else { return }
            var detail = detail
            detail["request"] = id
            self.owner?.dispatch("sigma-ai", detail)
        }
        let flush = {
            guard !pending.isEmpty else { return }
            send(["text": pending])
            pending = ""
            flushed = Date()
        }
        /// A complete answer: the tools it called (whole), then its end.
        let finish = { (reader: SigmaAI.Stream) in
            let calls = reader.calls
            if !calls.isEmpty { send(["calls": calls]) }
            send(["end": "done"])
        }
        defer { if asking[id] != nil { asking[id] = nil } }
        do {
            let (bytes, response) = try await account.network.bytes(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard (200...299).contains(status) else {
                var body = Data()
                for try await byte in bytes { body.append(byte); if body.count >= 64 * 1024 { break } }
                var detail = SigmaAI.refusal(status: status, body: body)
                detail["end"] = "refused"
                send(detail)
                return
            }
            var reader = SigmaAI.Stream()
            for try await line in bytes.lines {
                guard account.generation == generation else { return }
                switch reader.read(line) {
                case .text(let text)?:
                    received += text.count
                    guard received <= longest else { flush(); send(["end": "interrupted"]); return }
                    pending += text
                    if Date().timeIntervalSince(flushed) > 0.06 { flush() }
                case .building?: flush(); send(["building": true])
                case .finished?: flush(); finish(reader); return
                case .failed(let code)?: flush(); send(["end": "failed", "code": code]); return
                case nil: break
                }
            }
            flush()
            if reader.complete { finish(reader) } else { send(["end": "interrupted"]) }
        } catch {
            flush()
            if Task.isCancelled { send(["end": "stopped"]); return }
            send(received > 0 ? ["end": "interrupted"] : ["end": "failed", "code": "NETWORK_UNAVAILABLE"])
        }
    }

    /// What the question is about: the selection first, then the strokes. The page names it, and does not give a picture itself.
    private func pictures(_ body: [String: Any]) async throws -> [Data] {
        let writing = body["writing"] as? String
        var pictures = [Data]()
        if writing == nil || body["selection"] != nil {
            // Only the selection the page was shown: its picture was made here, with the closed tapes left out.
            guard let selection = body["selection"] as? String, let owner, owner.selectionID == selection,
                  let image = owner.selectionImage, let picture = Self.picture(image) else { throw SharedFailure("SELECTION_GONE") }
            pictures.append(picture)
        }
        guard let writing else { return pictures }
        // Strokes of the note: what lies around, between or under them on the page is not in the picture.
        guard writing.utf8.count <= SigmaAI.maxWriting else { throw SharedFailure("INVALID_REQUEST") }
        let drawn = await Task.detached(priority: .userInitiated) { () -> [Data]? in
            guard let own = try? JSONDecoder().decode(Handwriting.self, from: Data(writing.utf8)) else { return nil }
            let images = own.rows.map { InkPicture.rows(own.strokes, $0, longest: SigmaAI.maxPicture) } ?? InkPicture.whole(own.strokes, longest: SigmaAI.maxPicture).map { [$0] }
            return images?.compactMap { UIImage(cgImage: $0).pngData() }
        }.value
        guard let drawn, !drawn.isEmpty else { throw SharedFailure("INVALID_REQUEST") }
        return pictures + drawn
    }

    /// The selection as sent: no wider than `SigmaAI.maxPicture`, on white.
    static func picture(_ image: UIImage) -> Data? {
        let size = image.size
        guard size.width > 0, size.height > 0 else { return nil }
        let factor = min(1, SigmaAI.maxPicture / max(size.width * image.scale, size.height * image.scale))
        let target = CGSize(width: max(1, (size.width * image.scale * factor).rounded()),
                            height: max(1, (size.height * image.scale * factor).rounded()))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: target, format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: target))
            image.draw(in: CGRect(origin: .zero, size: target))
        }.pngData()
    }
}
