import UIKit
import WebKit

extension People {
    static let shared = People(
        root: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("People", isDirectory: true),
        fetch: { source, actor in
            let account = AccountStore.shared, generation = account.generation
            guard let config = account.config else { throw SharedFailure("COLLABORATION_NOT_CONFIGURED") }
            var request: URLRequest
            switch source {
            case .service(let route):
                request = URLRequest(url: URL(string: config.apiURL.absoluteString + route)!)
                request.setValue(try await account.keeper.authorization(for: actor), forHTTPHeaderField: "Authorization")
            // Google does not learn who asks.
            case .photo(let address): request = URLRequest(url: address)
            }
            request.timeoutInterval = 15
            let (data, response) = try await account.network.data(for: request)
            guard generation == account.generation, (response as? HTTPURLResponse)?.statusCode == 200 else { throw SharedFailure("NOT_FOUND") }
            return data
        },
        changed: { NotificationCenter.default.post(name: AccountStore.changed, object: nil) })
}

/// Answers the address which the page has for a picture, the same as on the desktop (`collaborationAvatarSource`).
@MainActor
final class PeopleBridge: NSObject, WKURLSchemeHandler {
    static let scheme = "sigma-collaboration-profile"
    private var reads = [ObjectIdentifier: Task<Void, Never>]()

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, let picture = Picture(url) else { task.didFailWithError(URLError(.badURL)); return }
        let id = ObjectIdentifier(task)
        reads[id] = Task {
            let data = await People.shared.data(for: picture)
            // A task which was stopped must not be answered.
            guard reads.removeValue(forKey: id) != nil else { return }
            guard let data, let type = Picture.type(of: data) else { task.didFailWithError(URLError(.fileDoesNotExist)); return }
            task.didReceive(URLResponse(url: url, mimeType: type, expectedContentLength: data.count, textEncodingName: nil))
            task.didReceive(data)
            task.didFinish()
        }
    }
    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        reads.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }
}
