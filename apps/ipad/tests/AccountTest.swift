import CryptoKit
import Foundation

/// Counts what reached the Auth server and the keychain, in order.
actor Recorder {
    var events = [String]()
    var tokenCalls = 0
    func add(_ event: String) { events.append(event) }
    func token() -> Int { tokenCalls += 1; return tokenCalls }
}

func tokenResponse(_ access: String, refresh: String, user: String = "00000000-0000-4000-8000-0000000000a1", expiresAt: Double) -> Data {
    try! JSONSerialization.data(withJSONObject: [
        "access_token": access, "refresh_token": refresh, "expires_at": expiresAt, "expires_in": 3600,
        "provider_token": "google-secret", "provider_refresh_token": "google-refresh",
        "user": ["id": user, "email": "student@example.com", "user_metadata": ["full_name": "  Test Student ", "avatar_url": "x"]],
    ])
}

@main
enum AccountTest {
    static func main() async throws {
        // The keychain outlives the app. A sign-in which is there on the first start is of an app which was deleted.
        let suite = "sigma-account-test-" + UUID().uuidString, defaults = UserDefaults(suiteName: suite)!
        var removed = 0
        func owns(usedBefore: Bool, fails: Bool = false) -> Bool {
            Installation.owns(defaults, usedBefore: usedBefore) { if fails { throw SharedFailure("SECURE_STORAGE_UNAVAILABLE") }; removed += 1 }
        }
        precondition(!owns(usedBefore: false, fails: true), "a sign-in which could not be removed is not used")
        // By now the app has run here, but its first start is not over.
        precondition(owns(usedBefore: true) && removed == 1, "removed on the next start")
        precondition(owns(usedBefore: true) && owns(usedBefore: false) && removed == 1, "kept from then on, also after an update")
        // Deleting the app removes its settings.
        defaults.removePersistentDomain(forName: suite)
        precondition(owns(usedBefore: false) && removed == 2, "removed after the app was installed again")
        // An update from a version without the mark.
        defaults.removePersistentDomain(forName: suite)
        precondition(owns(usedBefore: true) && removed == 2, "an update keeps the sign-in")
        defaults.removePersistentDomain(forName: suite)

        // PKCE as RFC 7636 Appendix B.
        precondition(SignInFlow.challenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
        let verifier = SignInFlow.verifier()
        precondition(verifier.count == 43 && verifier.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil)
        precondition(SignInFlow.verifier() != verifier, "a new verifier for every sign-in")

        // Only https, or a loopback backend in a development build, and only a public key.
        let anon = "x." + base64url(Data(#"{"role":"anon"}"#.utf8)) + ".y"
        let service = "x." + base64url(Data(#"{"role":"service_role"}"#.utf8)) + ".y"
        precondition(SigmaServiceConfig.make(api: "https://api.example.com/", auth: "https://auth.example.com", key: "sb_publishable_1", loopback: false)?.apiURL.absoluteString == "https://api.example.com")
        precondition(SigmaServiceConfig.make(api: "http://127.0.0.1:8787", auth: "http://127.0.0.1:54321", key: anon, loopback: true) != nil)
        precondition(SigmaServiceConfig.make(api: "http://127.0.0.1:8787", auth: "http://127.0.0.1:54321", key: anon, loopback: false) == nil)
        precondition(SigmaServiceConfig.make(api: "http://example.com", auth: "https://a.example.com", key: anon, loopback: true) == nil)
        precondition(SigmaServiceConfig.make(api: "https://u:p@example.com", auth: "https://a.example.com", key: anon, loopback: false) == nil)
        precondition(SigmaServiceConfig.make(api: "https://example.com", auth: "https://a.example.com", key: service, loopback: false) == nil, "never a service key")
        precondition(SigmaServiceConfig.make(api: "", auth: "", key: "", loopback: false) == nil, "a build without settings has no sign-in")

        // The address of the sign-in.
        let config = SigmaServiceConfig.make(api: "https://api.example.com", auth: "https://auth.example.com", key: anon, loopback: false)!
        let authorize = URLComponents(url: SignInFlow.authorizeURL(config, challenge: "abc"), resolvingAgainstBaseURL: false)!
        precondition(authorize.path == "/auth/v1/authorize")
        let items = Dictionary(uniqueKeysWithValues: authorize.queryItems!.map { ($0.name, $0.value!) })
        precondition(items == ["provider": "google", "redirect_to": "com.chocoschools.sigma.note://auth/callback",
                               "code_challenge": "abc", "code_challenge_method": "s256", "prompt": "select_account"])

        // The return address: exactly one well-formed code, on exactly this address.
        let accepted = try SignInFlow.code(from: URL(string: "com.chocoschools.sigma.note://auth/callback?code=a-b_C9")!)
        precondition(accepted == "a-b_C9")
        for refused in ["com.chocoschools.sigma.note://auth/callback?code=a&code=b", "com.chocoschools.sigma.note://auth/callback",
                        "com.chocoschools.sigma.note://evil/callback?code=a", "com.chocoschools.sigma.note://auth/other?code=a",
                        "other.scheme://auth/callback?code=a", "com.chocoschools.sigma.note://auth/callback?code=a%22b",
                        "com.chocoschools.sigma.note://auth/callback?error=access_denied&code=a",
                        "com.chocoschools.sigma.note://auth/callback#error=server_error"] {
            do { _ = try SignInFlow.code(from: URL(string: refused)!); preconditionFailure("accepted \(refused)") }
            catch let failure as SharedFailure { precondition(failure.code == "AUTH_FAILED") }
        }

        // Only the id, email and name are kept. Google's tokens are dropped.
        let parsed = try AccountSession.parse(tokenResponse("a1", refresh: "r1", expiresAt: 5000), now: 0)
        precondition(parsed.user == AccountUser(id: "00000000-0000-4000-8000-0000000000a1", email: "student@example.com", displayName: "Test Student"))
        let stored = String(data: try JSONEncoder().encode(parsed), encoding: .utf8)!
        precondition(!stored.contains("google"), "provider tokens are not stored")
        precondition(parsed.user.page == ["actorId": "00000000-0000-4000-8000-0000000000a1", "email": "student@example.com", "displayName": "Test Student"])
        precondition(!parsed.user.page.values.contains { $0.contains("a1") && $0.count == 2 }, "the page never sees a token")

        // Two requests at once around the expiry refresh once, and neither uses the new pair before the keychain has it.
        let recorder = Recorder()
        let user = parsed.user.id
        let now = 10_000.0
        let keeper = SessionKeeper(session: AccountSession(accessToken: "old", refreshToken: "r-old", expiresAt: now + 30, user: parsed.user),
            exchange: { route, body in
                precondition(route == "/token?grant_type=refresh_token" && body == ["refresh_token": "r-old"], "refreshes with the stored token")
                let call = await recorder.token()
                await recorder.add("token \(call)")
                try await Task.sleep(nanoseconds: 50_000_000)
                return tokenResponse("new", refresh: "r-new", expiresAt: now + 3600)
            }, persist: { session in
                await recorder.add("store \(session?.accessToken ?? "nil")")
                try await Task.sleep(nanoseconds: 30_000_000)
                await recorder.add("stored")
            }, clock: { now })
        async let first = keeper.authorization(for: user)
        async let second = keeper.authorization(for: user)
        let answers = try await [first, second]
        precondition(answers == ["Bearer new", "Bearer new"], "\(answers)")
        var calls = await recorder.tokenCalls
        let events = await recorder.events
        precondition(calls == 1, "one refresh for both requests")
        precondition(events == ["token 1", "store new", "stored"], "\(events)")
        let again = try await keeper.authorization(for: user)
        calls = await recorder.tokenCalls
        precondition(again == "Bearer new" && calls == 1, "the new pair lasts an hour")

        // Another account's request stops before any token is used.
        do { _ = try await keeper.authorization(for: "someone-else"); preconditionFailure() }
        catch let failure as SharedFailure { precondition(failure.code == "ACCOUNT_CHANGED") }

        // A refresh which cannot be stored is not used.
        let failing = SessionKeeper(session: AccountSession(accessToken: "old", refreshToken: "r", expiresAt: 0, user: parsed.user),
            exchange: { _, _ in tokenResponse("new", refresh: "r2", expiresAt: now + 3600) },
            persist: { _ in throw SharedFailure("SECURE_STORAGE_UNAVAILABLE") }, clock: { now })
        do { _ = try await failing.authorization(for: user); preconditionFailure() }
        catch let failure as SharedFailure { precondition(failure.code == "SECURE_STORAGE_UNAVAILABLE") }

        // A sign-out during a refresh drops the refreshed pair.
        let racing = Recorder()
        let leaving = SessionKeeper(session: AccountSession(accessToken: "old", refreshToken: "r", expiresAt: 0, user: parsed.user),
            exchange: { _, _ in try await Task.sleep(nanoseconds: 50_000_000); return tokenResponse("late", refresh: "r2", expiresAt: now + 3600) },
            persist: { session in await racing.add("store \(session?.accessToken ?? "nil")") }, clock: { now })
        async let late = leaving.authorization(for: user)
        try await Task.sleep(nanoseconds: 10_000_000)
        let ended = await leaving.signOut()
        precondition(ended == "old", "sign-out ends the session it had")
        do { _ = try await late; preconditionFailure("used a pair after sign-out") } catch {}
        let raced = await racing.events, left = await leaving.user
        precondition(raced == ["store nil"], "\(raced)")
        precondition(left == nil)

        // Sign-in with the code and this device's verifier.
        let signing = SessionKeeper(session: nil, exchange: { route, body in
            precondition(route == "/token?grant_type=pkce" && body == ["auth_code": "code1", "code_verifier": "v1"])
            return tokenResponse("a", refresh: "r", expiresAt: now + 3600)
        }, persist: { _ in }, clock: { now })
        let signed = try await signing.signIn(code: "code1", verifier: "v1")
        let bearer = try await signing.authorization(for: user)
        precondition(signed.id == user && bearer == "Bearer a")

        // The routes of the web site's own forwarding, and account deletion. Nothing else.
        let id = "00000000-0000-4000-8000-000000000001", content = String(repeating: "0a", count: 32)
        for (method, route) in [("POST", "/catalog/delta"), ("GET", "/documents/\(id)/snapshot"), ("POST", "/documents/\(id)/sync"),
                                ("POST", "/documents/\(id)/updates"), ("GET", "/documents/\(id)/members"), ("GET", "/documents/\(id)/backups/\(id)"),
                                ("GET", "/documents/\(id)/assets/\(id)"), ("PUT", "/documents/\(id)/assets/\(id)"),
                                // An image named by its content, as in a material whose sharing began on a computer.
                                ("GET", "/documents/\(id)/assets/\(content)"), ("PUT", "/documents/\(id)/assets/\(content)"),
                                ("GET", "/account/deletion"), ("POST", "/account/delete"),
                                // The handwriting of materials of version 2.1.
                                ("GET", "/contract"), ("POST", "/documents/\(id)/chunks"), ("POST", "/documents/\(id)/ink/commit"),
                                ("POST", "/documents/\(id)/upgrade"),
                                // Sharing a note of the person's own, who takes part in it, and the end of it.
                                ("GET", "/catalog/capabilities"), ("POST", "/documents"), ("POST", "/documents/\(id)/initialize"),
                                ("GET", "/catalog/nodes/\(id)/members"), ("POST", "/catalog/nodes/\(id)/members"),
                                ("POST", "/catalog/nodes/\(id)/invitations"), ("POST", "/catalog/invitations/revoke"),
                                ("POST", "/catalog/nodes/\(id)/leave"), ("POST", "/catalog/nodes/\(id)/stop"),
                                // The name and the picture of the person, and the names of those they share with.
                                ("GET", "/profile"), ("PATCH", "/profile"), ("PUT", "/profile/avatar"), ("DELETE", "/profile/avatar"),
                                ("POST", "/profiles/lookup")] {
            precondition(SharedRoutes.permitted(route, method: method), "\(method) \(route)")
        }
        for (method, route) in [("POST", "/documents/\(id)/members"), ("POST", "/billing/checkout"), ("POST", "/billing/portal"),
                                ("POST", "/catalog/nodes"), ("GET", "/catalog/nodes/\(id)/stop"), ("POST", "/catalog/nodes/\(id)/title"),
                                ("POST", "/catalog/nodes/a/stop"),
                                ("GET", "/documents/\(id)/socket"), ("GET", "/documents/../agent-tokens"), ("GET", "/documents/\(id)/snapshot?x=1"),
                                ("DELETE", "/documents/\(id)/assets/\(id)"), ("GET", "/documents/\(id)/assets/a.b"),
                                ("GET", "/documents/\(id)/assets/\(String(repeating: "a", count: 181))"), ("POST", "/agent-tokens"), ("GET", "//evil.example.com/documents"),
                                ("POST", "/documents/\(id)/restore"), ("POST", "/catalog/invitations/accept"),
                                ("GET", "/documents/\(id)/chunks"), ("POST", "/contract"), ("POST", "/documents/\(id)/ink/other"),
                                // A picture comes to the page as an image (`PeopleBridge`).
                                ("GET", "/profiles/\(id)/avatar"), ("DELETE", "/profile"), ("PATCH", "/documents/\(id)")] {
            precondition(!SharedRoutes.permitted(route, method: method), "refused \(method) \(route)")
        }
        // 8 MiB of handwriting and a whole material fit, in base64. A plain request stays small and short.
        let encoded = 8 * 1024 * 1024 * 4 / 3
        precondition(SharedRoutes.maxBody("/documents/\(id)/ink/commit", method: "POST") > encoded + 64 * 1024)
        for route in ["/documents/\(id)/upgrade", "/documents/\(id)/initialize"] {
            precondition(SharedRoutes.maxBody(route, method: "POST") >= 2 * encoded && SharedRoutes.patience(route, method: "POST") == 60, route)
        }
        precondition(SharedRoutes.maxBody("/documents/\(id)/updates", method: "POST") == 4 * 1024 * 1024)
        precondition(SharedRoutes.maxResponse("/documents/\(id)/chunks") > SharedRoutes.maxResponse("/documents/\(id)/snapshot"))
        precondition(SharedRoutes.patience("/documents/\(id)/ink/commit", method: "POST") == 60)
        precondition(SharedRoutes.patience("/documents/\(id)/sync", method: "POST") == 20)
        precondition(SharedRoutes.socket(id) == "/documents/\(id)/socket" && SharedRoutes.socket("../x") == nil)
        precondition(SharedRoutes.safeName(user) && !SharedRoutes.safeName("../x") && !SharedRoutes.safeName(""))
        // The strokes of a shared material are kept for an account and a material, and never under another name.
        precondition(SharedRoutes.strokes("shared:\(user)/\(id)") == "shared:\(user)/\(id)")
        for screen in ["shared:\(id)", "\(user)/\(id)", "shared:/\(id)", "shared:\(user)/", "shared:\(user)/\(id)/x", "shared:../\(id)", UUID().uuidString] {
            precondition(SharedRoutes.strokes(screen) == nil, screen)
        }
        print("AccountTest: ok")
    }
}
