import CoreGraphics
import CoreML
import CoreText
import CryptoKit
import Foundation
import Vision

/// What is written by hand on one sheet of a note, or around one thing on it: the page and the app take it out of the note
/// with the same code (`handwriting.ts`).
struct Handwriting: Decodable, Sendable {
    struct Stroke: Decodable, Sendable {
        let id: String
        /// Where it begins. Without it, where it was written.
        let x: Double?, y: Double?
        /// `x` and `y` count from this place, of which only the note laid out would tell where it is. Without it, from the edge.
        let on: String?
        let data: String
    }
    /// Which page it is on, from 1, where that is known without laying out the note.
    let page: Int?
    let strokes: [Stroke]
    /// How many of the strokes each row has, one row after the other. Without it they belong together as they are.
    var rows: [Int]?
}

/// What stands in a part of the writing.
struct ReadInk: Codable, Equatable, Sendable {
    var text = ""
    /// For each stroke, at which letter of the text (UTF-16) it stands. -1: at none of them.
    var at = [Int]()
}

/// The writing of a sheet, cut into parts which are read by themselves. Vision reads a sheet with small letters as a whole or not
/// at all, and what is written later on another part of the sheet leaves this one as it is: it need not be read again.
struct InkPart: Sendable {
    /// The strokes, by their place in the sheet. Lines and frames which are no letters are in no part.
    let strokes: [Int]
    let paths: [[CGPoint]]
    let box: CGRect
    /// How large the letters are.
    let letter: CGFloat
    /// The same writing has the same name, wherever it lies and whichever note it is in.
    let name: String
}

enum InkParts {
    /// The strokes in their places on the sheet. `nil`: the data of one cannot be read.
    static func placed(_ strokes: [Handwriting.Stroke]) -> [[CGPoint]?] {
        let written = strokes.map { points($0.data) }
        /// Where the things lie on which strokes hang, as most of these strokes tell it: one which was moved since does not know.
        var origins = [String: CGPoint]()
        for (on, some) in Dictionary(grouping: strokes.indices.filter { strokes[$0].on != nil && written[$0] != nil }, by: { strokes[$0].on! }) {
            func middle(_ value: (Int) -> CGFloat) -> CGFloat { some.map(value).sorted()[some.count / 2] }
            origins[on] = CGPoint(x: middle { written[$0]![0].x - (strokes[$0].x ?? 0) }, y: middle { written[$0]![0].y - (strokes[$0].y ?? 0) })
        }
        return strokes.indices.map { i in
            guard let points = written[i], let x = strokes[i].x, let y = strokes[i].y else { return written[i] }
            let origin = strokes[i].on.flatMap { origins[$0] } ?? .zero, dx = origin.x + x - points[0].x, dy = origin.y + y - points[0].y
            return points.map { CGPoint(x: $0.x + dx, y: $0.y + dy) }
        }
    }

    private static let sextets: [UInt8] = {
        var table = [UInt8](repeating: 255, count: 256)
        for (i, c) in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".utf8.enumerated() { table[Int(c)] = UInt8(i) }
        return table
    }()
    /// The points of a stroke (docs/sigma-doc-schema.md 「筆跡のデータ」). How hard and when the pencil was there tells no letter.
    static func points(_ data: String) -> [CGPoint]? {
        var bytes = [UInt8](), bits: UInt32 = 0, count = 0
        bytes.reserveCapacity(data.utf8.count * 3 / 4)
        for c in data.utf8 {
            let value = sextets[Int(c)]
            guard value < 64 else { return nil }
            bits = bits << 6 | UInt32(value)
            count += 6
            if count >= 8 { count -= 8; bytes.append(UInt8(truncatingIfNeeded: bits >> UInt32(count))) }
        }
        // The first version, its flags, and the check sum at the end.
        guard bytes.count >= 7, bytes[0] == 1 else { return nil }
        var at = 2
        func number() -> Int? {
            var value = 0, shift = 0
            while at < bytes.count - 4, shift < 35 {
                let byte = Int(bytes[at])
                at += 1
                value |= (byte & 0x7f) << shift
                if byte < 0x80 { return value }
                shift += 7
            }
            return nil
        }
        func signed() -> Int? { number().map { $0 & 1 == 0 ? $0 / 2 : -($0 + 1) / 2 } }
        guard let n = number(), n > 0, n <= 65_535 else { return nil }
        var points = [CGPoint](), x = 0, y = 0
        points.reserveCapacity(n)
        for _ in 0..<n {
            guard let dx = signed(), let dy = signed() else { return nil }
            x += dx
            y += dy
            points.append(CGPoint(x: Double(x) / 10, y: Double(y) / 10))
        }
        return points
    }

    /// Gaps between the parts, and how tall one may be, in letters. The parts of 二 are nearer to each other than the first.
    private static let rowGap: CGFloat = 0.55, columnGap: CGFloat = 1.8, tallest: CGFloat = 30
    /// No board is as large. What a damaged note has beyond that, or nowhere, is not read.
    private static let farthest: CGFloat = 1e7

    static func cut(_ strokes: [Handwriting.Stroke]) -> [InkPart] {
        let paths = placed(strokes), boxes = paths.map { $0.map(bounds) ?? .null }
        let all = paths.indices.filter { paths[$0] != nil && isNear(boxes[$0]) }
        guard !all.isEmpty else { return [] }
        let letter = size(all.map { boxes[$0] }), fits = all.filter { isLetter(boxes[$0], letter) }
        return split(fits, boxes, letter).map { own in
            let box = own.reduce(CGRect.null) { $0.union(boxes[$1]) }
            // A few strokes alone may be ones, dashes or dots.
            let size = own.count < 8 ? letter : self.size(own.map { boxes[$0] })
            return InkPart(strokes: own, paths: own.map { paths[$0]! }, box: box, letter: size, name: name(own.map { paths[$0]! }, from: box.origin))
        }
    }

    static func isNear(_ box: CGRect) -> Bool { [box.minX, box.minY, box.maxX, box.maxY].allSatisfy { abs($0) < farthest } }
    static func bounds(_ points: [CGPoint]) -> CGRect {
        var (left, top, right, bottom) = (points[0].x, points[0].y, points[0].x, points[0].y)
        for p in points.dropFirst() {
            left = min(left, p.x); right = max(right, p.x)
            top = min(top, p.y); bottom = max(bottom, p.y)
        }
        return CGRect(x: left, y: top, width: right - left, height: bottom - top)
    }
    /// Most letters have a stroke which is nearly as high as they are.
    static func size(_ boxes: [CGRect]) -> CGFloat {
        let heights = boxes.map(\.height).sorted()
        return max(8, 1.8 * heights[heights.count * 85 / 100])
    }
    /// Frames, underlines and curves are no letters, and hold together what is not.
    private static func isLetter(_ box: CGRect, _ letter: CGFloat) -> Bool {
        box.height < 3 * letter && !(box.width > 2.5 * letter && box.height < 0.25 * letter)
    }

    /// First between the lines, then between what stands side by side, and so on, in the order in which it is read.
    private static func split(_ own: [Int], _ boxes: [CGRect], _ letter: CGFloat) -> [[Int]] {
        guard own.count > 1 else { return own.isEmpty ? [] : [own] }
        let rows = groups(own, rowGap * letter) { (boxes[$0].minY, boxes[$0].maxY) }
        if rows.count > 1 { return rows.flatMap { split($0, boxes, letter) } }
        let columns = groups(own, columnGap * letter) { (boxes[$0].minX, boxes[$0].maxX) }
        if columns.count > 1 { return columns.flatMap { split($0, boxes, letter) } }
        // Lines without room between them go together as long as they are not too many.
        var parts = [[Int]](), top = CGFloat.infinity
        for row in groups(own, 0.05 * letter, by: { (boxes[$0].minY, boxes[$0].maxY) }) {
            let bottom = row.map { boxes[$0].maxY }.max()!
            if parts.isEmpty || bottom - top > tallest * letter { parts.append(row); top = row.map { boxes[$0].minY }.min()! }
            else { parts[parts.count - 1] += row }
        }
        return parts
    }
    private static func groups(_ own: [Int], _ gap: CGFloat, by range: (Int) -> (CGFloat, CGFloat)) -> [[Int]] {
        var groups = [[Int]](), end = -CGFloat.infinity
        for i in own.sorted(by: { range($0).0 < range($1).0 }) {
            let (from, to) = range(i)
            if groups.isEmpty || from - end > gap { groups.append([i]) } else { groups[groups.count - 1].append(i) }
            end = max(end, to)
        }
        return groups.map { $0.sorted() }
    }
    /// What stands on a sheet: its parts one after the other. Without room for more in its line, a word goes on in the line below.
    static func together(_ parts: [InkPart], _ read: [ReadInk], strokes: Int) -> ReadInk {
        var sheet = ReadInk(text: "", at: Array(repeating: -1, count: strokes)), above: InkPart?
        for (part, own) in zip(parts, read) where !own.text.isEmpty {
            if let above {
                let line = part.box.minY - above.box.maxY, right = parts.filter { $0.box.minX < above.box.maxX && above.box.minX < $0.box.maxX }.map(\.box.maxX).max()!
                let goesOn = line > -above.letter && line < 2.5 * above.letter && part.box.minX < above.box.midX && above.box.maxX > right - 1.5 * above.letter
                if !goesOn || !InkReader.isWide(sheet.text.last!) || !InkReader.isWide(own.text.first!) { sheet.text += " " }
            }
            let start = sheet.text.utf16.count
            for (stroke, at) in zip(part.strokes, own.at) where at >= 0 { sheet.at[stroke] = start + at }
            sheet.text += own.text
            above = part
        }
        return sheet
    }

    private static func name(_ paths: [[CGPoint]], from origin: CGPoint) -> String {
        var hash = SHA256()
        for path in paths {
            let places = path.flatMap { [Int32((($0.x - origin.x) * 10).rounded()), Int32((($0.y - origin.y) * 10).rounded())] } + [.min]
            places.withUnsafeBytes { hash.update(bufferPointer: $0) }
        }
        return hash.finalize().prefix(16).reduce(into: "") { $0 += String($1 >> 4, radix: 16) + String($1 & 15, radix: 16) }
    }
}

/// Draws writing for whoever reads it: black on white, all lines equally thick, whatever pen and color it was written with.
enum InkPicture {
    struct Part {
        let paths: [[CGPoint]]
        /// What the paths take up on their sheet, how large it is drawn, and where in the picture its corner lies.
        let box: CGRect, scale: CGFloat, corner: CGPoint
    }

    /// `print` draws what is not written by hand, from the upper left corner.
    static func draw(_ parts: [Part], line: CGFloat, width: CGFloat, height: CGFloat, print: (CGContext) -> Void = { _ in }) -> CGImage? {
        guard let context = CGContext(data: nil, width: Int(width.rounded(.up)), height: Int(height.rounded(.up)), bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return nil }
        context.setFillColor(gray: 1, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: context.width, height: context.height))
        context.translateBy(x: 0, y: CGFloat(context.height))
        context.scaleBy(x: 1, y: -1)
        context.setStrokeColor(gray: 0, alpha: 1)
        context.setLineWidth(line)
        context.setLineCap(.round)
        context.setLineJoin(.round)
        for part in parts {
            for path in part.paths {
                let points = path.map { CGPoint(x: ($0.x - part.box.minX) * part.scale + part.corner.x, y: ($0.y - part.box.minY) * part.scale + part.corner.y) }
                context.move(to: points[0])
                if points.count == 1 { context.addLine(to: points[0]) } else { context.addLines(between: points) }
                context.strokePath()
            }
        }
        print(context)
        return context.makeImage()
    }

    /// How high the letters are drawn where some strokes are read as a whole, with room for the small ones in an exponent, and the white around them.
    private static let letter: CGFloat = 96, margin: CGFloat = 32

    /// All of the strokes. `nil`: there are none, or one of them cannot be drawn.
    private static func drawable(_ strokes: [Handwriting.Stroke]) -> (paths: [[CGPoint]], boxes: [CGRect])? {
        let paths = InkParts.placed(strokes).compactMap { $0 }, boxes = paths.map(InkParts.bounds)
        return !strokes.isEmpty && paths.count == strokes.count && boxes.allSatisfy(InkParts.isNear) ? (paths, boxes) : nil
    }

    /// Some strokes of a sheet, as they lie to each other. No side is longer than `longest`. `nil`: there are none, or one of them cannot be drawn.
    static func whole(_ strokes: [Handwriting.Stroke], longest: CGFloat) -> CGImage? {
        guard let (paths, boxes) = drawable(strokes) else { return nil }
        let box = boxes.reduce(CGRect.null) { $0.union($1) }, size = InkParts.size(boxes)
        let scale = min(letter / size, (longest - 2 * margin) / max(1, box.width, box.height))
        return draw([Part(paths: paths, box: box, scale: scale, corner: CGPoint(x: margin, y: margin))], line: max(1.5, size * scale * 0.065),
                    width: min(longest, box.width * scale + 2 * margin), height: min(longest, box.height * scale + 2 * margin))
    }

    /// How many pictures the rows of one answer may take, where the number of a row stands, and how far in a row may begin.
    private static let mostPictures = 8, gutter: CGFloat = 76, indent: CGFloat = 4 * letter

    /// The rows of an answer, one below the other, each between two lines and behind its number: so whoever reads them can say in which of
    /// them something is wrong (`grade.ts`), and none runs into the next one. They are spread over as many pictures as they need, for a
    /// model looks at each of them only so closely. `counts`: how many of the strokes each row has. `nil`: as with `whole`, or the counts are of other strokes.
    static func rows(_ strokes: [Handwriting.Stroke], _ counts: [Int], longest: CGFloat) -> [CGImage]? {
        guard let (paths, boxes) = drawable(strokes), !counts.isEmpty, counts.count <= strokes.count, counts.allSatisfy({ 1...strokes.count ~= $0 }),
              counts.reduce(0, +) == strokes.count else { return nil }
        var from = 0
        let own = counts.map { count -> (paths: ArraySlice<[CGPoint]>, box: CGRect) in
            defer { from += count }
            return (paths[from..<from + count], boxes[from..<from + count].reduce(.null) { $0.union($1) })
        }
        let size = InkParts.size(boxes), left = own.map(\.box.minX).min()!, room = longest - gutter - 2 * margin, highest = longest - 2 * margin
        /// All rows are drawn as large. Only one which would not fit into a picture then is smaller than the others.
        func pictures(_ common: CGFloat) -> [[(row: Int, scale: CGFloat, top: CGFloat)]] {
            var pictures = [[(row: Int, scale: CGFloat, top: CGFloat)]](), top = CGFloat.infinity
            for (row, (_, box)) in own.enumerated() {
                let scale = min(common, room / max(1, box.width), highest / max(1, box.height)), height = max(box.height * scale, common * size / 2)
                if top + height > longest - margin { pictures.append([]); top = margin }
                pictures[pictures.count - 1].append((row, scale, top + (height - box.height * scale) / 2))
                top += height + margin
            }
            return pictures
        }
        var common = letter / size, laid = pictures(common)
        while laid.count > mostPictures, common * size > 8 { common *= 0.8; laid = pictures(common) }
        guard laid.count <= mostPictures else { return nil }
        let line = max(1.5, size * common * 0.065)
        let images = laid.map { rows -> CGImage? in
            let parts = rows.map { row, scale, top -> Part in
                let box = own[row].box, width = box.width * scale
                return Part(paths: Array(own[row].paths), box: box, scale: scale, corner: CGPoint(x: gutter + margin + min((box.minX - left) * scale, indent, room - width), y: top))
            }
            /// Where one row ends and the next one begins.
            let bottoms = parts.map { $0.corner.y + $0.box.height * $0.scale }
            let edges = [0] + zip(bottoms, parts.dropFirst()).map { ($0 + $1.corner.y) / 2 } + [bottoms.last! + margin]
            let width = parts.map { $0.corner.x + $0.box.width * $0.scale }.max()! + margin
            return draw(parts, line: line, width: min(longest, width), height: min(longest, edges.last!)) { context in
                context.setLineWidth(2)
                context.setStrokeColor(gray: 0.7, alpha: 1)
                for edge in edges.dropFirst().dropLast() { context.strokeLineSegments(between: [CGPoint(x: 0, y: edge), CGPoint(x: width, y: edge)]) }
                context.setStrokeColor(gray: 0, alpha: 1)
                context.strokeLineSegments(between: [CGPoint(x: gutter, y: 0), CGPoint(x: gutter, y: edges.last!)])
                context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
                let font = CTFontCreateWithName("Helvetica" as CFString, 32, nil)
                for (place, edge) in zip(rows, zip(edges, edges.dropFirst())) {
                    let number = CTLineCreateWithAttributedString(NSAttributedString(string: "\(place.row + 1)", attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font]))
                    context.textPosition = CGPoint(x: gutter - 14 - CTLineGetTypographicBounds(number, nil, nil, nil), y: (edge.0 + edge.1) / 2 + CTFontGetCapHeight(font) / 2)
                    CTLineDraw(number, context)
                }
            }
        }
        return images.contains { $0 == nil } ? nil : images.compactMap { $0 }
    }
}

/// Reads the parts with the text recognition of the system. It works on the iPad itself, without a network.
enum InkReader {
    /// To be counted up when the parts are cut, drawn or put together in another way: then all of them are read again.
    static let version = 1
    /// How high the letters are drawn, and how large a picture may become. In these sizes Vision reads best (README).
    private static let letter: CGFloat = 40, widest: CGFloat = 2400, highest: CGFloat = 1600, margin: CGFloat = 24

    /// A scribble over the whole of a large board does not become a picture which the memory cannot hold.
    private static func scale(_ part: InkPart) -> CGFloat {
        min(letter / part.letter, (widest - 2 * margin) / max(1, part.box.width), 4 * highest / max(1, part.box.height))
    }

    /// Small parts go into one picture, one below the other: each look of Vision takes a while, however little there is to see.
    static func pictures(_ parts: [InkPart]) -> [[InkPart]] {
        var pictures = [[InkPart]](), height: CGFloat = 0
        for part in parts {
            let own = part.box.height * scale(part) + margin
            if pictures.isEmpty || height + own > highest { pictures.append([part]); height = own } else { pictures[pictures.count - 1].append(part); height += own }
        }
        return pictures
    }

    /// `begin` gets the request before it runs, so that it can be cancelled. `run` lets Vision look.
    static func read(_ parts: [InkPart], quietly: Bool = true, begin: (VNRecognizeTextRequest) -> Void = { _ in },
                     run: (VNRecognizeTextRequest, CGImage) throws -> Void = { try VNImageRequestHandler(cgImage: $1).perform([$0]) }) throws -> [ReadInk] {
        guard !parts.isEmpty else { return [] }
        let width = parts.map { $0.box.width * scale($0) }.max()! + 2 * margin
        var top = margin
        let places = parts.map { part in
            defer { top += part.box.height * scale(part) + margin }
            return top
        }
        let drawn = zip(parts, places).map { InkPicture.Part(paths: $0.paths, box: $0.box, scale: scale($0), corner: CGPoint(x: margin, y: $1)) }
        guard let image = InkPicture.draw(drawn, line: letter * 0.065, width: width, height: top) else { throw CocoaError(.coderInvalidValue) }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["ja-JP", "en-US"]
        request.preferBackgroundProcessing = quietly
        begin(request)
        do { try run(request, image) } catch {
            // While another app prepares the same models, the Neural Engine may fail, and then it fails until this app is started again.
            // Set to the processor, Vision prepares itself anew, and reads as well.
            let stopped = error is CancellationError || (error as NSError).domain == VNErrorDomain && (error as NSError).code == VNErrorCode.requestCancelled.rawValue
            guard !stopped, let processor = try request.supportedComputeStageDevices[.main]?.first(where: { if case .cpu = $0 { true } else { false } }) else { throw error }
            request.setComputeDevice(processor, for: .main)
            try run(request, image)
        }
        var lines = parts.map { _ in [Line]() }
        for seen in request.results ?? [] {
            guard let best = seen.topCandidates(1).first else { continue }
            let y = (1 - seen.boundingBox.midY) * top
            guard let i = places.lastIndex(where: { $0 - margin / 2 <= y }) else { continue }
            func place(_ box: CGRect) -> CGRect {
                let scale = scale(parts[i])
                return CGRect(x: (box.minX * width - margin) / scale + parts[i].box.minX, y: ((1 - box.maxY) * top - places[i]) / scale + parts[i].box.minY,
                              width: box.width * width / scale, height: box.height * top / scale)
            }
            let letters = best.string.indices.map { at in
                guard !best.string[at].isWhitespace else { return Letter(text: " ", box: .null) }
                // Where Vision cannot tell the place of a letter, it is somewhere in the line.
                let box = (try? best.boundingBox(for: at..<best.string.index(after: at)))?.boundingBox ?? seen.boundingBox
                // As the search has it (`normalizeSearchText`): there, too, each stroke stands at the same place of the text.
                return Letter(text: String(best.string[at]).precomposedStringWithCompatibilityMapping, box: place(box))
            }
            lines[i].append(Line(letters: letters, box: place(seen.boundingBox)))
        }
        return zip(parts, lines).map { put(together: $1, of: $0) }
    }

    private struct Letter { let text: String; let box: CGRect }
    private struct Line { let letters: [Letter]; let box: CGRect }

    /// The lines of a part as one text, with the letter at which each stroke stands.
    private static func put(together lines: [Line], of part: InkPart) -> ReadInk {
        var rows = [[Line]]()
        for line in lines.sorted(by: { $0.box.midY < $1.box.midY }) {
            if let last = rows.last?.last, line.box.midY < last.box.maxY - last.box.height * 0.3 { rows[rows.count - 1].append(line) } else { rows.append([line]) }
        }
        var text = "", places = [(at: Int, box: CGRect)](), full = false
        for row in rows {
            for line in row.sorted(by: { $0.box.minX < $1.box.minX }) {
                // Without room for more in its line, a word goes on in the next one.
                if !text.isEmpty, !full || !isWide(text.last!) || line.letters.first.map({ !isWide($0.text.first!) }) == true { text += " " }
                full = false
                for (i, letter) in line.letters.enumerated() {
                    // Between letters which stand apart a space is seen where none is meant, as also around the signs of a formula.
                    if letter.box.isNull, i == 0 || i + 1 == line.letters.count || standsAlone(line.letters[i - 1].text.last!) || standsAlone(line.letters[i + 1].text.first!) { continue }
                    if !letter.box.isNull { places.append((text.utf16.count, letter.box)) }
                    text += letter.text
                }
            }
            full = row.contains { $0.box.maxX > part.box.maxX - 1.5 * part.letter }
        }
        return ReadInk(text: text, at: part.paths.map { path in
            let xs = path.map(\.x), ys = path.map(\.y), x = (xs.min()! + xs.max()!) / 2, y = (ys.min()! + ys.max()!) / 2
            func off(_ box: CGRect) -> CGFloat { max(0, abs(box.midX - x) - box.width / 2) + 2 * max(0, abs(box.midY - y) - box.height / 2) + 0.01 * abs(box.midX - x) }
            guard let near = places.min(by: { off($0.box) < off($1.box) }), off(near.box) < part.letter else { return -1 }
            return near.at
        })
    }
    /// Japanese is written without spaces between its words.
    static func isWide(_ letter: Character) -> Bool { letter.unicodeScalars.first.map { $0.value >= 0x2E80 } ?? false }
    private static func standsAlone(_ letter: Character) -> Bool { isWide(letter) || "=+-−*×/÷^<>≦≧≤≥≠±()[]{}|".contains(letter) }
}
