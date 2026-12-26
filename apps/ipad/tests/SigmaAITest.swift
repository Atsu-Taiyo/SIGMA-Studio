import Foundation

// xcrun swiftc -parse-as-library apps/ipad/Notebook/AccountCore.swift apps/ipad/Notebook/SigmaAICore.swift \
//   apps/ipad/tests/SigmaAITest.swift -o tmp/ipad/sigma-ai-test && tmp/ipad/sigma-ai-test
@main
struct SigmaAITest {
    static func main() throws {
        // The gateway: https, or loopback in a development build, and the /v1 base.
        precondition(SigmaAI.gateway("https://gateway.example.test/v1/", loopback: false)?.absoluteString == "https://gateway.example.test/v1")
        precondition(SigmaAI.gateway("http://127.0.0.1:8799/v1", loopback: false) == nil)
        precondition(SigmaAI.gateway("http://127.0.0.1:8799/v1", loopback: true) != nil)
        precondition(SigmaAI.gateway("http://gateway.example.test/v1", loopback: true) == nil)
        precondition(SigmaAI.gateway("https://gateway.example.test", loopback: false) == nil)
        precondition(SigmaAI.gateway("https://user:pass@gateway.example.test/v1", loopback: false) == nil)
        precondition(SigmaAI.gateway("https://gateway.example.test/v1?x=1", loopback: false) == nil)
        precondition(SigmaAI.gateway(nil, loopback: true) == nil)

        // The request: the fixed model, streamed, the pictures with the first question only.
        let picture = Data([0x89, 0x50, 0x4e, 0x47])
        let data = try SigmaAI.body(system: "system", turns: [
            ["role": "user", "text": "解き方を教えて"], ["role": "assistant", "text": "まず…"], ["role": "user", "text": "続き"],
        ], pictures: [picture])
        let body = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        precondition(body["model"] as? String == SigmaAI.model && body["stream"] as? Bool == true)
        precondition(body["max_tokens"] as? Int == SigmaAI.maxOutput)
        let messages = body["messages"] as! [[String: Any]]
        precondition(messages.map { $0["role"] as! String } == ["system", "user", "assistant", "user"])
        let first = messages[1]["content"] as! [[String: Any]]
        precondition((first[0]["image_url"] as! [String: Any])["url"] as? String == "data:image/png;base64," + picture.base64EncodedString())
        precondition(first[1]["text"] as? String == "解き方を教えて")
        precondition(messages[3]["content"] as? String == "続き")
        precondition(!String(data: data, encoding: .utf8)!.contains("Bearer"))

        // An answer which was written by hand: all of its pictures, in their order, before what is said about them, and room for a long reply.
        let other = Data([1, 2, 3])
        let marking = try JSONSerialization.jsonObject(with: SigmaAI.body(system: "system", turns: [["role": "user", "text": "問題と模範解答"]],
                                                                          pictures: [picture, other], long: true)) as! [String: Any]
        let parts = (marking["messages"] as! [[String: Any]])[1]["content"] as! [[String: Any]]
        precondition(parts.map { $0["type"] as! String } == ["image_url", "image_url", "text"])
        precondition(parts.prefix(2).map { ($0["image_url"] as! [String: Any])["url"] as! String } == [picture, other].map { "data:image/png;base64," + $0.base64EncodedString() })
        precondition(marking["max_tokens"] as? Int == SigmaAI.maxLongOutput && SigmaAI.maxLongOutput > SigmaAI.maxOutput)

        // Only alternating turns that start and end with the person, within the limits.
        let refused: [[[String: Any]]] = [
            [], [["role": "assistant", "text": "x"]], [["role": "user", "text": "a"], ["role": "assistant", "text": "b"]],
            [["role": "user", "text": "  "]], [["role": "system", "text": "x"]],
            [["role": "user", "text": String(repeating: "あ", count: SigmaAI.maxText + 1)]],
            Array(repeating: ["role": "user", "text": "a"], count: 1) + Array(repeating: [["role": "assistant", "text": "b"], ["role": "user", "text": "a"]], count: 12).flatMap { $0 },
        ]
        for turns in refused {
            do { _ = try SigmaAI.body(system: "s", turns: turns, pictures: [picture]); preconditionFailure("accepted \(turns.count) turns") }
            catch let failure as SharedFailure { precondition(failure.code == "INVALID_REQUEST") }
        }
        do { _ = try SigmaAI.body(system: "", turns: [["role": "user", "text": "a"]], pictures: [picture]); preconditionFailure("no system") }
        catch is SharedFailure {}
        do { _ = try SigmaAI.body(system: "s", turns: [["role": "user", "text": "a"]], pictures: []); preconditionFailure("no picture") }
        catch is SharedFailure {}

        // Refusals: the gateway's code and the reset time, nothing else.
        let limit = SigmaAI.refusal(status: 402, body: Data(#"{"error":{"code":"USAGE_LIMIT_REACHED","message":"m","resetsAt":"2026-12-29T03:00:00.000Z"}}"#.utf8))
        precondition(limit["code"] as? String == "USAGE_LIMIT_REACHED" && limit["resetsAt"] as? String == "2026-12-29T03:00:00.000Z")
        precondition(limit["message"] == nil && limit["status"] as? Int == 402)
        precondition(SigmaAI.refusal(status: 401, body: Data("<html>".utf8))["code"] as? String == "UNAUTHORIZED")
        precondition(SigmaAI.refusal(status: 403, body: Data())["code"] as? String == "PRO_REQUIRED")
        precondition(SigmaAI.refusal(status: 500, body: Data(#"{"error":{"code":"lower case <b>"}}"#.utf8))["code"] as? String == "GATEWAY_ERROR")
        precondition(SigmaAI.refusal(status: 402, body: Data(#"{"error":{"code":"USAGE_LIMIT_REACHED","resetsAt":"soon"}}"#.utf8))["resetsAt"] == nil)

        // The stream: words as they come, the end, a cut-off answer, an error in the middle.
        var stream = SigmaAI.Stream()
        precondition(stream.read(": OPENROUTER PROCESSING") == nil)
        precondition(stream.read(#"data: {"choices":[{"delta":{"content":"$x"},"finish_reason":null}]}"#) == .text("$x"))
        precondition(stream.read(#"data: {"choices":[{"delta":{"reasoning":"..."}}]}"#) == nil)
        precondition(stream.read("data: not json") == nil && !stream.complete)
        precondition(stream.read(#"data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"cost":0.1}}"#) == nil && stream.complete)
        precondition(stream.read("data: [DONE]") == .finished && stream.read(#"data: {"choices":[{"delta":{"content":"late"}}]}"#) == nil)
        var failing = SigmaAI.Stream()
        precondition(failing.read(#"data: {"error":{"message":"upstream"}}"#) == .failed("UPSTREAM_ERROR"))
        var cut = SigmaAI.Stream()
        _ = cut.read(#"data: {"choices":[{"delta":{"content":"half"}}]}"#)
        precondition(!cut.complete && !cut.ended)
        precondition(cut.calls.isEmpty)

        // Tools: the page's definitions of the insert tools only, and the calls of an answer with what came of them.
        let graph: [String: Any] = ["type": "function", "function": ["name": "insert_graph", "description": "Insert a graph.",
                                                                     "parameters": ["type": "object", "properties": [:]]]]
        let unknown: [String: Any] = ["type": "function", "function": ["name": "delete_block", "description": "x", "parameters": ["type": "object"]]]
        let calling = try SigmaAI.body(system: "system", turns: [
            ["role": "user", "text": "グラフにする"],
            ["role": "assistant", "text": "", "calls": [["id": "call_1", "name": "insert_graph", "arguments": #"{"curves":[]}"#]],
             "results": [["id": "call_1", "text": "Shown to the person as a preview; not inserted yet."]]],
            ["role": "user", "text": "もっと広く"],
        ], pictures: [picture], tools: [graph])
        let sent = try JSONSerialization.jsonObject(with: calling) as! [String: Any]
        precondition((sent["tools"] as! [[String: Any]]).count == 1 && sent["tool_choice"] as? String == "auto")
        let said = sent["messages"] as! [[String: Any]]
        precondition(said.map { $0["role"] as! String } == ["system", "user", "assistant", "tool", "user"])
        precondition(((said[2]["tool_calls"] as! [[String: Any]])[0]["function"] as! [String: Any])["name"] as? String == "insert_graph")
        precondition(said[3]["tool_call_id"] as? String == "call_1")
        precondition(body["tools"] == nil)
        for bad in [
            { _ = try SigmaAI.body(system: "s", turns: [["role": "user", "text": "q"]], pictures: [picture], tools: [unknown]) },
            { _ = try SigmaAI.body(system: "s", turns: [["role": "user", "text": "q"]], pictures: [picture], tools: [graph, graph]) },
            { _ = try SigmaAI.body(system: "s", turns: [["role": "user", "text": "q"],
                ["role": "assistant", "text": "", "calls": [["id": "c", "name": "delete_block", "arguments": "{}"]]], ["role": "user", "text": "q"]],
                pictures: [picture]) },
            { _ = try SigmaAI.body(system: "s", turns: [["role": "user", "text": "q"],
                ["role": "assistant", "text": "", "calls": [["id": "c", "name": "insert_graph", "arguments": "[1]"]]], ["role": "user", "text": "q"]],
                pictures: [picture]) },
            { _ = try SigmaAI.body(system: "s", turns: [["role": "user", "text": "q"], ["role": "assistant", "text": " "], ["role": "user", "text": "q"]],
                pictures: [picture]) },
        ] as [() throws -> Void] {
            var refused = false
            do { try bad() } catch { refused = true }
            precondition(refused)
        }

        // A tool call arrives in pieces, and is given whole once the answer is complete.
        var tool = SigmaAI.Stream()
        precondition(tool.read(#"data: {"choices":[{"delta":{"content":"グラフにします。"}}]}"#) == .text("グラフにします。"))
        precondition(tool.read(#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_9","function":{"name":"insert_graph","arguments":"{\"cur"}}]}}]}"#) == .building)
        precondition(tool.read(#"data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"ves\":[]}"}}]}}]}"#) == nil)
        precondition(tool.calls.isEmpty)
        precondition(tool.read(#"data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_x","function":{"name":"delete_block","arguments":"{}"}}]}}]}"#) == .building)
        precondition(tool.read(#"data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#) == nil && tool.complete)
        let whole = tool.calls
        precondition(whole.count == 1 && whole[0]["id"] as? String == "call_9" && whole[0]["arguments"] as? String == #"{"curves":[]}"#)
        print("SigmaAITest: ok")
    }
}
