import SwiftUI
import WebKit
import PencilKit
import FoundationModels

@main
struct SigmaStudio: App {
    @State private var requested: URL?
    var body: some Scene {
        WindowGroup {
            NotebookView(requested: $requested)
                .onOpenURL { requested = $0 }
        }
    }
}

struct NotebookView: UIViewControllerRepresentable {
    @Binding var requested: URL?
    func makeUIViewController(context: Context) -> NotebookController { NotebookController() }
    func updateUIViewController(_ controller: NotebookController, context: Context) {
        guard let url = requested else { return }
        DispatchQueue.main.async {
            requested = nil
            controller.requestOpen(url)
        }
    }
}

// Only bundled resources are reachable. Imported files are data, never navigations.
final class NotebookAssets: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url, let asset = WebResources.bundled.file(for: url)
        else { task.didFailWithError(URLError(.badURL)); return }
        guard let data = try? Data(contentsOf: asset, options: .mappedIfSafe)
        else { task.didFailWithError(URLError(.fileDoesNotExist)); return }
        let mime = ["html":"text/html", "js":"text/javascript", "css":"text/css", "woff":"font/woff",
                    "woff2":"font/woff2", "ttf":"font/ttf", "wasm":"application/wasm", "svg":"image/svg+xml",
                    "png":"image/png", "json":"application/json"][asset.pathExtension] ?? "application/octet-stream"
        task.didReceive(URLResponse(url: url, mimeType: mime, expectedContentLength: data.count,
                                    textEncodingName: mime.hasPrefix("text") ? "utf-8" : nil))
        task.didReceive(data)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}

final class PencilLayer: PKCanvasView {
    var controls = [CGRect]()
    // PencilKit previews the active stroke. Fingers keep scrolling the editor.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard event?.allTouches?.contains(where: { $0.type == .pencil }) == true else { return nil }
        let local = convert(point, to:superview)
        if controls.contains(where: { $0.contains(local) }) { return nil }
        return super.hitTest(point, with: event)
    }
}

final class NotebookController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, PKCanvasViewDelegate {
    let web = WKWebView(frame: .zero, configuration: {
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(NotebookAssets(), forURLScheme: "sigma-app")
        return configuration
    }())
    let library = NotebookLibrary()
    let importer = ImportBridge()
    var selectionImage: UIImage?
    var selectionID: String?
    var answerTask: Task<Void,Never>?
    let pencil = PencilLayer()
    var document: NotebookDocument?
    var requestedURL: URL?
    var ready = false
    let launch = NotebookLaunch()
    var choosingDirectory = false
    var notebookDirectory: URL?
    #if DEBUG && targetEnvironment(simulator)
    private var injectedStroke = false
    #endif
    private var zoomStart: CGFloat = 1
    var switching = false
    var scoped: URL?
    var session = UUID().uuidString

    override func viewDidLoad() {
        super.viewDidLoad()
        web.configuration.userContentController.add(self, name: "notebook")
        importer.owner = self
        web.configuration.userContentController.addScriptMessageHandler(importer, contentWorld: .page, name: "convert")
        web.navigationDelegate = self
        web.scrollView.bounces = false
        web.scrollView.isScrollEnabled = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.allowsLinkPreview = false
        web.addGestureRecognizer(UIPinchGestureRecognizer(target:self,action:#selector(pinch(_:))))
        view.addInteraction(UIPencilInteraction(delegate:self))
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.topAnchor),
            web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor)
        ])
        pencil.isOpaque = false
        pencil.backgroundColor = .clear
        pencil.drawingPolicy = .pencilOnly
        pencil.isScrollEnabled = false
        pencil.isHidden = true
        pencil.delegate = self
        view.addSubview(pencil)
        launch.start(in: self)
        NotificationCenter.default.addObserver(self, selector: #selector(flush),
              name: UIApplication.willResignActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(documentStateChanged(_:)),
              name: UIDocument.stateChangedNotification, object: nil)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(launch.isEntry(action.request.url) ? .allow : .cancel)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        launch.terminated(in: self)
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        launch.failed(navigation, in: self)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        launch.failed(navigation, in: self)
    }
    func dispatch(_ name: String, _ detail: Any, completion: (() -> Void)? = nil) {
        web.callAsyncJavaScript("window.dispatchEvent(new CustomEvent(name, { detail }))",
            arguments: ["name":name,"detail":detail], in: nil, in: .page) { _ in completion?() }
    }
    func status(_ message: String) { dispatch("sigma-status", message) }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, launch.isEntry(message.frameInfo.request.url),
              let body = message.body as? [String:Any], let action = body["action"] as? String else { return }
        let rect = (body["rect"] as? [String:CGFloat]).map {
            CGRect(x: $0["x"] ?? 0, y: $0["y"] ?? 0, width: $0["width"] ?? 0, height: $0["height"] ?? 0)
        }
        switch action {
        case "visible":
            launch.finish()
        case "ready":
            guard !ready else { return }
            ready = true
            if let url = requestedURL { requestOpen(url) }
            else if let document { display(document) }
            else { resume() }
        case "imported":
            importer.finish(body["report"] as? String ?? "")
        case "save":
            if body["session"] as? String == session, let json = body["json"] as? String { save(json) }
        case "workspace": library.handle(body, in:self)
        case "folder": chooseDirectory()
        case "open": pick()
        case "new": startNew()
        case "export","share":
            if let json = body["json"] as? String { export(json, share:action == "share") }
        case "tool":
            guard let brush = body["brush"] as? String, brush != "off", let rect,
                  let hex = body["color"] as? String, let rgb = UInt32(hex.dropFirst(), radix: 16),
                  let width = body["width"] as? CGFloat else { pencil.isHidden = true; return }
            pencil.frame = rect.intersection(view.bounds)
            pencil.controls = (body["controls"] as? [[String:CGFloat]] ?? []).map {
                CGRect(x:$0["x"] ?? 0, y:$0["y"] ?? 0, width:$0["width"] ?? 0, height:$0["height"] ?? 0)
            }
            let color = UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                                blue: CGFloat(rgb & 255) / 255, alpha: 1)
            let type: PKInkingTool.InkType = switch brush {
            case "pencil": .pencil
            case "fountain": .fountainPen
            case "highlighter", "tape": .marker
            default: .pen
            }
            if let previous = pencil.tool as? PKInkingTool,
               previous.inkType == type, previous.color == color, previous.width == width {
                // Moving the palette only changes hit testing.
            } else {
                pencil.tool = PKInkingTool(type, color: color, width: width)
            }
            pencil.isHidden = false
            #if DEBUG && targetEnvironment(simulator)
            if ProcessInfo.processInfo.environment["SIGMA_UI_PENCIL"] == "yes" && !injectedStroke {
                injectedStroke = true
                DispatchQueue.main.asyncAfter(deadline:.now()+1) { self.replayTestStroke() }
            }
            #endif
        case "pdf": Task { await savePDF() }
        case "questionAction":
            guard let id = body["id"] as? String, id == selectionID, let image = selectionImage else { return }
            let question = body["question"] as? String ?? ""
            switch body["operation"] as? String {
            case "close": clearQuestion()
            case "share":
                let sheet = UIActivityViewController(activityItems:[question,image],applicationActivities:nil)
                sheet.popoverPresentationController?.sourceView = web
                sheet.popoverPresentationController?.sourceRect = CGRect(x:web.bounds.midX, y:web.bounds.midY, width:1,height:1)
                present(sheet, animated:true)
            case "copy": UIPasteboard.general.string = question
            case "answer":
                guard answerTask == nil else { return }
                if #available(iOS 26.0, *), SystemLanguageModel.default.isAvailable {
                    answerTask = Task { [weak self] in
                        guard let self else { return }
                        let answer = await self.answer(image,question:question)
                        guard !Task.isCancelled, self.selectionID == id else { return }
                        self.answerTask = nil
                        self.dispatch("sigma-answer", ["id":id,"answer":answer])
                    }
                } else { dispatch("sigma-answer", ["id":id,"answer":"この端末ではAIが利用できません。"]) }
            default: break
            }
        case "question":
            if let rect { ask(rect, polygon: body["polygon"] as? [[String: CGFloat]]) }
        default: break
        }
    }

    @objc func pinch(_ recognizer: UIPinchGestureRecognizer) {
        if recognizer.state == .began { zoomStart = 1 }
        if recognizer.state == .changed || recognizer.state == .ended {
            if abs(recognizer.scale-zoomStart) > 0.025 {
                dispatch("sigma-zoom",recognizer.scale/zoomStart)
                zoomStart=recognizer.scale
            }
        }
    }

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        let strokes = canvasView.drawing.strokes
        guard !strokes.isEmpty else { return }
        canvasView.drawing = PKDrawing()
        for stroke in strokes {
            let points: [[String:CGFloat]] = stroke.path.map { sample in
                let p = sample.location.applying(stroke.transform)
                return ["x": p.x + canvasView.frame.minX, "y": p.y + canvasView.frame.minY,
                        "pressure": min(1, max(0, sample.force)), "altitude": sample.altitude,
                        "azimuth": sample.azimuth, "time": sample.timeOffset * 1000]
            }
            dispatch("sigma-pencil", points)
        }
    }

    func notice(_ title:String, _ message:String) {
        dispatch("sigma-notice", ["title":title,"message":message])
    }

    func clearQuestion() {
        answerTask?.cancel()
        answerTask = nil
        selectionID = nil
        selectionImage = nil
    }

    func ask(_ rect: CGRect, polygon: [[String: CGFloat]]?) {
        clearQuestion()
        let id = UUID().uuidString
        selectionID = id
        let region = rect.intersection(web.bounds)
        guard !region.isNull, !region.isEmpty else { return }
        let config = WKSnapshotConfiguration()
        config.rect = region
        web.takeSnapshot(with: config) { [weak self] image, _ in
            guard let self, self.selectionID == id else { return }
            guard let snapshot = image else { self.status("選択部分の画像を取得できません"); return }
            let image: UIImage
            if let polygon {
                guard polygon.count >= 3 else { return }
                let path = UIBezierPath()
                path.usesEvenOddFillRule = true
                for (index, point) in polygon.enumerated() {
                    guard let x = point["x"], let y = point["y"] else { return }
                    let local = CGPoint(x: (x - region.minX) * snapshot.size.width / region.width,
                                        y: (y - region.minY) * snapshot.size.height / region.height)
                    if index == 0 { path.move(to: local) } else { path.addLine(to: local) }
                }
                path.close()
                let bounds = CGRect(origin: .zero, size: snapshot.size)
                image = UIGraphicsImageRenderer(size: snapshot.size).image { context in
                    UIColor.white.setFill()
                    context.fill(bounds)
                    path.addClip()
                    snapshot.draw(in: bounds)
                }
            } else { image = snapshot }
            guard let data = image.pngData() else { self.status("選択部分を読み込めません"); return }
            self.selectionImage = image
            var available = false
            if #available(iOS 26.0, *) { available = SystemLanguageModel.default.isAvailable }
            self.dispatch("sigma-question", ["id":id, "image":"data:image/png;base64," + data.base64EncodedString(),
                                             "available":available] as [String:Any])
        }
    }
}

extension NotebookController: UIPencilInteractionDelegate {
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap) {
        switch UIPencilInteraction.preferredTapAction {
        case .switchEraser: dispatch("sigma-pencil-toggle","eraser")
        case .switchPrevious: dispatch("sigma-pencil-toggle","previous")
        case .showColorPalette: dispatch("sigma-pencil-toggle","palette")
        default: break
        }
    }
}
