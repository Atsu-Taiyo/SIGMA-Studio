import Foundation
import Security
import AuthenticationServices
import UIKit

/// The sign-in lives in the keychain of this iPad only: not synchronized, not restored on another device.
enum AccountKeychain {
    static let service = "com.chocoschools.sigma.note.account"
    static let account = "session"
    private static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
         kSecAttrAccount as String: account, kSecAttrSynchronizable as String: false]
    }
    static func read() -> AccountSession? {
        var item: CFTypeRef?
        var lookup = query
        lookup[kSecReturnData as String] = true
        lookup[kSecMatchLimit as String] = kSecMatchLimitOne
        guard SecItemCopyMatching(lookup as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(AccountSession.self, from: data)
    }
    static func write(_ session: AccountSession?) throws {
        guard let session else {
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw SharedFailure("SECURE_STORAGE_UNAVAILABLE") }
            return
        }
        let data = try JSONEncoder().encode(session)
        let update: [String: Any] = [kSecValueData as String: data,
                                     kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            var add = query
            add.merge(update) { $1 }
            status = SecItemAdd(add as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw SharedFailure("SECURE_STORAGE_UNAVAILABLE") }
    }
}

/// Where the shared service is. The values come from the build (`SIGMA_COLLABORATION_URL`, `SIGMA_SUPABASE_URL`,
/// `SIGMA_SUPABASE_ANON_KEY`), never from the source. Without them, the iPad has no sign-in at all.
enum SigmaService {
    static let config: SigmaServiceConfig? = {
        let info = Bundle.main.infoDictionary ?? [:]
        var api = info["SigmaCollaborationURL"] as? String, auth = info["SigmaSupabaseURL"] as? String
        var key = info["SigmaSupabaseAnonKey"] as? String
        var loopback = false
        #if DEBUG
        loopback = true
        // A simulator test points the app at a local backend without a new build.
        let environment = ProcessInfo.processInfo.environment
        api = environment["SIGMA_COLLABORATION_URL"] ?? api
        auth = environment["SIGMA_SUPABASE_URL"] ?? auth
        key = environment["SIGMA_SUPABASE_ANON_KEY"] ?? key
        #endif
        return SigmaServiceConfig.make(api: api, auth: auth, key: key, loopback: loopback)
    }()
}

/// Where SIGMA AI's gateway is (`SIGMA_AI_GATEWAY_URL`, ending in `/v1`). It takes the same sign-in.
enum SigmaAIService {
    static let gateway: URL? = {
        var address = Bundle.main.infoDictionary?["SigmaAIGatewayURL"] as? String
        var loopback = false
        #if DEBUG
        loopback = true
        address = ProcessInfo.processInfo.environment["SIGMA_AI_GATEWAY_URL"] ?? address
        #endif
        return SigmaAI.gateway(address, loopback: loopback)
    }()
}

/// Shared by every window of the app: one sign-in, one refresh at a time.
@MainActor
final class AccountStore: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = AccountStore()
    static let changed = Notification.Name("NotebookAccountChanged")
    /// A sign-in needs the page, so an installation which has one has the data of a web view. The app asks for this
    /// before it makes the first one (`SigmaStudio.init`).
    static let ownsSignIn = Installation.owns(.standard, usedBefore: FileManager.default.fileExists(
        atPath: URL.libraryDirectory.appending(path: "WebKit").path), forget: { try AccountKeychain.write(nil) })
    let config = SigmaService.config
    private(set) var user: AccountUser? {
        didSet {
            if oldValue?.id != user?.id {
                CoverCache.device.retainShared(actor: user?.id)
                People.shared.open(user?.id)
                FontBridge.shared.accountChanged()
                NotificationCenter.default.post(name: Self.changed, object: self)
            }
        }
    }
    private var signingIn: ASWebAuthenticationSession?
    private weak var anchor: UIWindow?
    /// Bumped whenever the account changes, so that late answers for the previous one are dropped.
    private(set) var generation = 0
    let keeper: SessionKeeper
    /// Requests do not follow redirects, and keep no cookies or cache.
    let network: URLSession

    override init() {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForRequest = 20
        let network = URLSession(configuration: configuration, delegate: NoRedirects(), delegateQueue: nil)
        self.network = network
        let stored = config == nil || !Self.ownsSignIn ? nil : AccountKeychain.read()
        let authURL = config?.authURL, key = config?.publicKey ?? ""
        keeper = SessionKeeper(session: stored, exchange: { route, body in
            guard let authURL else { throw SharedFailure("COLLABORATION_NOT_CONFIGURED") }
            var request = URLRequest(url: URL(string: authURL.absoluteString + "/auth/v1" + route)!)
            request.httpMethod = "POST"
            request.setValue(key, forHTTPHeaderField: "apikey")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.timeoutInterval = 15
            let (data, response): (Data, URLResponse)
            do { (data, response) = try await network.data(for: request) }
            catch { throw SharedFailure("NETWORK_UNAVAILABLE") }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if (500...599).contains(status) { throw SharedFailure("AUTH_SERVICE_UNAVAILABLE") }
            if status == 429 { throw SharedFailure("AUTH_RATE_LIMIT") }
            guard (200...299).contains(status), data.count <= 256 * 1024 else { throw SharedFailure("AUTH_FAILED") }
            return data
        }, persist: { session in
            try await MainActor.run { try AccountKeychain.write(session) }
        })
        user = stored?.user
        super.init()
        CoverCache.device.retainShared(actor: user?.id)
        People.shared.open(user?.id)
    }

    var page: [String: Any] {
        ["configured": config != nil, "ai": config != nil && SigmaAIService.gateway != nil,
         "user": user.map { ($0.page as [String: Any]).merging(People.shared.page) { _, own in own } as Any } ?? NSNull()]
    }

    func signIn(from window: UIWindow?) async throws -> AccountUser {
        guard let config else { throw SharedFailure("COLLABORATION_NOT_CONFIGURED") }
        guard signingIn == nil else { throw SharedFailure("AUTH_IN_PROGRESS") }
        anchor = window
        let verifier = SignInFlow.verifier()
        let url = SignInFlow.authorizeURL(config, challenge: SignInFlow.challenge(for: verifier))
        let returned: URL = try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: url, callback: .customScheme(SignInFlow.scheme)) { url, error in
                if let url { continuation.resume(returning: url) }
                else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { continuation.resume(throwing: SharedFailure("AUTH_CANCELLED")) }
                else { continuation.resume(throwing: SharedFailure("AUTH_FAILED")) }
            }
            session.presentationContextProvider = self
            // Lets the sign-in reuse the Google account of Safari. Another account is one tap away (`select_account`).
            session.prefersEphemeralWebBrowserSession = false
            signingIn = session
            if !session.start() { signingIn = nil; continuation.resume(throwing: SharedFailure("AUTH_FAILED")) }
        }
        signingIn = nil
        let next = try await keeper.signIn(code: SignInFlow.code(from: returned), verifier: verifier)
        if next.id != user?.id { generation += 1 }
        user = next
        People.shared.refresh()
        return next
    }

    func cancelSignIn() { signingIn?.cancel(); signingIn = nil }

    /// Ends this device's session only. The journals of unsent edits stay, per account, for the next sign-in.
    func signOut() async {
        cancelSignIn()
        generation += 1
        user = nil
        guard let token = await keeper.signOut(), let config else { return }
        var request = URLRequest(url: URL(string: config.authURL.absoluteString + "/auth/v1/logout?scope=local")!)
        request.httpMethod = "POST"
        request.setValue(config.publicKey, forHTTPHeaderField: "apikey")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.timeoutInterval = 5
        _ = try? await network.data(for: request)
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated { anchor ?? ASPresentationAnchor() }
    }

    #if DEBUG && targetEnvironment(simulator)
    /// Simulator tests sign in as a disposable local account: the runner hands over a session it made with the
    /// local Auth server's own API, then the file is removed. The product has no such entrance.
    func adoptTestSession(_ path: String) async {
        guard ["127.0.0.1", "localhost"].contains(config?.authURL.host ?? ""), let data = FileManager.default.contents(atPath: path),
              let session = try? AccountSession.parse(data, now: Date().timeIntervalSince1970) else { return }
        try? FileManager.default.removeItem(atPath: path)
        guard (try? await keeper.replace(session)) != nil else { return }
        generation += 1
        user = session.user
    }
    #endif
}

/// A redirect is a failure: a request never goes anywhere but the address it was made for.
final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}
