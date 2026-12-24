import AppKit
import PDFKit
import WebKit

// Sheets of a small page go into the PDFs of a project, and its ZIP opens with what every Mac has. Run on macOS.
@main
struct TexProjectTest {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        Task { @MainActor in
            do { try await check() } catch { fatalError("\(error)") }
            exit(0)
        }
        app.run()
    }

    @MainActor
    static func check() async throws {
        let files = FileManager.default, home = files.temporaryDirectory.appendingPathComponent("tex-project-" + UUID().uuidString)
        let fonts = home.appendingPathComponent("tex-fonts"), zip = home.appendingPathComponent("二次関数.zip"), out = home.appendingPathComponent("out")
        try files.createDirectory(at: fonts, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: home) }
        let font = Data((0..<200_000).map { UInt8($0 % 251) })
        try font.write(to: fonts.appendingPathComponent("some-400.ttf"))
        try Data("{}".utf8).write(to: fonts.appendingPathComponent("characters.json"))

        // A paper of 400 × 600 pixels, shown at half its size.
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 320)), scale = 0.5, paper = CGSize(width: 300, height: 450)
        web.loadHTMLString("<body style='margin:0;background:white'><p style='position:absolute;margin:0;left:50px;top:100px;font:20px/20px Helvetica'></p>", baseURL: nil)
        while web.isLoading { try await Task.sleep(for: .milliseconds(20)) }
        let project = try TexProject(paper: paper)
        func print(_ word: String, to sheets: TexProject.Sheets) async throws {
            _ = try await web.callAsyncJavaScript("document.querySelector('p').textContent = word", arguments: ["word": word], in: nil, contentWorld: .page)
            try await project.print(web, to: sheets, size: CGSize(width: 200, height: 300), scale: scale)
        }
        try await print("First", to: .reference)
        try await print("", to: .artwork)
        try await print("Second", to: .reference)
        try await print("", to: .artwork)
        do {
            try await project.print(web, to: .artwork, size: .zero, scale: scale)
            fatalError("A sheet without a size was printed")
        } catch is CocoaError {}
        let sources = ["main.tex": String(repeating: "\\input{pages/page-001.tex}\n", count: 400), "pages/page-001.tex": "二次関数", "README.txt": ""]
        try await project.pack(sources, fonts: fonts, to: zip)
        project.remove()

        // Everything is in it once, at the top as in the ZIP of the desktop app, and names are told to be UTF-8.
        func run(_ tool: String, _ arguments: [String]) throws -> String {
            let process = Process(), pipe = Pipe()
            process.executableURL = URL(fileURLWithPath: tool)
            process.arguments = arguments
            process.standardOutput = pipe
            try process.run()
            let said = pipe.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            precondition(process.terminationStatus == 0, tool)
            return String(decoding: said, as: UTF8.self)
        }
        _ = try run("/usr/bin/unzip", ["-tqq", zip.path])
        let names = try run("/usr/bin/unzip", ["-Z1", zip.path]).split(separator: "\n").map(String.init)
        precondition(names.sorted() == ["README.txt", "artwork.pdf", "fonts/some-400.ttf", "main.tex", "pages/page-001.tex", "reference.pdf"], "\(names)")
        let packed = try Data(contentsOf: zip)
        precondition(packed[6..<8] == Data([0, 8]) && packed.count < 200_000)
        _ = try run("/usr/bin/ditto", ["-xk", zip.path, out.path])
        for (name, text) in sources {
            let unpacked = try String(contentsOf: out.appendingPathComponent(name), encoding: .utf8)
            precondition(unpacked == text, name)
        }
        let unpacked = try Data(contentsOf: out.appendingPathComponent("fonts/some-400.ttf"))
        precondition(unpacked == font)

        // The sheets are pages of the paper. Letters stay letters, where they were.
        let whole = PDFDocument(url: out.appendingPathComponent("reference.pdf"))!, figures = PDFDocument(url: out.appendingPathComponent("artwork.pdf"))!
        precondition(whole.pageCount == 2 && figures.pageCount == 2)
        for (i, word) in ["First", "Second"].enumerated() {
            let page = whole.page(at: i)!, box = page.bounds(for: .mediaBox), at = page.characterBounds(at: 0)
            precondition(box == CGRect(origin: .zero, size: paper), "\(box)")
            precondition(page.string == word, page.string ?? "")
            // 50 of the page's pixels from the left are 100 of the paper's, which are 75 points. The line is 30 points high, from 150 below the top.
            precondition(abs(at.minX - 75) < 4 && at.minY > 450 - 180 && at.maxY < 450 - 150, "\(at)")
        }
        precondition(figures.string?.trimmingCharacters(in: .whitespacesAndNewlines) == "")
        precondition(TexProject.md5("") == "D41D8CD98F00B204E9800998ECF8427E" && TexProject.md5("数式") == "4583B0C6B35CDCD49D780FF6D3F7D380")
        Swift.print("The ZIP of a TeX project has its sheets, sources and fonts")
    }
}
