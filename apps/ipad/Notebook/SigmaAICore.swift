import Foundation

/// Questions about a lasso selection or an answer written by hand, answered by SIGMA AI through its gateway
/// (docs/sigma-ai.md, 中継). The page sends the words of the conversation only, or with them the strokes they are about.
/// This side makes the pictures, of the selection and of the strokes, and adds the model and the sign-in, so the page
/// can neither send another picture nor reach another model or address.
enum SigmaAI {
    /// The gateway serves this model only (its `ALLOWED_MODELS`). It reads pictures.
    static let model = "deepseek/deepseek-v4.1-flash-1017"
    static let maxTurns = 24
    /// A problem with its solution goes with the answer to it (`grade.ts`), and is the longest of what is sent.
    static let maxText = 12_000
    static let maxSystem = 4000
    /// How long an answer may become, and how long where each row of a long answer is gone through.
    static let maxOutput = 4096, maxLongOutput = 16_384
    /// The longest side of the picture sent. Handwriting stays legible, and the request stays small.
    static let maxPicture: CGFloat = 1280
    /// The strokes of a picture which is made of them: far more than fit on a sheet.
    static let maxWriting = 4 * 1024 * 1024
    /// The tools the answer may call: each only adds a part to the note, and only after the person has seen it.
    /// Their definitions come from the page (the desktop's own), and the page runs them on its copy of the note.
    static let tools: Set<String> = ["insert_content", "insert_shape", "insert_table", "insert_graph"]
    static let maxTools = 64 * 1024
    static let maxCalls = 4
    static let maxArguments = 32 * 1024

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

    /// The chat request. Turns alternate, starting and ending with the person; the pictures go with the first one, in their order.
    /// An answer that called tools carries its `calls` and what came of each (`results`), in the order called.
    static func body(system: String, turns: [[String: Any]], pictures: [Data], tools: [[String: Any]] = [], long: Bool = false) throws -> Data {
        guard !system.isEmpty, system.count <= maxSystem, !turns.isEmpty, turns.count <= maxTurns, turns.count % 2 == 1, !pictures.isEmpty
        else { throw SharedFailure("INVALID_REQUEST") }
        var messages: [[String: Any]] = [["role": "system", "content": system]]
        for (index, turn) in turns.enumerated() {
            guard let role = turn["role"] as? String, role == (index % 2 == 0 ? "user" : "assistant"),
                  let text = turn["text"] as? String, text.count <= (role == "user" ? maxText : maxOutput * 4)
            else { throw SharedFailure("INVALID_REQUEST") }
            let calls = role == "assistant" ? try self.calls(turn["calls"]) : []
            guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !calls.isEmpty else { throw SharedFailure("INVALID_REQUEST") }
            if index == 0 {
                messages.append(["role": "user", "content": pictures.map { picture -> [String: Any] in
                    ["type": "image_url", "image_url": ["url": "data:image/png;base64," + picture.base64EncodedString()]]
                } + [["type": "text", "text": text]]])
            } else if calls.isEmpty {
                messages.append(["role": role, "content": text])
            } else {
                messages.append(["role": "assistant", "content": text, "tool_calls": calls.map { call in
                    ["id": call.id, "type": "function", "function": ["name": call.name, "arguments": call.arguments]]
                }])
                let results = turn["results"] as? [[String: Any]] ?? []
                for call in calls {
                    let result = results.first { $0["id"] as? String == call.id }?["text"] as? String ?? "Not inserted."
                    guard result.count <= maxText else { throw SharedFailure("INVALID_REQUEST") }
                    messages.append(["role": "tool", "tool_call_id": call.id, "content": result])
                }
            }
        }
        var request: [String: Any] = ["model": model, "messages": messages, "stream": true, "max_tokens": long ? maxLongOutput : maxOutput]
        if !tools.isEmpty {
            let definitions = try tools.map { tool -> [String: Any] in
                guard tool["type"] as? String == "function", let function = tool["function"] as? [String: Any],
                      let name = function["name"] as? String, self.tools.contains(name),
                      function["description"] is String, function["parameters"] is [String: Any]
                else { throw SharedFailure("INVALID_REQUEST") }
                return ["type": "function", "function": function]
            }
            guard Set(definitions.compactMap { ($0["function"] as? [String: Any])?["name"] as? String }).count == definitions.count,
                  let size = try? JSONSerialization.data(withJSONObject: definitions).count, size <= maxTools
            else { throw SharedFailure("INVALID_REQUEST") }
            request["tools"] = definitions
            request["tool_choice"] = "auto"
        }
        return try JSONSerialization.data(withJSONObject: request)
    }

    struct Call: Equatable { let id: String; let name: String; let arguments: String }
    /// The tool calls of an answer, as the page gives them back: named tools only, each with JSON arguments.
    static func calls(_ value: Any?) throws -> [Call] {
        guard let value, !(value is NSNull) else { return [] }
        guard let list = value as? [[String: Any]], list.count <= maxCalls else { throw SharedFailure("INVALID_REQUEST") }
        return try list.map { item in
            guard let id = item["id"] as? String, id.range(of: "^[A-Za-z0-9_.:-]{1,96}$", options: .regularExpression) != nil,
                  let name = item["name"] as? String, tools.contains(name),
                  let arguments = item["arguments"] as? String, arguments.utf8.count <= maxArguments,
                  (try? JSONSerialization.jsonObject(with: Data(arguments.utf8))) is [String: Any]
            else { throw SharedFailure("INVALID_REQUEST") }
            return Call(id: id, name: name, arguments: arguments)
        }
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

    /// Reads the gateway's server-sent events (OpenAI chat chunks) line by line. Text is passed on as it comes;
    /// tool calls are put together from their pieces and given whole, once the answer is complete (`calls`).
    struct Stream {
        enum Event: Equatable { case text(String), building, finished, failed(String) }
        private(set) var ended = false
        /// The model said it was done (`finish_reason`), even if the closing `[DONE]` did not arrive.
        private(set) var complete = false
        private var pieces: [Int: (id: String, name: String, arguments: String)] = [:]
        private var size = 0
        mutating func read(_ line: String) -> Event? {
            guard !ended, line.hasPrefix("data:") else { return nil }
            let data = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
            if data == "[DONE]" { ended = true; return .finished }
            guard let chunk = try? JSONSerialization.jsonObject(with: Data(data.utf8)) as? [String: Any] else { return nil }
            if chunk["error"] != nil { ended = true; return .failed("UPSTREAM_ERROR") }
            guard let choice = (chunk["choices"] as? [[String: Any]])?.first else { return nil }
            let delta = choice["delta"] as? [String: Any]
            let text = delta?["content"] as? String
            var started = false
            for piece in delta?["tool_calls"] as? [[String: Any]] ?? [] {
                guard let index = piece["index"] as? Int, (0..<SigmaAI.maxCalls).contains(index) else { continue }
                let function = piece["function"] as? [String: Any]
                var call = pieces[index] ?? (id: "", name: "", arguments: "")
                started = started || pieces[index] == nil
                if let id = piece["id"] as? String { call.id += id }
                if let name = function?["name"] as? String { call.name += name }
                if let arguments = function?["arguments"] as? String { call.arguments += arguments; size += arguments.utf8.count }
                pieces[index] = call
            }
            if size > SigmaAI.maxArguments * SigmaAI.maxCalls { ended = true; return .failed("UPSTREAM_ERROR") }
            if let reason = choice["finish_reason"] as? String {
                if reason == "error" { ended = true; return .failed("UPSTREAM_ERROR") }
                complete = true
            }
            if let text, !text.isEmpty { return .text(text) }
            return started ? .building : nil
        }
        /// The tools the complete answer called, in order. A call to another tool, or with arguments that are
        /// not a JSON object, is left out: the page is told of none but the calls it can run.
        var calls: [[String: Any]] {
            guard complete || ended else { return [] }
            return pieces.keys.sorted().compactMap { index in
                let call = pieces[index]!
                guard let found = try? SigmaAI.calls([["id": call.id.isEmpty ? "call_\(index)" : call.id, "name": call.name,
                                                      "arguments": call.arguments.isEmpty ? "{}" : call.arguments]]).first
                else { return nil }
                return ["id": found.id, "name": found.name, "arguments": found.arguments]
            }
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
