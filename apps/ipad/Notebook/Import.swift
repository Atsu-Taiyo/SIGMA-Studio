import WebKit
import PDFKit

// A single conversion runs at a time. Only a selected file can start a batch.
final class ImportBridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var owner: NotebookController?
    private var folder: URL?
    private var first: URL?
    private var renderedPdf: PDFDocument?
    private var renderedKey: String?
    private var saved = 0

    func begin(_ name: String) throws {
        guard let local = owner?.notesFolder else { throw CocoaError(.fileWriteUnknown) }
        let batch = local.appendingPathComponent("読み込み " + String(UUID().uuidString.prefix(8)), isDirectory: true)
        try FileManager.default.createDirectory(at: batch, withIntermediateDirectories: false)
        folder = batch
        first = nil
        saved = 0
    }

    func finish(_ report: String) {
        let url = first
        let complete = saved
        folder = nil
        first = nil
        renderedPdf = nil
        renderedKey = nil
        owner?.web.isUserInteractionEnabled = true
        if let url { owner?.requestOpen(url) }
        owner?.notice("ノートを\(complete)件保存しました",String(report.prefix(4000)))
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        guard let folder, message.frameInfo.isMainFrame, owner?.launch.isEntry(message.frameInfo.request.url) == true,
              let body = message.body as? [String:Any] else { replyHandler(nil,"読み込み中のファイルがありません"); return }
        do {
            if let data = body["rtf"] as? String, let raw = Data(base64Encoded: data) {
                let text = try NSAttributedString(data: raw, options: [.documentType:NSAttributedString.DocumentType.rtf], documentAttributes: nil)
                replyHandler(text.string,nil)
                return
            }
            if let key = body["pdf"] as? String, let index = body["page"] as? Int {
                if renderedKey != key, let bytes = body["bytes"] as? String, let raw = Data(base64Encoded: bytes) {
                    renderedPdf = PDFDocument(data: raw)
                    renderedKey = key
                }
                guard let pdf = renderedPdf, key == renderedKey, index>0,
                      index<=pdf.pageCount, let page = pdf.page(at:index-1) else { throw CocoaError(.fileReadCorruptFile) }
                let bounds = page.bounds(for: .cropBox)
                var size = bounds.size
                if page.rotation % 180 != 0 { size = CGSize(width: size.height, height: size.width) }
                guard size.width > 0, size.height > 0, size.width.isFinite, size.height.isFinite else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                let scale = 1100/max(size.width,size.height)
                let image = page.thumbnail(of: CGSize(width:size.width*scale,height:size.height*scale),for:.cropBox)
                guard let data = image.pngData() else { throw CocoaError(.fileReadCorruptFile) }
                replyHandler(["src":"data:image/png;base64,"+data.base64EncodedString(),
                              "width":size.width,"height":size.height,"count":pdf.pageCount],nil)
                return
            }
            guard let path = body["path"] as? [String], !path.isEmpty, path.count <= 48,
                  path.allSatisfy({ !$0.contains("/") && !$0.contains(":") && !$0.isEmpty && $0 != "." && $0 != ".." }),
                  let json = body["json"] as? String, let file = path.last else { throw CocoaError(.fileWriteInvalidFileName) }
            let directory = path.dropLast().reduce(folder) { $0.appendingPathComponent($1,isDirectory:true) }
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let base = (file as NSString).deletingPathExtension
            var url = directory.appendingPathComponent(base+".sigma")
            var suffix = 1
            while FileManager.default.fileExists(atPath: url.path) {
                suffix += 1
                url = directory.appendingPathComponent("\(base) \(suffix).sigma")
            }
            try Data(json.utf8).write(to:url,options:.withoutOverwriting)
            if first == nil { first = url }
            saved += 1
            replyHandler(true,nil)
        } catch { replyHandler(nil,error.localizedDescription) }
    }
}
