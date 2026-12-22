import Foundation

/// Questions about a lasso selection, answered by SIGMA AI through its gateway (docs/sigma-ai.md, 中継).
/// The page sends the words of the conversation only. This side adds the selection's picture, the model and the
/// sign-in, so the page can neither send another picture nor reach another model or address.
enum SigmaAI {
    /// The gateway serves this model only (its `ALLOWED_MODELS`). It reads pictures.
    static let model = "deepseek/deepseek-v4.1-flash-1017"
    static let maxTurns = 24
    static let maxText = 4000
    static let maxSystem = 4000
    static let maxOutput = 4096
    /// The longest side of the picture sent. Handwriting stays legible, and the request stays small.
    static let maxPicture: CGFloat = 1280

    /// The gateway's base address, ending in `/v1`: https, or a loopback address in a development build.
    static func gateway(_ address: String?, loopback: Bool) -> URL? {
        guard var text = address?.trimmingCharacters(in: .whitespaces), !text.isEmpty else { return nil }
        while text.hasSuffix("/") { text.removeLast() }
        guard let parts = URLComponents(string: text), let host = parts.host, !host.isEmpty, parts.user == nil,
              parts.password == nil, parts.query == nil, parts.fragment == nil, parts.path.hasSuffix("/v1") else { return nil }
        if parts.scheme == "https" || (loopback && parts.scheme == "http" && ["127.0.0.1", "localhost"].contains(host)) {
            return parts.url
        }
        return nil
    }

    /// The chat request. Turns alternate, starting and ending with the person; the picture goes with the first one.
    static func body(system: String, turns: [[String: Any]], picture: Data) throws -> Data {
        guard !system.isEmpty, system.count <= maxSystem, !turns.isEmpty, turns.count <= maxTurns, turns.count % 2 == 1
        else { throw SharedFailure("INVALID_REQUEST") }
        var messages: [[String: Any]] = [["role": "system", "content": system]]
        for (index, turn) in turns.enumerated() {
            guard let role = turn["role"] as? String, role == (index % 2 == 0 ? "user" : "assistant"),
                  let text = turn["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  text.count <= (role == "user" ? maxText : maxOutput * 4) else { throw SharedFailure("INVALID_REQUEST") }
            if index == 0 {
                messages.append(["role": "user", "content": [
                    ["type": "image_url", "image_url": ["url": "data:image/png;base64," + picture.base64EncodedString()]],
                    ["type": "text", "text": text],
                ]])
            } else {
                messages.append(["role": role, "content": text])
            }
        }
        return try JSONSerialization.data(withJSONObject: [
            "model": model, "messages": messages, "stream": true, "max_tokens": maxOutput,
        ] as [String: Any])
    }

    /// What a refusal tells the page: its status, the gateway's code and, for a used-up allowance, when it returns.
    static func refusal(status: Int, body: Data) -> [String: Any] {
        var result: [String: Any] = ["status": status]
        let error = (try? JSONSerialization.jsonObject(with: body.prefix(64 * 1024)) as? [String: Any])?["error"] as? [String: Any]
        if let code = error?["code"] as? String, code.range(of: "^[A-Z][A-Z0-9_]{0,63}$", options: .regularExpression) != nil {
            result["code"] = code
        } else {
            result["code"] = status == 401 ? "UNAUTHORIZED" : status == 402 ? "USAGE_LIMIT_REACHED" : status == 403 ? "PRO_REQUIRED"
                : status == 429 ? "RATE_LIMITED" : "GATEWAY_ERROR"
        }
        if let resets = error?["resetsAt"] as? String, ISO8601DateFormatter.withFractions.date(from: resets) != nil
            || ISO8601DateFormatter().date(from: resets) != nil {
            result["resetsAt"] = resets
        }
        return result
    }

    /// Reads the gateway's server-sent events (OpenAI chat chunks) line by line.
    struct Stream {
        enum Event: Equatable { case text(String), finished, failed(String) }
        private(set) var ended = false
        /// The model said it was done (`finish_reason`), even if the closing `[DONE]` did not arrive.
        private(set) var complete = false
        mutating func read(_ line: String) -> Event? {
            guard !ended, line.hasPrefix("data:") else { return nil }
            let data = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
            if data == "[DONE]" { ended = true; return .finished }
            guard let chunk = try? JSONSerialization.jsonObject(with: Data(data.utf8)) as? [String: Any] else { return nil }
            if chunk["error"] != nil { ended = true; return .failed("UPSTREAM_ERROR") }
            guard let choice = (chunk["choices"] as? [[String: Any]])?.first else { return nil }
            let text = (choice["delta"] as? [String: Any])?["content"] as? String
            if let reason = choice["finish_reason"] as? String {
                if reason == "error" { ended = true; return .failed("UPSTREAM_ERROR") }
                complete = true
            }
            return text.flatMap { $0.isEmpty ? nil : .text($0) }
        }
    }
}

extension ISO8601DateFormatter {
    static let withFractions: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
}
