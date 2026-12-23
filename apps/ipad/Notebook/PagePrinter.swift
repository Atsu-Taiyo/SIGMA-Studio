import CryptoKit
import WebKit

/// The pages of a TeX project as PDF, whose letters and lines stay what they are (`tex-output.ts`). The PDF of a note is made of pictures
/// instead (`saveOutput`). The page shows one sheet at a time in its upper left corner, and nothing else.
enum PagePrinter {
    /// One sheet as the page shows it, and how large that is against its paper.
    struct Sheet {
        let pdf: Data
        let scale: Double

        init?(_ input: [String: Any]) {
            guard let pdf = (input["pdf"] as? String).flatMap({ Data(base64Encoded: $0) }),
                  let scale = input["scale"] as? Double, scale > 0 else { return nil }
            self.pdf = pdf
            self.scale = scale
        }
    }

    @MainActor
    static func print(_ web: WKWebView, width: Double, height: Double) async throws -> Data {
        // WebKit never answers for a sheet without a size.
        guard width > 0, height > 0 else { throw CocoaError(.fileWriteUnknown) }
        let configuration = WKPDFConfiguration()
        configuration.rect = CGRect(x: 0, y: 0, width: width.rounded(.up), height: height.rounded(.up))
        return try await web.pdf(configuration: configuration)
    }

    /// One file of all sheets. 96 pixels of a page are 72 points of its paper.
    static func bind(_ sheets: [Sheet], paper: CGSize) throws -> Data {
        let file = NSMutableData()
        var box = CGRect(origin: .zero, size: paper)
        guard let consumer = CGDataConsumer(data: file), let context = CGContext(consumer: consumer, mediaBox: &box, nil)
        else { throw CocoaError(.fileWriteUnknown) }
        for sheet in sheets {
            guard let provider = CGDataProvider(data: sheet.pdf as CFData), let page = CGPDFDocument(provider)?.page(at: 1)
            else { throw CocoaError(.fileReadCorruptFile) }
            let points = 72 / 96 / sheet.scale
            context.beginPDFPage(nil)
            context.translateBy(x: 0, y: paper.height - page.getBoxRect(.mediaBox).height * points)
            context.scaleBy(x: points, y: points)
            context.drawPDFPage(page)
            context.endPDFPage()
        }
        context.closePDF()
        return file as Data
    }

    /// What LuaTeX computes of a file, to see whether it was changed since.
    static func md5(_ text: String) -> String {
        Insecure.MD5.hash(data: Data(text.utf8)).map { String(format: "%02X", $0) }.joined()
    }
}
