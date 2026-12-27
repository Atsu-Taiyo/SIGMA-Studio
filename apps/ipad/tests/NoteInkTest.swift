import CoreGraphics
import CoreML
import Foundation
import Vision

/// The handwriting of the notes in letters: what is read of a note, when it is read, and what is kept of it. The strokes are taken
/// out of the notes by the script which is in the app: `build-web.mjs` makes it. At the end Vision itself reads some letters.
@main
enum NoteInkTest {
    static func main() async throws {
        precondition(CommandLine.arguments.count == 2, "Usage: note-ink apps/ipad/Web/note-text.js")
        try strokes()
        parts()
        picture()
        rows()
        rest()
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("note-ink-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        async let notes: Void = library(root.appendingPathComponent("library")), open: Void = openNote(root.appendingPathComponent("open"))
        async let shared: Void = sharedMaterial(root.appendingPathComponent("shared")), seen: Void = vision()
        _ = try await (notes, open, shared, seen)
        print("Note ink passed")
    }

    // MARK: Strokes and parts

    static func strokes() throws {
        func near(_ data: String, _ points: [(Double, Double)]) -> Bool {
            guard let read = InkParts.points(data), read.count == points.count else { return false }
            return zip(read, points).allSatisfy { abs($0.x - $1.0) < 0.001 && abs($0.y - $1.1) < 0.001 }
        }
        // The examples of docs/sigma-doc-schema.md: with and without how the pencil was held, and with its roll.
        precondition(near("AQED9gHwCA4jqwJkgICA_wDAgP8AAAgAWlR43A", [(12.3, 56.8), (13, 55), (-2, 60)]))
        precondition(near("AQMD9gHwCA4jqwJkgICA_wDAgP8AAAgAQOAAtSbNJQ", [(12.3, 56.8), (13, 55), (-2, 60)]))
        precondition(near("AQACAADQDwADV1Hu", [(0, 0), (100, 0)]))
        // What is cut off, damaged or of another version is no stroke.
        for broken in ["", "AQAC", "AQACAADQ", "AgACAADQDwADV1Hu", "AQAA5dBRdg", "AQACAADQDwAD V1Hu"] { precondition(InkParts.points(broken) == nil, broken) }

        // A stroke lies where the note has it now, not where it was written. What hangs on a letter keeps its place to the others there.
        let at = [CGPoint(x: 500, y: 300), CGPoint(x: 510, y: 320)]
        func stroke(_ x: Double?, _ y: Double?, on: String? = nil, from: CGPoint = .zero) -> Handwriting.Stroke {
            .init(id: "", x: x, y: y, on: on, data: data(at.map { CGPoint(x: $0.x + from.x, y: $0.y + from.y) }))
        }
        precondition(InkParts.placed([stroke(10, 20)])[0] == [CGPoint(x: 10, y: 20), CGPoint(x: 20, y: 40)])
        precondition(InkParts.placed([stroke(nil, nil)])[0] == at)
        let hanging = InkParts.placed([stroke(5, 5, on: "0"), stroke(5, 25, on: "0", from: CGPoint(x: 0, y: 20)), stroke(95, 5, on: "0", from: CGPoint(x: 0, y: 40))])
        precondition(hanging.map { $0![0] } == [at[0], CGPoint(x: 500, y: 320), CGPoint(x: 590, y: 300)])
    }

    static func parts() {
        func cut(_ paths: [[CGPoint]]) -> [InkPart] { InkParts.cut(paths.map { .init(id: "", x: nil, y: nil, on: nil, data: data($0)) }) }
        let frame = [CGPoint(x: 0, y: 0), CGPoint(x: 700, y: 0), CGPoint(x: 700, y: 900), CGPoint(x: 0, y: 900), CGPoint(x: 0, y: 0)], line = [CGPoint(x: 90, y: 75), CGPoint(x: 400, y: 76)]
        // The lines from above, and in a line what stands by itself from the left. Frames and underlines are in none of them.
        let sheet = cut([frame] + written("abc", 100, 200) + written("wxyz", 400, 50) + written("uv", 100, 50) + [line])
        precondition(sheet.map(\.strokes) == [[8, 9], [4, 5, 6, 7], [1, 2, 3]])
        // A part is known again wherever it lies, and is another one when something was added to it.
        let moved = cut(written("abc", 37, 1200) + written("uvw", 100, 50))
        precondition(moved.map(\.name)[1] == sheet[2].name && moved[0].name != sheet[0].name)
        precondition(cut([]).isEmpty && cut([frame]).count <= 1)
        // What a damaged note has far away, without an end or nowhere leaves the rest as it is.
        let word = written("abc", 100, 200).map { Handwriting.Stroke(id: "", x: $0[0].x, y: $0[0].y, on: nil, data: data($0)) }
        let endless = Handwriting.Stroke(id: "", x: nil, y: nil, on: nil, data: data([CGPoint(x: 0, y: 0), CGPoint(x: 1e9, y: 1e9)]))
        let nowhere = [1e308, 1e308, -1e308].map { Handwriting.Stroke(id: "", x: $0, y: 5, on: "0", data: data(line)) }, far = Handwriting.Stroke(id: "", x: 5, y: 1e300, on: nil, data: data(line))
        precondition(InkParts.cut([endless]).isEmpty && InkParts.cut(nowhere).flatMap(\.strokes).allSatisfy { $0 < 2 })
        precondition(InkParts.cut(word + [endless, far] + nowhere).first?.name == InkParts.cut(word)[0].name)

        // Between the parts is a space, but not in a word which goes on in the line below, for want of room in its own.
        let wide = cut(written("abcdefgh", 0, 0) + written("ab", 0, 60) + written("ab", 0, 200)), words = ["確率の求め方を考", "える", "山"].map { ReadInk(text: $0, at: Array($0.indices.enumerated().map(\.offset))) }
        let together = InkParts.together(wide, words, strokes: 12)
        precondition(together.text == "確率の求め方を考える 山" && together.at == Array(0..<10) + [11, -1])
        let latin = InkParts.together(wide, ["the line", "ends"].map { ReadInk(text: $0, at: []) } + [ReadInk()], strokes: 12)
        precondition(latin.text == "the line ends")
    }

    /// Some strokes as one picture, for SIGMA AI: as they lie to each other, whichever part of the sheet they are from.
    static func picture() {
        func whole(_ paths: [[(Double, Double)]], longest: CGFloat = 1280) -> CGImage? {
            InkPicture.whole(paths.map { .init(id: "", x: nil, y: nil, on: nil, data: data($0.map { CGPoint(x: $0.0, y: $0.1) })) }, longest: longest)
        }
        func dark(_ image: CGImage, _ x: Double, _ y: Double) -> Bool { CFDataGetBytePtr(image.dataProvider!.data!)![Int(y) * image.bytesPerRow + Int(x)] < 64 }
        // One over one. The ones are 30 high, and drawn 1.78 times as large.
        let fraction = [[(1130.0, 810.0), (1130, 840)], [(1100, 850), (1160, 850)], [(1130, 860), (1130, 890)]]
        let image = whole(fraction)!, scale = 96 / 54.0, corner = (x: 1100.0, y: 810.0)
        func at(_ x: Double, _ y: Double) -> Bool { dark(image, (x - corner.x) * scale + 32, (y - corner.y) * scale + 32) }
        precondition(image.width == 171 && image.height == 207)
        precondition(at(1130, 825) && at(1110, 850) && at(1150, 850) && at(1130, 875))
        precondition(!at(1110, 825) && !at(1150, 825) && !at(1110, 875) && !at(1130, 845) && !dark(image, 2, 2) && !dark(image, 168, 204))
        // However long the line is, the picture is not larger than it may be.
        let line = whole(fraction + [[(0, 900), (5000, 900)]])!, small = whole(fraction, longest: 100)!
        precondition(line.width == 1280 && line.height < 1280 && small.height == 100 && small.width < 100)
        // Without all of the strokes it would be another formula.
        precondition(whole([]) == nil && whole(fraction + [[(0, 0), (1e9, 1e9)]]) == nil)
        let damaged = Handwriting.Stroke(id: "", x: nil, y: nil, on: nil, data: "AQAC"), good = Handwriting.Stroke(id: "", x: nil, y: nil, on: nil, data: data([.zero]))
        precondition(InkPicture.whole([good, damaged], longest: 1280) == nil && InkPicture.whole([good], longest: 1280) != nil)
    }

    /// The rows of an answer for SIGMA AI, which calls them by the numbers printed beside them.
    static func rows() {
        func strokes(_ paths: [[(Double, Double)]]) -> [Handwriting.Stroke] { paths.map { .init(id: "", x: nil, y: nil, on: nil, data: data($0.map { CGPoint(x: $0.0, y: $0.1) })) } }
        func pixel(_ image: CGImage, _ x: CGFloat, _ y: CGFloat) -> UInt8 { CFDataGetBytePtr(image.dataProvider!.data!)![Int(y) * image.bytesPerRow + Int(x)] }
        /// How many dark points there are in a part of a picture.
        func dark(_ image: CGImage, _ xs: Range<Int>, _ ys: Range<Int>) -> Int { ys.reduce(0) { sum, y in sum + xs.filter { pixel(image, CGFloat($0), CGFloat(y)) < 64 }.count } }
        // One over one, and a one below it which begins further to the right. The ones are 30 high, and drawn 1.78 times as large.
        let fraction = [[(1130.0, 810.0), (1130, 840)], [(1100, 850), (1160, 850)], [(1130, 860), (1130, 890)]], one = [[(1150.0, 905.0), (1150, 935)]]
        let two = InkPicture.rows(strokes(fraction + one), [3, 1], longest: 1280)!, image = two[0], scale = 96 / 54.0, inside = 76 + 32
        precondition(two.count == 1 && image.width == Int((CGFloat(inside) + 60 * scale + 32).rounded(.up)))
        // Everything has its place in the row, and the rows stand apart, however close together they were written.
        let first = 32 + 80 * scale, second = first + 32
        precondition(image.height == Int((second + 30 * scale + 32).rounded(.up)))
        precondition(pixel(image, CGFloat(inside) + 30 * scale, 32 + 15 * scale) < 64 && pixel(image, CGFloat(inside) + 10 * scale, 32 + 40 * scale) < 64 && pixel(image, CGFloat(inside) + 10 * scale, 32 + 15 * scale) == 255)
        precondition(pixel(image, CGFloat(inside) + 50 * scale, second + 15 * scale) < 64 && pixel(image, CGFloat(inside) + 30 * scale, second + 15 * scale) == 255)
        // Between them runs a light line, and each has its number before the dark one.
        precondition((150...200).contains(pixel(image, 200, first + 16)) && pixel(image, 76, 5) < 64 && pixel(image, 76, CGFloat(image.height) - 5) < 64)
        precondition(dark(image, 30..<72, 0..<Int(first)) > 40 && dark(image, 30..<72, Int(second)..<image.height) > 40 && dark(image, 0..<30, 0..<image.height) == 0)
        // Long answers go on in the next picture. None is larger than it may be, and there are not more of them than one looks at.
        func ladder(_ count: Int) -> [Handwriting.Stroke] { strokes((0..<count).map { row in [(100.0, Double(row) * 50), (100, Double(row) * 50 + 30)] }) }
        for (count, most) in [(10, 1), (30, 3), (120, 8)] {
            let long = InkPicture.rows(ladder(count), Array(repeating: 1, count: count), longest: 1280)!
            precondition((most == 1 ? 1...1 : 2...most).contains(long.count) && long.allSatisfy { $0.height <= 1280 && $0.width <= 1280 }, "\(count) rows in \(long.count) pictures")
        }
        // What does not fit, however wide or high it is, is smaller by itself, and leaves the others as large as they were.
        let figure = strokes([[(100, 2000), (100, 9000)]]), long = strokes([[(100, 9100), (5000, 9100)]])
        let mixed = InkPicture.rows(ladder(10) + figure + long, Array(repeating: 1, count: 12), longest: 1280)!, alone = InkPicture.rows(ladder(10), Array(repeating: 1, count: 10), longest: 1280)!
        precondition(mixed.map(\.height) == [alone[0].height, 1280, mixed[2].height] && mixed.map(\.width) == [alone[0].width, alone[0].width, 1280])
        // A row of which something is missing would be another one.
        let all = strokes(fraction + one), damaged = Handwriting.Stroke(id: "", x: nil, y: nil, on: nil, data: "AQAC")
        for counts in [[], [4, 0], [3], [3, 2], [-1, 5], [Int.max, 1], [1, 1, 1, 1, 1]] { precondition(InkPicture.rows(all, counts, longest: 1280) == nil, "\(counts)") }
        precondition(InkPicture.rows(all + [damaged], [3, 2], longest: 1280) == nil && InkPicture.rows([], [], longest: 1280) == nil)
    }

    static func rest() {
        let rest = InkRest()
        precondition(rest.left(5) == nil)
        rest.pencil(true)
        precondition(rest.left(0.3) == 0.3)
        rest.pencil(false)
        precondition(rest.left(0.3)! > 0.2 && rest.left(5)! > 4.9 && rest.left(0) == nil)
        // After a stroke the next one often follows: also a search waits a little then.
        rest.written()
        precondition(rest.left(0.3)! > 1.9 && rest.left(5)! > 4.9)
        rest.away(true)
        precondition(rest.left(0) == 0)
        rest.away(false)
        precondition(rest.changes == 5)
    }

    // MARK: Notes

    static func library(_ root: URL) async throws {
        let looks = Looks(), rest = InkRest(), told = Told(), notes = root.appendingPathComponent("Notes"), caches = root.appendingPathComponent("Caches")
        try FileManager.default.createDirectory(at: notes, withIntermediateDirectories: true)
        let texts = NoteTexts(folder: caches.appendingPathComponent("NoteTexts"), script: URL(fileURLWithPath: CommandLine.arguments[1]))
        func start() async -> NoteInk {
            let ink = NoteInk(folder: caches.appendingPathComponent("NoteInk"), texts: texts, rest: rest, tired: { looks.tired() }, look: looks.look)
            await ink.follow(told.tell)
            return ink
        }
        func file(_ name: String, _ sheets: [[Word]]) throws -> URL {
            let file = notes.appendingPathComponent(name + ".sigma")
            try note(sheets).write(to: file)
            return file
        }
        func one(_ name: String, _ modified: Double = 1) -> NoteInk.Note { .init(key: "local:" + name, file: notes.appendingPathComponent(name + ".sigma"), modified: modified) }
        func name(_ note: String) -> String { NoteCache.name(for: "local:" + note) }
        var ink = await start()

        // Each note once, the newest first, a line for each sheet with its page. Whoever shows the results is told after each note.
        _ = try file("一", [[("abc", 50, 50), ("de", 50, 200)], [], [("xyz", 50, 50)]])
        _ = try file("二", [[("mn", 50, 50)]])
        _ = try file("空", [])
        // The first look after the start is not a quiet one, until there was one to its end: Vision prepares itself for that.
        looks.during = { _, rest in
            guard looks.all.count == 1 else { return }
            for down in [true, false] { rest.pencil(down) }
            throw CancellationError()
        }
        var count = await ink.read([one("一"), one("二", 2), one("空", 0)])
        precondition(count == 3)
        await until { told.all.count == 3 }
        precondition(told.take() == [.init([name("二")], 2), .init([name("一")], 1), .init([name("空")], 0)])
        var seen = looks.take(), kept = await ink.kept(["一", "二", "空", "無い"].map(name))
        precondition(seen.map(\.words) == [["mn"], ["mn"], ["abc", "de", "xyz"]] && seen.map(\.quietly) == [false, false, true])
        precondition(kept == [name("一"): "\n1\tabc de\n3\txyz", name("二"): "\n1\tmn"])
        looks.during = nil

        // Nothing is read twice, also after the app has started again. The files have nothing of it.
        ink = await start()
        count = await ink.read([one("一"), one("二", 2), one("空", 0)])
        precondition(count == 0)
        // Of a note which has changed only what changed is read: a letter more in one line, another line gone, a sheet moved.
        _ = try file("一", [[("abc", 50, 50), ("def", 50, 200)], [("xyz", 90, 400)]])
        await ink.search(true)
        count = await ink.read([one("一", 3), one("二", 2)])
        await until { told.all.count == 1 }
        seen = looks.take()
        kept = await ink.kept([name("一")])
        precondition(count == 1 && seen.map(\.words) == [["def"]] && !seen[0].quietly && kept == [name("一"): "\n1\tabc def\n2\txyz"])
        _ = told.take()

        // The pencil stops it at once, and it goes on when the hand rests. What was read before that is not read again.
        await ink.leave()
        _ = try file("長い", (0..<40).map { page in [(word(page), 50, 50), (word(page + 100), 50, 9000)] })
        let writes = Flag()
        looks.during = { words, rest in
            guard looks.all.count == 3, !writes.is else { return }
            writes.is = true
            let begun = rest.changes
            rest.pencil(true)
            precondition(rest.changes != begun)
            throw CancellationError()
        }
        await ink.search(true)
        _ = await ink.read([one("長い")])
        await until { writes.is }
        try await Task.sleep(for: .seconds(0.7))
        precondition(looks.all.count == 3 && told.all.isEmpty)
        rest.pencil(false)
        await until { told.all.count == 1 }
        seen = looks.take()
        precondition(seen[3].words == seen[2].words && Set(seen.flatMap(\.words)).count == 80 && seen.flatMap(\.words).count == 80 + seen[2].words.count)
        precondition(seen[3].at - seen[2].at > 0.9)
        kept = await ink.kept([name("長い")])
        precondition(kept[name("長い")]!.split(separator: "\n").count == 40 && kept[name("長い")]!.hasSuffix("\n40\t\(word(39)) \(word(139))"))
        looks.during = nil
        _ = told.take()

        // When the library goes, no more of it is read. What was read is there, and the rest follows the next time.
        _ = try file("半分", (0..<40).map { page in [(word(page + 200), 50, 50), (word(page + 300), 50, 9000)] })
        let left = Flag()
        looks.during = { [ink] _, _ in
            guard looks.all.count == 2, !left.is else { return }
            left.is = true
            let done = DispatchSemaphore(value: 0)
            Task { await ink.leave(); done.signal() }
            done.wait()
        }
        await ink.search(true)
        _ = await ink.read([one("半分")])
        await until { left.is }
        try await Task.sleep(for: .seconds(5.2))
        seen = looks.take()
        kept = await ink.kept([name("半分")])
        precondition(seen.count == 2 && kept[name("半分")]!.contains("\n1\t\(word(200)) \(word(300))") && kept[name("半分")]!.hasSuffix("\n40\t"))
        looks.during = nil
        await ink.search(true)
        count = await ink.read([one("半分"), one("二", 2)])
        await until { told.all.count == 1 }
        precondition(count == 1 && Set(looks.all.flatMap(\.words)).isDisjoint(with: seen.flatMap(\.words)) && looks.take().flatMap(\.words).count == 80 - seen.flatMap(\.words).count)
        _ = told.take()

        // What cannot be read is not tried again and again, but the next time the library is read. A note without its file has no answer either.
        _ = try file("壊れた", [[("abq", 50, 50)]])
        looks.during = { _, _ in throw CocoaError(.featureUnsupported) }
        count = await ink.read([one("壊れた"), one("無い")])
        await until { told.all.count == 2 }
        precondition(count == 2 && looks.take().count == 1)
        looks.during = nil
        _ = told.take()
        count = await ink.read([one("壊れた"), one("一", 3)])
        await until { told.all.count == 1 }
        kept = await ink.kept([name("壊れた"), name("無い")])
        precondition(count == 1 && kept == [name("壊れた"): "\n1\tabq"])
        _ = (told.take(), looks.take())

        // A low battery or a hot iPad allows only what someone waits for.
        _ = try file("後で", [[("later", 50, 50)]])
        looks.tired = { true }
        await ink.search(false)
        _ = await ink.read([one("後で")])
        try await Task.sleep(for: .seconds(1.5))
        precondition(looks.all.isEmpty)
        await ink.search(true)
        await until { told.all.count == 1 }
        looks.tired = { false }
        _ = (told.take(), looks.take())
        // The pencil comes down in the very moment in which a picture is to be read. That one is not lost: it is read when the hand rests.
        _ = try file("触れた", [[("touch", 50, 50)]])
        await ink.search(false)
        let asked = Flag(), touched = Flag()
        looks.tired = {
            if asked.is, !touched.is { rest.pencil(true); touched.is = true }
            asked.is = true
            return false
        }
        looks.during = { _, rest in if rest.left(0) != nil { throw CancellationError() } }
        _ = await ink.read([one("触れた")])
        await until { touched.is }
        try await Task.sleep(for: .seconds(0.3))
        precondition(told.all.isEmpty)
        rest.pencil(false)
        await until { told.all.count == 1 }
        kept = await ink.kept([name("触れた")])
        precondition(kept == [name("触れた"): "\n1\ttouch"])
        (looks.tired, looks.during) = ({ false }, nil)
        await ink.search(true)
        _ = (told.take(), looks.take())

        // A note keeps its words under another name, and leaves none when it goes, also with its folder.
        await ink.move("local:二", to: "local:数学/二")
        kept = await ink.kept([name("二"), name("数学/二")])
        precondition(kept == [name("数学/二"): "\n1\tmn"])
        await ink.forget("local:数学")
        await ink.keep(only: [name("一"), name("長い"), name("数学/二")])
        kept = await ink.kept(["一", "数学/二", "長い", "半分"].map(name))
        precondition(Set(kept.keys) == [name("一"), name("長い")])
        // It goes while it is read: nothing of it comes back.
        _ = try file("消す", [[("gone", 50, 50)]])
        let removed = Flag()
        looks.during = { [ink] _, _ in
            let done = DispatchSemaphore(value: 0)
            Task { await ink.leave(); await ink.forget("local:消す"); done.signal() }
            done.wait()
            removed.is = true
        }
        _ = await ink.read([one("消す")])
        await until { removed.is }
        try await Task.sleep(for: .seconds(0.3))
        kept = await ink.kept([name("消す")])
        precondition(kept.isEmpty)
        let bytes = try note([[("gone", 50, 50)]]), same = try Data(contentsOf: notes.appendingPathComponent("消す.sigma"))
        precondition(bytes == same)
        // The reader of another version begins anew, and what the old one kept is gone.
        let versions = try FileManager.default.contentsOfDirectory(atPath: caches.appendingPathComponent("NoteInk").path)
        precondition(versions == ["\(InkReader.version)-\(VNRecognizeTextRequest.currentRevision)"])
    }

    static func openNote(_ root: URL) async throws {
        let looks = Looks(), rest = InkRest(), told = Told(), key = "local:開いた", name = NoteCache.name(for: "local:開いた")
        let texts = NoteTexts(folder: root.appendingPathComponent("NoteTexts"), script: URL(fileURLWithPath: CommandLine.arguments[1]))
        let ink = NoteInk(folder: root.appendingPathComponent("NoteInk"), texts: texts, rest: rest, tired: { false }, look: looks.look)
        await ink.follow(told.tell)
        func open(_ words: [Word]) throws -> NoteInk.Note { .init(key: key, file: root.appendingPathComponent("無い.sigma"), modified: 1, open: try note([words])) }

        // While it is written in, nothing is read: only some seconds after the last stroke, and then what is there by then.
        rest.written()
        try await ink.changed(open([("abc", 50, 50)]))
        try await Task.sleep(for: .seconds(1))
        rest.written()
        let last = ProcessInfo.processInfo.systemUptime
        try await ink.changed(open([("abc", 50, 50), ("defg", 50, 200)]))
        await until { told.all.count == 1 }
        var seen = looks.take(), kept = await ink.kept([name])
        precondition(seen.map(\.words) == [["abc", "defg"]] && seen[0].at - last >= 5 && kept == [name: "\n1\tabc defg"])
        _ = told.take()

        // The page asks for the sheets as it has them. What was read before is there at once.
        let writing = await texts.ink(in: try note([[("abc", 50, 50)], [("new", 50, 50), ("defg", 50, 200)]]))!
        var words = await ink.words(of: writing, in: key, waits: false)
        precondition(words == [ReadInk(text: "abc", at: [0, 1, 2]), nil] && looks.all.isEmpty)
        // It comes before the notes, and is read after a short rest, but not between two strokes.
        rest.written()
        try await ink.changed(open([("other", 50, 50)]))
        let asked = ProcessInfo.processInfo.systemUptime
        words = await ink.words(of: writing, in: key, waits: true)
        seen = looks.take()
        precondition(words == [ReadInk(text: "abc", at: [0, 1, 2]), ReadInk(text: "new defg", at: [0, 1, 2, 4, 5, 6, 7])])
        precondition(seen.map(\.words) == [["new"]] && !seen[0].quietly && (1.9..<3).contains(seen[0].at - asked))
        words = await ink.words(of: writing, in: key, waits: false)
        precondition(words.allSatisfy { $0 != nil } && looks.all.isEmpty)
        await until { told.all.count == 1 }
        (seen, kept) = (looks.take(), await ink.kept([name]))
        precondition(seen.map(\.words) == [["other"]] && seen[0].quietly && kept == [name: "\n1\tother"])
        let none = await ink.words(of: "{", in: key, waits: true), empty = await ink.words(of: "[]", in: key, waits: true)
        precondition(none.isEmpty && empty.isEmpty)
    }

    static func sharedMaterial(_ root: URL) async throws {
        let looks = Looks(), rest = InkRest()
        let texts = NoteTexts(folder: root.appendingPathComponent("NoteTexts"), script: URL(fileURLWithPath: CommandLine.arguments[1]))
        let ink = NoteInk(folder: root.appendingPathComponent("NoteInk"), texts: texts, rest: rest, tired: { false }, look: looks.look)
        let writing = await texts.ink(in: try note([[("abc", 50, 50)]]))!
        let first = await ink.words(of: writing, in: nil, waits: true), again = await ink.words(of: writing, in: nil, waits: false)
        precondition(first == [ReadInk(text: "abc", at: [0, 1, 2])] && again == first && looks.take().count == 1)
        // It is in the memory only, and goes with the account.
        precondition(!FileManager.default.fileExists(atPath: root.path))
        await ink.forgetShared()
        let gone = await ink.words(of: writing, in: nil, waits: false)
        precondition(gone == [nil])
    }

    // MARK: Vision

    static func vision() async throws {
        let lines = ["三角形の山", "日本の円", "AB=25"], size = 30.0
        var strokes = [Handwriting.Stroke](), letters = [Character]()
        for (row, line) in lines.enumerated() {
            for (i, letter) in line.enumerated() {
                for path in glyphs[letter]! {
                    let points = stride(from: 0, to: path.count, by: 2).map { CGPoint(x: 60 + Double(i) * size * 1.15 + path[$0] / 100 * size, y: 80 + Double(row) * size * 2 + path[$0 + 1] / 100 * size) }
                    strokes.append(.init(id: "\(strokes.count)", x: nil, y: nil, on: nil, data: data(points)))
                    letters.append(letter)
                }
            }
        }
        let parts = InkParts.cut(strokes), clock = ContinuousClock()
        _ = try InkReader.read(parts) // Its models are loaded with the first one.
        var begun = clock.now
        let all = try InkReader.read(parts), whole = clock.now - begun, sheet = InkParts.together(parts, all, strokes: strokes.count)
        precondition(lines.allSatisfy { sheet.text.filter { $0 != " " }.contains($0) }, "Vision read: \(sheet.text)")
        precondition(sheet.text == sheet.text.precomposedStringWithCompatibilityMapping)
        // Each stroke stands at the letter which it is a part of.
        let text = Array(sheet.text.utf16), right = zip(sheet.at, letters).filter { at, letter in at >= 0 && String(utf16CodeUnits: [text[at]], count: 1) == String(letter) }.count
        precondition(right * 10 >= letters.count * 9, "\(right) of \(letters.count) strokes stand at their letter")

        // Where the Neural Engine fails, the processor reads. What the hand has stopped is not read then.
        var devices = [MLComputeDevice?]()
        let again = try InkReader.read(parts, run: { request, image in
            devices.append(request.computeDevice(for: .main))
            if devices.count == 1 { throw CocoaError(.featureUnsupported) }
            try VNImageRequestHandler(cgImage: image).perform([request])
        }), other = InkParts.together(parts, again, strokes: strokes.count).text
        precondition(devices.count == 2 && lines.allSatisfy { other.filter { $0 != " " }.contains($0) }, "The processor read: \(other)")
        guard case .none = devices[0], case .cpu = devices[1] else { preconditionFailure("\(devices)") }
        for stop in [CancellationError(), NSError(domain: VNErrorDomain, code: VNErrorCode.requestCancelled.rawValue)] as [Error] {
            var runs = 0
            let read = try? InkReader.read(parts, run: { _, _ in runs += 1; throw stop })
            precondition(read == nil && runs == 1)
        }

        // It stops with the first touch of the pencil, which does not wait for that, and reads it again when the hand rests.
        let rest = InkRest(), touches = Touches()
        for delay in [0.0, 5, 20, 60] {
            begun = clock.now
            let reading = Task.detached { try? InkReader.read(parts, begin: { request in
                rest.stops(request)
                DispatchQueue.global(qos: .userInteractive).asyncAfter(deadline: .now() + delay / 1000) {
                    let touch = clock.now
                    rest.pencil(true)
                    touches.add(clock.now - touch)
                }
            }) }
            let read = await reading.value
            // A touch at the very end may come too late. Then there is all of it.
            precondition(read == nil || delay > 5 && read == all, "It was read to the end after \(clock.now - begun)")
            rest.pencil(false)
        }
        precondition(touches.longest < .milliseconds(10), "\(touches.longest)")
        print("Vision: \(sheet.text) in \(whole), stops for a touch of \(touches.longest) at most")
    }

    // MARK: What is written

    typealias Word = (String, Double, Double)
    private static let alphabet = Array("abcdefghijklmnopqrstuvwxyz0123456789")
    /// A word in which the bend of each stroke tells its letter. `Looks` reads it.
    static func written(_ word: String, _ x: Double, _ y: Double) -> [[CGPoint]] {
        word.enumerated().map { i, letter in
            let x = x + Double(i) * 24, bend = Double(alphabet.firstIndex(of: letter)!) / 2
            return [CGPoint(x: x, y: y), CGPoint(x: x + bend, y: y + 10), CGPoint(x: x, y: y + 20)]
        }
    }
    static func read(_ paths: [[CGPoint]]) -> String { String(paths.map { alphabet[Int((($0[1].x - $0[0].x) * 2).rounded())] }) }
    static func word(_ number: Int) -> String { "w" + String(1000 + number) }

    /// A note with a sheet for each of these. The strokes lie elsewhere now than where they were written.
    static func note(_ sheets: [[Word]]) throws -> Data {
        let strokes = sheets.enumerated().flatMap { leaf, words in
            words.flatMap { written($0, $1, $2) }.enumerated().map { i, path -> [String: Any] in
                ["id": "s\(leaf)-\(i)", "brush": "pen", "color": "#000000", "size": 2, "data": data(path.map { CGPoint(x: $0.x + 400, y: $0.y + 2000) }),
                 "pin": ["type": "sheet", "sectionId": "section", "leaf": leaf, "dx": path[0].x, "dy": path[0].y] as [String: Any]]
            }
        }
        return try JSONSerialization.data(withJSONObject: ["docId": "doc", "version": "2.1", "content": [["type": "pageSection", "id": "section"]],
            "ink": ["chunks": [["id": "chunk", "strokes": strokes]]]], options: .sortedKeys)
    }

    /// A stroke as the page writes it (docs/sigma-doc-schema.md). Its check sum is not looked at here.
    static func data(_ points: [CGPoint]) -> String {
        var bytes: [UInt8] = [1, 0], x = 0, y = 0
        func put(_ value: Int) { var rest = value; while rest >= 128 { bytes.append(UInt8(rest % 128) | 128); rest /= 128 }; bytes.append(UInt8(rest)) }
        put(points.count)
        for point in points {
            let to = (x: Int((point.x * 10).rounded()), y: Int((point.y * 10).rounded()))
            for by in [to.x - x, to.y - y] { put(by >= 0 ? by * 2 : -by * 2 - 1) }
            (x, y) = to
        }
        return Data(bytes + [0, 0, 0, 0]).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    /// Letters as they are written, stroke by stroke, in a field of 100 by 100.
    private static let glyphs: [Character: [[Double]]] = [
        "三": [[18, 18, 82, 16], [26, 48, 74, 47], [8, 84, 92, 83]],
        "角": [[40, 4, 30, 18, 14, 32], [38, 14, 66, 13, 52, 30], [24, 32, 23, 66, 10, 95], [24, 32, 80, 31, 80, 92, 70, 86], [51, 32, 51, 68], [24, 50, 79, 50], [23, 68, 79, 68]],
        "形": [[10, 16, 54, 15], [6, 46, 58, 45], [22, 16, 21, 58, 8, 90], [42, 16, 42, 92], [92, 8, 78, 24, 62, 34], [94, 36, 80, 52, 62, 62], [97, 62, 82, 82, 58, 96]],
        "の": [[54, 22, 46, 48, 34, 72, 22, 74, 13, 58, 20, 36, 40, 20, 62, 18, 80, 30, 86, 50, 80, 72, 60, 86]],
        "山": [[50, 10, 50, 84], [16, 40, 16, 86, 84, 85], [84, 38, 84, 90]],
        "日": [[24, 10, 24, 92], [24, 11, 76, 10, 76, 92], [24, 49, 75, 49], [24, 88, 75, 88]],
        "本": [[10, 30, 90, 29], [50, 5, 50, 96], [48, 31, 34, 58, 8, 80], [52, 31, 68, 58, 93, 78], [33, 72, 67, 72]],
        "円": [[18, 12, 18, 94], [18, 13, 82, 12, 82, 92, 72, 88], [50, 13, 50, 48], [18, 49, 81, 49]],
        "A": [[50, 6, 32, 50, 16, 94], [50, 6, 68, 50, 84, 94], [28, 64, 72, 63]],
        "B": [[22, 6, 22, 94], [22, 7, 56, 9, 70, 20, 68, 36, 52, 46, 23, 48], [23, 48, 60, 50, 78, 62, 78, 80, 62, 92, 23, 94]],
        "2": [[22, 28, 30, 12, 48, 6, 68, 12, 74, 28, 66, 48, 44, 72, 20, 94, 80, 93]],
        "5": [[30, 8, 26, 44, 46, 38, 66, 44, 77, 62, 70, 84, 50, 94, 28, 91, 18, 82], [30, 8, 74, 7]],
        "=": [[14, 40, 86, 39], [14, 64, 86, 63]],
    ]

    // MARK: Who looks, and who is told

    /// It reads what `written` makes, and remembers when it was asked to.
    final class Looks: @unchecked Sendable {
        struct Look { let words: [String]; let quietly: Bool; let at: Double }
        private let lock = NSLock()
        private var looks = [Look]()
        /// Whether the battery is low. It is asked right before something is read for which nobody waits.
        var tired: () -> Bool = { false }
        /// What happens while it looks.
        var during: ((_ words: [String], _ rest: InkRest) throws -> Void)?
        var all: [Look] { lock.withLock { looks } }
        func take() -> [Look] { lock.withLock { defer { looks = [] }; return looks } }
        @Sendable func look(_ parts: [InkPart], _ quietly: Bool, _ rest: InkRest) throws -> [ReadInk] {
            let words = parts.map { NoteInkTest.read($0.paths) }
            lock.withLock { looks.append(.init(words: words, quietly: quietly, at: ProcessInfo.processInfo.systemUptime)) }
            try during?(words, rest)
            return words.map { ReadInk(text: $0, at: Array(0..<$0.count)) }
        }
    }
    final class Told: @unchecked Sendable {
        struct Note: Equatable {
            let names: [String], left: Int
            init(_ names: [String], _ left: Int) { self.names = names; self.left = left }
        }
        private let lock = NSLock()
        private var notes = [Note]()
        var all: [Note] { lock.withLock { notes } }
        func take() -> [Note] { lock.withLock { defer { notes = [] }; return notes } }
        @Sendable func tell(_ names: [String], _ left: Int) { lock.withLock { notes.append(.init(names, left)) } }
    }
    final class Touches: @unchecked Sendable {
        private let lock = NSLock()
        private var times = [Duration]()
        var longest: Duration { lock.withLock { times.max() ?? .zero } }
        func add(_ time: Duration) { lock.withLock { times.append(time) } }
    }
    final class Flag: @unchecked Sendable { var `is` = false }
    static func until(_ done: () -> Bool, line: Int = #line) async {
        for _ in 0..<2000 { if done() { return }; try? await Task.sleep(for: .milliseconds(10)) }
        preconditionFailure("Line \(line) waited for 20 seconds")
    }
}
