import Foundation
import CryptoKit

/// A refusal which is safe to hand to the page: a machine code, never a token, a URL or a server message.
struct SharedFailure: Error, Equatable, Sendable {
    let code: String
    init(_ code: String) { self.code = code }
}

/// The three public settings of the shared service, as the desktop app reads them (`collaborationConfig`).
/// The anon key is public. Tokens are never part of this.
struct SigmaServiceConfig: Equatable, Sendable {
    let apiURL: URL
    let authURL: URL
    let publicKey: String

    /// `loopback`: a development build may talk to a local backend over plain HTTP.
    static func make(api: String?, auth: String?, key: String?, loopback: Bool) -> SigmaServiceConfig? {
        guard let api = api?.trimmingCharacters(in: .whitespaces), let auth = auth?.trimmingCharacters(in: .whitespaces),
              let key = key?.trimmingCharacters(in: .whitespaces), !api.isEmpty, !auth.isEmpty, !key.isEmpty,
              let apiURL = checked(api, loopback: loopback), let authURL = checked(auth, loopback: loopback),
              publicKeyIsAnon(key) else { return nil }
        return SigmaServiceConfig(apiURL: apiURL, authURL: authURL, publicKey: key)
    }
    private static func checked(_ address: String, loopback: Bool) -> URL? {
        // A trailing slash would double the one of every route.
        let trimmed = address.hasSuffix("/") ? String(address.dropLast()) : address
        guard let parts = URLComponents(string: trimmed), let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil else { return nil }
        if parts.scheme == "https" || (loopback && parts.scheme == "http" && ["127.0.0.1", "localhost"].contains(host)) {
            return parts.url
        }
        return nil
    }
    /// Only a publishable key or a JWT whose role is `anon`. A service key must never reach a device.
    static func publicKeyIsAnon(_ key: String) -> Bool {
        if key.hasPrefix("sb_publishable_") { return true }
        let parts = key.split(separator: ".")
        guard parts.count == 3, let payload = base64urlDecode(String(parts[1])),
              let claims = try? JSONSerialization.jsonObject(with: payload) as? [String: Any] else { return false }
        return claims["role"] as? String == "anon"
    }
}

func base64url(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
}
func base64urlDecode(_ text: String) -> Data? {
    var value = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    while value.count % 4 != 0 { value += "=" }
    return Data(base64Encoded: value)
}

/// Google sign-in through the shared service's Auth server with PKCE, as the desktop app and the web site do it.
enum SignInFlow {
    static let scheme = "com.chocoschools.sigma.note"
    /// The Auth server sends the code here. It has a host part: a bare scheme has failed with that server before.
    static let callback = "\(scheme)://auth/callback"

    static func verifier() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        precondition(status == errSecSuccess, "No random bytes for the sign-in")
        return base64url(Data(bytes))
    }
    static func challenge(for verifier: String) -> String {
        base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
    }
    static func authorizeURL(_ config: SigmaServiceConfig, challenge: String) -> URL {
        var parts = URLComponents(url: config.authURL.appendingPathComponent("auth/v1/authorize"), resolvingAgainstBaseURL: false)!
        parts.queryItems = [
            URLQueryItem(name: "provider", value: "google"),
            URLQueryItem(name: "redirect_to", value: callback),
            URLQueryItem(name: "code_challenge", value: challenge),
            URLQueryItem(name: "code_challenge_method", value: "s256"),
            URLQueryItem(name: "prompt", value: "select_account"),
        ]
        return parts.url!
    }
    /// The code from the address the sign-in returned to. Anything else is refused.
    ///
    /// There is no `state` of our own: the Auth server compares the whole return address with its list, so a query
    /// would need a pattern there. The code is bound to this device's verifier (PKCE), and only the session
    /// which started the sign-in receives its return address.
    static func code(from url: URL) throws -> String {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), parts.scheme == scheme,
              parts.host == "auth", parts.path == "/callback", parts.user == nil, parts.password == nil
        else { throw SharedFailure("AUTH_FAILED") }
        let query = parts.queryItems ?? []
        // The Auth server reports a refusal in the query or in the fragment.
        if query.contains(where: { $0.name == "error" }) || (parts.fragment ?? "").contains("error=") {
            throw SharedFailure("AUTH_FAILED")
        }
        let codes = query.filter { $0.name == "code" }
        guard codes.count == 1, let code = codes[0].value, code.range(of: "^[A-Za-z0-9_-]{1,2048}$", options: .regularExpression) != nil
        else { throw SharedFailure("AUTH_FAILED") }
        return code
    }
}

struct AccountUser: Codable, Equatable, Sendable {
    let id: String
    var email: String?
    var displayName: String?
    /// What the page may know: who is signed in. No token, no expiry.
    var page: [String: String] {
        var value = ["actorId": id]
        if let email { value["email"] = email }
        if let displayName { value["displayName"] = displayName }
        return value
    }
}

struct AccountSession: Codable, Equatable, Sendable {
    var accessToken: String
    var refreshToken: String
    /// Seconds since 1970.
    var expiresAt: Double
    var user: AccountUser

    /// Keeps the Auth session and the user's id, email and name. Google's own tokens are dropped.
    static func parse(_ data: Data, now: Double) throws -> AccountSession {
        guard let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let access = value["access_token"] as? String, !access.isEmpty,
              let refresh = value["refresh_token"] as? String, !refresh.isEmpty,
              let user = value["user"] as? [String: Any], let id = user["id"] as? String,
              id.range(of: "^[A-Za-z0-9-]{1,64}$", options: .regularExpression) != nil
        else { throw SharedFailure("AUTH_FAILED") }
        let expiresAt = (value["expires_at"] as? NSNumber)?.doubleValue
            ?? now + ((value["expires_in"] as? NSNumber)?.doubleValue ?? 3600)
        let metadata = user["user_metadata"] as? [String: Any] ?? [:]
        let name = [metadata["full_name"], metadata["name"]].compactMap { ($0 as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty }
        let email = (user["email"] as? String).map { String($0.prefix(254)) }
        return AccountSession(accessToken: access, refreshToken: refresh, expiresAt: expiresAt,
                              user: AccountUser(id: id, email: email?.isEmpty == false ? email : nil, displayName: name.map { String($0.prefix(120)) }))
    }
}

/// Holds this device's sign-in. A new pair of tokens is used only once it is stored, and one refresh runs at a time:
/// The Auth server lets a refresh token be used once, and using it again later ends the whole session.
actor SessionKeeper {
    typealias Exchange = @Sendable (_ route: String, _ body: [String: String]) async throws -> Data
    typealias Persist = @Sendable (_ session: AccountSession?) async throws -> Void
    private var session: AccountSession?
    private var refreshing: Task<AccountSession, Error>?
    private(set) var generation = 0
    private let exchange: Exchange
    private let persist: Persist
    private let clock: @Sendable () -> Double

    init(session: AccountSession?, exchange: @escaping Exchange, persist: @escaping Persist,
         clock: @escaping @Sendable () -> Double = { Date().timeIntervalSince1970 }) {
        self.session = session
        self.exchange = exchange
        self.persist = persist
        self.clock = clock
    }

    var user: AccountUser? { session?.user }

    func signIn(code: String, verifier: String) async throws -> AccountUser {
        let started = generation
        let data = try await exchange("/token?grant_type=pkce", ["auth_code": code, "code_verifier": verifier])
        let next = try AccountSession.parse(data, now: clock())
        guard started == generation else { throw SharedFailure("AUTH_CANCELLED") }
        try await persist(next)
        guard started == generation else { try? await persist(session); throw SharedFailure("AUTH_CANCELLED") }
        if session?.user.id != next.user.id { generation += 1 }
        session = next
        return next.user
    }

    /// The bearer value for a request on behalf of `actor`, refreshed first when it is about to expire.
    func authorization(for actor: String) async throws -> String {
        guard let current = session else { throw SharedFailure("AUTH_REQUIRED") }
        guard current.user.id == actor else { throw SharedFailure("ACCOUNT_CHANGED") }
        if current.expiresAt > clock() + 60 { return "Bearer \(current.accessToken)" }
        let task: Task<AccountSession, Error>
        if let refreshing { task = refreshing } else {
            let started = generation, token = current.refreshToken
            task = Task {
                let data = try await exchange("/token?grant_type=refresh_token", ["refresh_token": token])
                let next = try AccountSession.parse(data, now: clock())
                guard started == generation, next.user.id == current.user.id else { throw SharedFailure("ACCOUNT_CHANGED") }
                // Stored before anything uses it. The old pair is spent once the Auth server has answered.
                try await persist(next)
                guard started == generation else { throw SharedFailure("ACCOUNT_CHANGED") }
                session = next
                return next
            }
            refreshing = task
        }
        defer { if refreshing == task { refreshing = nil } }
        let next = try await task.value
        guard next.user.id == actor else { throw SharedFailure("ACCOUNT_CHANGED") }
        return "Bearer \(next.accessToken)"
    }

    /// Takes a session made elsewhere (a simulator test's local account), stored first like any other.
    func replace(_ next: AccountSession) async throws {
        generation += 1
        refreshing?.cancel()
        refreshing = nil
        try await persist(next)
        session = next
    }

    /// Forgets the sign-in here. Returns the access token, so that the caller can end this device's session with it.
    func signOut() async -> String? {
        generation += 1
        refreshing?.cancel()
        refreshing = nil
        let token = session?.accessToken
        session = nil
        try? await persist(nil)
        return token
    }
}

/// The routes of the shared service the page may reach: reading and changing shared materials, sharing a note, inviting to it and
/// ending that, the names and pictures of the people who share, and deleting the account. No billing.
enum SharedRoutes {
    static let id = "[a-fA-F0-9-]{36}"
    /// An image which was in a note before it was shared has its content's name (SHA-256) and not a UUID.
    private static let asset = "[A-Za-z0-9_-]{1,180}"
    static func permitted(_ route: String, method: String) -> Bool {
        guard !route.contains(".."), !route.contains("//"), !route.contains("?"), !route.contains("#") else { return false }
        func matches(_ pattern: String) -> Bool { route.range(of: "^\(pattern)$", options: .regularExpression) != nil }
        switch method {
        case "GET":
            return ["/catalog/capabilities", "/contract", "/documents", "/account/deletion", "/profile"].contains(route)
                || matches("/documents/\(id)/(snapshot|members|backups|backups/\(id)|assets/\(asset))")
                || matches("/catalog/nodes/\(id)/members")
        case "POST":
            return ["/catalog/delta", "/account/delete", "/documents", "/catalog/invitations/revoke", "/profiles/lookup"].contains(route)
                || matches("/documents/\(id)/(initialize|sync|updates|presence|chunks|ink/commit|upgrade)")
                || matches("/catalog/nodes/\(id)/(members|invitations|leave|stop)")
        case "PUT":
            return route == "/profile/avatar" || matches("/documents/\(id)/assets/\(asset)")
        case "PATCH":
            return route == "/profile"
        case "DELETE":
            return route == "/profile/avatar"
        default:
            return false
        }
    }
    static func socket(_ sharedDocumentId: String) -> String? {
        sharedDocumentId.range(of: "^\(id)$", options: .regularExpression) == nil ? nil : "/documents/\(sharedDocumentId)/socket"
    }
    private static let mebibyte = 1024 * 1024
    /// Largest body the page may send: an image, a whole material as its sharing begins or it moves to version 2.1, 8 MiB of
    /// handwriting in base64, or another JSON request.
    static func maxBody(_ route: String, method: String) -> Int {
        if method == "PUT" { return 20 * mebibyte }
        if ["/initialize", "/upgrade"].contains(where: route.hasSuffix) { return 24 * mebibyte }
        return (route.hasSuffix("/ink/commit") ? 12 : 4) * mebibyte
    }
    /// Largest answer: a whole document is 16 MiB, in base64 within JSON. Handwriting comes with the document and one part more.
    static func maxResponse(_ route: String) -> Int { (route.hasSuffix("/chunks") ? 32 : 24) * mebibyte }
    /// How long an answer may take: what is large on the way there or back gets longer than a plain request.
    static func patience(_ route: String, method: String) -> TimeInterval {
        method == "PUT" || route.hasPrefix("/account/") || ["/initialize", "/chunks", "/ink/commit", "/upgrade"].contains(where: route.hasSuffix) ? 60 : 20
    }
    /// A file name for a journal or a draft. Ids come from the page, so they are checked before they touch a path.
    static func safeName(_ value: String) -> Bool {
        value.range(of: "^[A-Za-z0-9-]{1,64}$", options: .regularExpression) != nil
    }
    /// The strokes of a shared material which `InkJournal` keeps belong to an account and a material, not to a file. The screen
    /// of the material names both: `shared:<account>/<material>`.
    static func strokes(_ screen: String) -> String? {
        let parts = screen.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 2, parts[0].hasPrefix("shared:"), safeName(String(parts[0].dropFirst(7))), safeName(parts[1]) else { return nil }
        return screen
    }
}

/// The keychain outlives the app: iPadOS keeps its items when the app is deleted, so a new installation would find the
/// sign-in of the old one. Everything else of the app goes with it, and stays when the app is updated.
enum Installation {
    private static let key = "sigma-account-installation"
    /// Whether the sign-in in the keychain belongs to this installation. When it does not, `forget` removes it, once.
    ///
    /// Versions up to 1.0 (6) left no mark of their own, so `usedBefore` says whether the app has run here before.
    static func owns(_ defaults: UserDefaults, usedBefore: Bool, forget: () throws -> Void) -> Bool {
        if defaults.string(forKey: key) == nil { defaults.set(usedBefore ? "settled" : "new", forKey: key) }
        guard defaults.string(forKey: key) != "settled" else { return true }
        // Without the removal it stays new, and the next start tries again.
        guard (try? forget()) != nil else { return false }
        defaults.set("settled", forKey: key)
        return true
    }
}
