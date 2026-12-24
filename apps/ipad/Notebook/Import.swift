import ImageIO
import PDFKit
import UniformTypeIdentifiers
import WebKit

/// One page of a PDF as a picture. Most pages are black on white: sixteen greys keep the letters smooth
/// at the resolution of the screen, and take no more room than a small color picture did.
enum PDFPicture {
    struct Source: @unchecked Sendable { let page: PDFPage }

    static func size(_ page: PDFPage) -> CGSize? {
        let box = page.bounds(for: .cropBox).size
        guard box.width > 0, box.height > 0, box.width.isFinite, box.height.isFinite else { return nil }
        return page.rotation % 180 == 0 ? box : CGSize(width: box.height, height: box.width)
    }

    static func draw(_ source: Source, longSide: CGFloat) -> (data: Data, type: String)? {
        guard let size = size(source.page) else { return nil }
        let scale = longSide/max(size.width, size.height)
        let width = max(1, Int(size.width*scale)), height = max(1, Int(size.height*scale))
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width*4,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        context.setFillColor(UIColor.white.cgColor)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.scaleBy(x: scale, y: scale)
        context.interpolationQuality = .high
        source.page.draw(with: .cropBox, to: context)
        guard let pixels = context.data?.assumingMemoryBound(to: UInt8.self) else { return nil }
        let row = (width+1)/2
        var grey = Data(count: row*height)
        let plain = grey.withUnsafeMutableBytes { (out: UnsafeMutableRawBufferPointer) -> Bool in
            let out = out.bindMemory(to: UInt8.self)
            for y in 0..<height {
                for x in 0..<width {
                    let i = (y*width+x)*4
                    let r = Int(pixels[i]), g = Int(pixels[i+1]), b = Int(pixels[i+2])
                    if max(r, g, b)-min(r, g, b) > 24 { return false }
                    let value = UInt8((g*15+127)/255)
                    out[y*row+x/2] |= x % 2 == 0 ? value << 4 : value
                }
            }
            return true
        }
        if plain, let provider = CGDataProvider(data: grey as CFData),
           let image = CGImage(width: width, height: height, bitsPerComponent: 4, bitsPerPixel: 4, bytesPerRow: row, space: CGColorSpaceCreateDeviceGray(),
                               bitmapInfo: [], provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent),
           let data = encode(image, .png) { return (data, "image/png") }
        // Figures in a few flat colors stay sharp as PNG. Photographs are smaller as JPEG.
        guard let image = context.makeImage(), let jpeg = encode(image, .jpeg) else { return nil }
        for i in 0..<width*height*4 where i % 4 != 3 { pixels[i] = pixels[i] & 0xF8 | pixels[i] >> 5 }
        if let flat = context.makeImage(), let png = encode(flat, .png), png.count < jpeg.count { return (png, "image/png") }
        return (jpeg, "image/jpeg")
    }
    private static func encode(_ image: CGImage, _ type: UTType) -> Data? {
        let data = NSMutableData()
        guard let target = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(target, image, type == .jpeg ? [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary : nil)
        return CGImageDestinationFinalize(target) ? data as Data : nil
    }
}

/// A photo or a scan becomes a PDF of one page, and goes the same way as any other PDF. Its short side is that of A4.
enum PhotoPage {
    static func pdf(_ photo: Data) throws -> Data {
        // Turned upright, and no larger than the pages are drawn in the end.
        guard let source = CGImageSourceCreateWithData(photo as CFData, nil),
              let picture = CGImageSourceCreateThumbnailAtIndex(source, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 2400] as CFDictionary),
              let jpeg = UIImage(cgImage: picture).jpegData(compressionQuality: 0.9), let image = UIImage(data: jpeg) else { throw CocoaError(.fileReadCorruptFile) }
        let scale = 595.28/min(image.size.width, image.size.height)
        let page = CGRect(x: 0, y: 0, width: image.size.width*scale, height: image.size.height*scale)
        return UIGraphicsPDFRenderer(bounds: page).pdfData { context in
            context.beginPage()
            image.draw(in: page)
        }
    }
}

/// A single conversion runs at a time. The page begins one for what was chosen in 「取り込む」 (`imports.ts`), the app for a file from elsewhere.
final class ImportBridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var owner: NotebookController?
    private var folder: URL?
    private var batch = false
    private var first: URL?
    private var pdf: PDFDocument?
    private var pdfKey: String?
    private var drawn = 0
    private var saved = 0
    /// What came in stays in the library instead of being opened. It is told what was made.
    private var landed: (([URL]) -> Void)?
    private var made: [URL] = []
    var isRunning: Bool { folder != nil }

    /// A PDF or a notebook becomes one note in the open folder, or in the one it was dropped on. An archive brings its own folders.
    func begin(_ name: String, into place: URL? = nil, landed: (([URL]) -> Void)? = nil) throws {
        guard let owner else { throw CocoaError(.fileWriteUnknown) }
        let place = place ?? owner.library.destination(in: owner)
        batch = name.lowercased().hasSuffix(".zip")
        made = []
        if batch {
            let own = owner.library.free((name as NSString).deletingPathExtension, folder: true, in: place)
            try FileManager.default.createDirectory(at: own, withIntermediateDirectories: false)
            made = [own]
        }
        folder = made.first ?? place
        self.landed = landed
        first = nil
        drawn = 0
        saved = 0
    }

    /// A page which starts again knows nothing of the import that went on. What it had made stays.
    func reset() {
        guard let folder else { return }
        // Nothing came out of the archive, so its folder is still empty.
        if batch, saved == 0 { try? FileManager.default.removeItem(at: folder); made = [] }
        self.folder = nil
        pdf = nil
        pdfKey = nil
        let landed = landed
        self.landed = nil
        landed?(saved == 0 ? [] : made)
    }

    func finish(_ report: String, cancelled: Bool) {
        guard let owner, let folder else { return }
        let opens = cancelled && batch || landed != nil ? nil : first
        if landed == nil, opens == nil { owner.dispatch("sigma-loading", false) }
        reset()
        if let opens { owner.requestOpen(opens) }
        else if owner.document == nil || saved > 0 { owner.library.handle([:], in: owner) }
        if cancelled { return }
        if saved == 0 { owner.notice("取り込めませんでした", report.isEmpty ? "ファイルを確かめて、もう一度お試しください。" : String(report.prefix(4000))) }
        else if batch || !report.isEmpty {
            owner.notice(batch ? "ノートを\(saved)件取り込みました" : "取り込みました",
                         ([batch ? "「\(folder.lastPathComponent)」フォルダに保存しました。" : ""]+[String(report.prefix(4000))]).filter { !$0.isEmpty }.joined(separator: "\n"))
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        guard let owner, message.frameInfo.isMainFrame, owner.launch.isEntry(message.frameInfo.request.url),
              let body = message.body as? [String:Any] else { replyHandler(nil,"このファイルは取り込めません"); return }
        if let extensions = body["pick"] as? [String] {
            Task {
                do {
                    guard let (name, data) = try await owner.chooseFile(extensions) else { replyHandler(NSNull(), nil); return }
                    replyHandler(["name":name, "base64":data.base64EncodedString()], nil)
                } catch { replyHandler(nil, NotebookController.refusal(error)) }
            }
            return
        }
        if let name = body["begin"] as? String {
            guard !isRunning else { replyHandler(nil,"前の取り込みが終わるのを待って、もう一度お試しください。"); return }
            do { try begin(name); replyHandler(true,nil) } catch { replyHandler(nil,error.localizedDescription) }
            return
        }
        guard let folder else { replyHandler(nil,"取り込み中のファイルがありません"); return }
        do {
            if let data = body["rtf"] as? String, let raw = Data(base64Encoded: data) {
                let text = try NSAttributedString(data: raw, options: [.documentType:NSAttributedString.DocumentType.rtf], documentAttributes: nil)
                replyHandler(text.string,nil)
                return
            }
            if let key = body["pdf"] as? String, let index = body["page"] as? Int {
                if pdfKey != key, let bytes = body["bytes"] as? String, let raw = Data(base64Encoded: bytes) {
                    pdf = PDFDocument(data: raw)
                    pdfKey = key
                }
                guard let pdf, key == pdfKey, index>0, index<=pdf.pageCount, let page = pdf.page(at:index-1),
                      let size = PDFPicture.size(page) else { throw CocoaError(.fileReadCorruptFile) }
                let count = pdf.pageCount
                // The note is written as a whole, so a thick book gets smaller pictures.
                let side: CGFloat = drawn > 40_000_000 || count > 250 ? 1300 : drawn > 20_000_000 || count > 90 ? 1800 : 2400
                let source = PDFPicture.Source(page: page)
                Task {
                    let picture = await Task.detached(priority: .userInitiated) { PDFPicture.draw(source, longSide: side) }.value
                    guard let picture else { replyHandler(nil, CocoaError(.fileReadCorruptFile).localizedDescription); return }
                    self.drawn += picture.data.count
                    replyHandler(["src":"data:\(picture.type);base64,"+picture.data.base64EncodedString(),
                                  "width":size.width,"height":size.height,"count":count],nil)
                }
                return
            }
            guard let path = body["path"] as? [String], !path.isEmpty, path.count <= 48,
                  path.allSatisfy({ !$0.contains("/") && !$0.contains(":") && !$0.isEmpty && $0 != "." && $0 != ".." }),
                  let json = body["json"] as? String, let file = path.last else { throw CocoaError(.fileWriteInvalidFileName) }
            let directory = path.dropLast().reduce(folder) { $0.appendingPathComponent($1,isDirectory:true) }
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let url = owner.library.free((file as NSString).deletingPathExtension, folder: false, in: directory)
            try Data(json.utf8).write(to:url,options:.withoutOverwriting)
            if !batch { made.append(url) }
            if first == nil { first = url }
            saved += 1
            replyHandler(true,nil)
        } catch { replyHandler(nil,error.localizedDescription) }
    }
}
