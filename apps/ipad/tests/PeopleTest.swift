import Foundation

/// The shared service and Google's photos, as `People` asks for them.
@MainActor
final class World {
    var online = true
    var profile: [String: Any] = [:]
    var pictures = [String: Data]()
    var asked = [String]()
    /// Holds the next answer back until it is called.
    var hold: (@MainActor () async -> Void)?
    func fetch(_ source: People.Source, _ account: String) async throws -> Data {
        let place: String
        switch source {
        case .service(let route): place = route
        case .photo(let url): place = url.absoluteString
        }
        asked.append(place)
        if let hold { self.hold = nil; await hold() }
        guard online else { throw URLError(.notConnectedToInternet) }
        if place == "/profile" { return try JSONSerialization.data(withJSONObject: profile.merging(["userId": account]) { $1 }) }
        guard let data = pictures[place] else { throw URLError(.fileDoesNotExist) }
        return data
    }
}

@main
@MainActor
enum PeopleTest {
    static let alice = "00000000-0000-4000-8000-0000000000a1", bob = "00000000-0000-4000-8000-0000000000b2"
    static let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1]), jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0, 2]), photo = "https://lh3.googleusercontent.com/a/alice=s96-c"

    static func settle(_ people: People, _ done: () -> Bool) async {
        for _ in 0..<200 where !done() { try? await Task.sleep(for: .milliseconds(5)) }
        precondition(done(), "nothing came")
    }

    static func main() async {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("people-test-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let world = World()
        var told = 0
        func launch(_ account: String?) -> People {
            let people = People(root: root, fetch: { try await world.fetch($0, $1) }, changed: { told += 1 })
            people.open(account)
            return people
        }
        func picture(_ page: [String: Any], of person: String) -> Picture? {
            var parts = URLComponents(string: "sigma-collaboration-profile://avatar")!
            if let version = page["avatarVersion"] as? Int { parts.queryItems = [.init(name: "user", value: person), .init(name: "v", value: String(version))] }
            else if let name = page["avatarUrl"] as? String { parts.queryItems = [.init(name: "url", value: name)] }
            else { return nil }
            return Picture(parts.url!)
        }

        // Nothing is known: the page has the name of the sign-in, and draws its first letter.
        var people = launch(alice)
        precondition(people.page.isEmpty)
        // The Google photo, whose address stays here.
        world.profile = ["providerDisplayName": "Alice A", "avatarVersion": 0, "providerAvatarUrl": photo]
        world.pictures[photo] = jpeg
        people.refresh(); people.refresh()
        await settle(people) { told == 1 }
        precondition(world.asked == ["/profile", photo], "asked once")
        precondition(people.page["displayName"] as? String == "Alice A" && people.page["providerDisplayName"] == nil)
        precondition(!"\(people.page)".contains("google"), "the page does not learn where the photo is")
        var shown = picture(people.page, of: alice)!
        var data = await people.data(for: shown)
        precondition(data == jpeg && Picture.type(of: data!) == "image/jpeg")

        // Without a connection, and after a new start: the same name and picture.
        world.online = false
        people = launch(alice)
        precondition(people.page["displayName"] as? String == "Alice A")
        data = await people.data(for: picture(people.page, of: alice)!)
        precondition(data == jpeg)

        // The person chooses a name and a picture of their own on another device. Until the picture is here, the last one stays.
        world.profile["displayName"] = "ありす"; world.profile["avatarVersion"] = 3
        world.online = true; told = 0
        people.refresh()
        await settle(people) { told == 1 }
        precondition(people.page["displayName"] as? String == "ありす" && people.page["providerDisplayName"] as? String == "Alice A")
        precondition(picture(people.page, of: alice) == shown, "the new picture could not be had")
        world.pictures["/profiles/\(alice)/avatar"] = png
        people.refresh()
        await settle(people) { told == 2 }
        precondition(people.page["avatarVersion"] as? Int == 3 && people.page["avatarUrl"] == nil)
        shown = picture(people.page, of: alice)!
        data = await people.data(for: shown)
        precondition(data == png)
        people.refresh()
        try? await Task.sleep(for: .milliseconds(50))
        precondition(told == 2, "nothing is different")
        // What the service answers after a change here counts at once. Without any picture, it is the first letter again.
        await people.take(try! JSONSerialization.data(withJSONObject: ["userId": alice, "avatarVersion": 0]))
        precondition(told == 3 && people.page.isEmpty)
        await people.take(try! JSONSerialization.data(withJSONObject: ["userId": bob, "displayName": "bob", "avatarVersion": 0]))
        precondition(told == 3 && people.page.isEmpty, "not about the person signed in")
        // An answer which was asked for before the change here comes after it.
        world.profile = ["displayName": "before", "avatarVersion": 0]
        world.hold = { await people.take(try! JSONSerialization.data(withJSONObject: ["userId": alice, "displayName": "after", "avatarVersion": 0])) }
        people.refresh()
        try? await Task.sleep(for: .milliseconds(50))
        precondition(told == 4 && people.page["displayName"] as? String == "after")

        // The people of a shared material: names for the photos, and the rest as it was.
        let message = #"{"type":"roster","ownClientId":"c","participants":[{"actorId":"\#(bob)","state":{"x":0.1,"on":true,"none":null},"profile":{"actorId":"\#(bob)","email":"bob@example.test","avatarUrl":"https://lh3.googleusercontent.com/a/bob","avatarVersion":2}},{"actorId":"x","profile":{"avatarUrl":"https://example.com/a.png"}}]}"#
        let heard = people.forPage(message), value = try! JSONSerialization.jsonObject(with: Data(heard.utf8)) as! [String: Any]
        precondition(!heard.contains("http"), "no address of a photo")
        let rows = value["participants"] as! [[String: Any]], profile = rows[0]["profile"] as! [String: Any]
        precondition(profile["avatarVersion"] as? Int == 2 && profile["email"] as? String == "bob@example.test")
        precondition(NSDictionary(dictionary: rows[0]["state"] as! [String: Any]) == NSDictionary(dictionary: ["x": 0.1, "on": true, "none": NSNull()]))
        precondition((rows[1]["profile"] as! [String: Any]).isEmpty, "only photos of Google")
        world.pictures["https://lh3.googleusercontent.com/a/bob"] = jpeg
        data = await people.data(for: picture(["avatarUrl": profile["avatarUrl"]!], of: bob)!)
        precondition(data == jpeg)
        let plain = #"{"type":"update","update":"AAAA"}"#
        precondition(people.forPage(plain) == plain)
        precondition(!people.forPage(#"[{"userId":"b","providerAvatarUrl":"https://lh3.googleusercontent.com/a/bob","avatarVersion":0}]"#).contains("http"))

        // What is no picture is not kept, and nothing else can be asked for.
        world.pictures["/profiles/\(bob)/avatar"] = Data("<svg/>".utf8)
        data = await people.data(for: .chosen(person: bob, version: 1))
        precondition(data == nil)
        for address in ["sigma-collaboration-profile://avatar?url=https%3A%2F%2Flh3.googleusercontent.com%2Fa", "sigma-collaboration-profile://avatar?user=..%2Fme&v=1",
                        "sigma-collaboration-profile://avatar?user=\(bob)&v=0", "sigma-collaboration-profile://other?user=\(bob)&v=1", "sigma-collaboration-profile://avatar"] {
            precondition(Picture(URL(string: address)!) == nil, address)
        }

        // Another person signs in while an answer is on its way: nothing of the one before is kept or shown.
        world.profile = ["displayName": "ありす", "avatarVersion": 3]
        world.pictures["/profiles/\(alice)/avatar"] = png
        told = 0
        world.hold = { people.open(bob) }
        people.refresh()
        try? await Task.sleep(for: .milliseconds(50))
        precondition(told == 0 && people.page.isEmpty)
        precondition(!FileManager.default.fileExists(atPath: root.appendingPathComponent(alice).path), "the pictures of the account before are gone")
        // The same while the picture is on its way.
        people.open(alice)
        world.hold = { world.hold = { people.open(bob) } }
        people.refresh()
        try? await Task.sleep(for: .milliseconds(50))
        precondition(world.asked.suffix(2) == ["/profile", "/profiles/\(alice)/avatar"] && told == 0 && people.page.isEmpty)
        precondition((try? FileManager.default.contentsOfDirectory(atPath: root.path)) == [], "nothing is kept for the next account")
        await people.take(try! JSONSerialization.data(withJSONObject: ["userId": bob, "displayName": "Bob", "avatarVersion": 0]))
        precondition(people.page["displayName"] as? String == "Bob")
        // Signed out, or the account deleted.
        people.open(nil)
        precondition(people.page.isEmpty && (try? FileManager.default.contentsOfDirectory(atPath: root.path)) == [])
        data = await people.data(for: .chosen(person: alice, version: 3))
        precondition(data == nil)
        print("PeopleTest: ok")
    }
}
