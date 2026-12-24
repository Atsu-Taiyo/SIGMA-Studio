import CryptoKit
import WebKit

/// The files of a TeX project in the making (`tex-output.ts`). The page shows one sheet at a time in its upper left corner and nothing
/// else, and each goes from there straight into its file: the page has no room to keep those of a long note with photos. Letters and
/// lines stay what they are. The PDF of a note is made of pictures instead (`saveOutput`).
@MainActor
final class TexProject {
    /// The pages as they are, and without what TeX sets.
    enum Sheets: String { case reference, artwork }

    private let paper: CGSize
    private let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    private var open = [Sheets: CGContext]()

    init(paper: CGSize) throws {
        self.paper = paper
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    private func file(_ sheets: Sheets) -> URL { folder.appendingPathComponent(sheets.rawValue + ".pdf") }

    /// Adds what the page shows. `scale` is how large that is against its paper, 96 pixels of which are 72 points.
    func print(_ web: WKWebView, to sheets: Sheets, size: CGSize, scale: Double) async throws {
        let configuration = WKPDFConfiguration()
        configuration.rect = CGRect(x: 0, y: 0, width: size.width.rounded(.up), height: size.height.rounded(.up))
        // WebKit never answers for a sheet without a size.
        guard !configuration.rect!.isEmpty, scale > 0 else { throw CocoaError(.fileWriteUnknown) }
        let shown = try await web.pdf(configuration: configuration)
        var box = CGRect(origin: .zero, size: paper)
        guard let sheet = CGDataProvider(data: shown as CFData).flatMap({ CGPDFDocument($0) })?.page(at: 1),
              let pdf = open[sheets] ?? CGContext(file(sheets) as CFURL, mediaBox: &box, nil) else { throw CocoaError(.fileWriteUnknown) }
        open[sheets] = pdf
        let points = 72 / 96 / scale
        pdf.beginPDFPage(nil)
        pdf.translateBy(x: 0, y: paper.height - sheet.getBoxRect(.mediaBox).height * points)
        pdf.scaleBy(x: points, y: points)
        pdf.drawPDFPage(sheet)
        pdf.endPDFPage()
    }

    /// Writes the ZIP: the sheets, the sources by their names, and the fonts of a folder.
    func pack(_ sources: [String: String], fonts: URL, to url: URL) async throws {
        open.values.forEach { $0.closePDF() }
        let sheets = open.keys.map(file)
        open = [:]
        try await Task.detached(priority: .userInitiated) {
            var zip = try ZipFile(url)
            for (name, text) in sources.sorted(by: { $0.key < $1.key }) { try zip.add(name, Data(text.utf8)) }
            for font in try FileManager.default.contentsOfDirectory(at: fonts, includingPropertiesForKeys: nil) where font.pathExtension != "json" {
                try zip.add("fonts/" + font.lastPathComponent, Data(contentsOf: font))
            }
            // What is in a PDF is packed already.
            for sheet in sheets { try zip.add(sheet.lastPathComponent, Data(contentsOf: sheet, options: .mappedIfSafe), stored: true) }
            try zip.close()
        }.value
    }

    /// What is left of it here goes away. The ZIP lies elsewhere.
    func remove() {
        open = [:]
        try? FileManager.default.removeItem(at: folder)
    }

    /// What LuaTeX computes of a file, to see whether it was changed since.
    static func md5(_ text: String) -> String {
        Insecure.MD5.hash(data: Data(text.utf8)).map { String(format: "%02X", $0) }.joined()
    }
}
