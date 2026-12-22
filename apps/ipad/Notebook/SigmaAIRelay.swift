import Foundation
import UIKit

/// SIGMA AI for a lasso selection. The page asks with words; this side sends them with the selection's picture and
/// the sign-in to the gateway, and hands the answer back as it arrives (`sigma-ai` events). No token, address or
/// picture other than the selection's leaves here.
@MainActor
final class SigmaAIRelay {
    weak var owner: NotebookController?
    private let account = AccountStore.shared
    private var asking = [String: Task<Void, Never>]()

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
            guard let id = body["request"] as? String, SharedRoutes.safeName(id), asking[id] == nil, asking.count < 4,
                  let system = body["system"] as? String, let turns = body["turns"] as? [[String: Any]] else {
                throw SharedFailure("INVALID_REQUEST")
            }
            // Only the selection the page was shown: its picture was made here, with the closed tapes left out.
            guard let selection = body["selection"] as? String, let owner, owner.selectionID == selection,
                  let image = owner.selectionImage, let picture = Self.picture(image) else { throw SharedFailure("SELECTION_GONE") }
            let tools = body["tools"] as? [[String: Any]] ?? []
            let payload = try SigmaAI.body(system: system, turns: turns, picture: picture, tools: tools)
            let (gateway, generation) = try current(actor)
            let authorization = try await signIn(actor, generation)
            var request = URLRequest(url: gateway.appendingPathComponent("chat/completions"))
            request.httpMethod = "POST"
            request.timeoutInterval = 90
            request.httpBody = payload
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            request.setValue(authorization, forHTTPHeaderField: "Authorization")
            asking[id] = Task { [weak self] in await self?.stream(request, id: id, generation: generation) }
            return NSNull()
        case "aiStop":
            if let id = body["request"] as? String { asking.removeValue(forKey: id)?.cancel() }
            return NSNull()
        default: throw SharedFailure("INVALID_REQUEST")
        }
    }

    /// A new page, a closed question or another account: nothing asked before goes on.
    func reset() {
        asking.values.forEach { $0.cancel() }
        asking.removeAll()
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

    private func stream(_ request: URLRequest, id: String, generation: Int) async {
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
                    guard received <= SigmaAI.maxOutput * 8 else { flush(); send(["end": "interrupted"]); return }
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
