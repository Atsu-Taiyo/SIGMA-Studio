import SwiftUI
import WebKit
import FoundationModels

@main
struct SigmaStudio: App {
    @State private var requested: URL?
    init() { _ = AccountStore.ownsSignIn }
    var body: some Scene {
        WindowGroup {
            NotebookView(requested: $requested)
                .onOpenURL { requested = $0 }
                // The paper reaches the lower edge. The keyboard still makes room for itself.
                .ignoresSafeArea(.container)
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
        guard let url = task.request.url, let asset = CoverCache.device.file(at: url) ?? WebResources.bundled.file(for: url)
        else { task.didFailWithError(URLError(.badURL)); return }
        guard let data = try? Data(contentsOf: asset, options: .mappedIfSafe)
        else { task.didFailWithError(URLError(.fileDoesNotExist)); return }
        let mime = ["html":"text/html", "js":"text/javascript", "css":"text/css", "woff":"font/woff",
                    "woff2":"font/woff2", "ttf":"font/ttf", "wasm":"application/wasm", "svg":"image/svg+xml",
                    "png":"image/png", "jpg":"image/jpeg", "json":"application/json"][asset.pathExtension] ?? "application/octet-stream"
        task.didReceive(URLResponse(url: url, mimeType: mime, expectedContentLength: data.count,
                                    textEncodingName: mime.hasPrefix("text") ? "utf-8" : nil))
        task.didReceive(data)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}

final class NotebookController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate {
    let web = WKWebView(frame: .zero, configuration: {
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(NotebookAssets(), forURLScheme: "sigma-app")
        configuration.setURLSchemeHandler(FontBridge.shared, forURLScheme: "sigma-app-font")
        configuration.setURLSchemeHandler(PeopleBridge(), forURLScheme: PeopleBridge.scheme)
        return configuration
    }())
    /// The page and the pencil share these coordinates. The paper reaches the lower edge of the screen.
    let stage = UIView()
    let library = NotebookLibrary()
    let importer = ImportBridge()
    let picker = FilePicker()
    let photos = PhotoTaker()
    let shared = SharedBridge()
    var selectionImage: UIImage?
    var selectionID: String?
    var answerTask: Task<Void,Never>?
    let input = PencilInput()
    let drag = LibraryDrag()
    let video = VideoPlayer()
    let keyboard = FieldKeyboard()
    /// The page as a whole never moves in its view. Only what is in it scrolls.
    private var rest: NSKeyValueObservation?
    var document: NotebookDocument?
    /// The notes open in tabs, and the one shown before the one in front, which keeps its file and its screen open
    /// so that going back to it is immediate. Every other tab has neither until it comes to the front again.
    var tabs = NoteTabList()
    var parked: Parked?
    /// The tab of the shared material in front, while one is; and of the one behind, while that is a shared material.
    var sharedFront: String?
    var sharedBehind: String?
    /// The note in front closes once the next tab is open, instead of staying behind it.
    var closing: NotebookDocument?
    /// The note which is being made for writing the open material cannot hold.
    var separating: NotebookDocument?
    var requestedURL: URL?
    var ready = false
    let launch = NotebookLaunch()
    var notebookDirectory: URL?
    var switching = false
    /// The note whose file is being read, to come to the front; and the file which is on its way to the page to be imported.
    var opening: NotebookDocument?
    var arriving: UUID?
    var scoped: URL?
    var session = UUID().uuidString
    /// The note each recent session of the page was opened with. A screen read again may still send a stroke.
    var inkSessions: [(session: String, key: String)] = []
    /// The file changed while the pencil was writing. It is read again once the stroke is with the app.
    var reloadWaiting: NotebookDocument?
    /// The TeX project which the page writes, and a picture of the page over the page while that shows its sheets (`holdScreen`).
    var texProject: TexProject?
    var heldScreen: UIView?
    let coverRenderer = LibraryCoverRenderer()

    override func viewDidLoad() {
        super.viewDidLoad()
        web.configuration.userContentController.add(self, name: "notebook")
        importer.owner = self
        photos.owner = self
        web.configuration.userContentController.addScriptMessageHandler(importer, contentWorld: .page, name: "convert")
        shared.owner = self
        web.configuration.userContentController.addScriptMessageHandler(shared, contentWorld: .page, name: "sigmaShared")
        #if DEBUG && targetEnvironment(simulator)
        if let path = ProcessInfo.processInfo.environment["SIGMA_UI_SESSION"] {
            Task { await AccountStore.shared.adoptTestSession(path); shared.announce() }
        }
        #endif
        web.navigationDelegate = self
        web.scrollView.bounces = false
        web.scrollView.isScrollEnabled = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        // The keyboard makes the view lower, and the page with it. WebKit would also push the page up by the height of the
        // keyboard, to show a field which was low on it: the head of a dialog goes off the screen, and an empty band is left below.
        rest = web.scrollView.observe(\.contentOffset) { scroller, _ in
            if scroller.contentOffset != .zero { scroller.contentOffset = .zero }
        }
        web.allowsLinkPreview = false
        web.translatesAutoresizingMaskIntoConstraints = false
        stage.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stage)
        stage.addSubview(web)
        NSLayoutConstraint.activate([
            stage.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            stage.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            stage.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            stage.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            web.topAnchor.constraint(equalTo: stage.topAnchor),
            web.bottomAnchor.constraint(equalTo: stage.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: stage.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: stage.trailingAnchor)
        ])
        input.attach(to: self)
        drag.attach(to: self)
        video.attach(to: self)
        keyboard.attach(to: web)
        #if DEBUG && targetEnvironment(simulator)
        SimulatorStylus.shared.listen(to: web, file: { [weak self] in self?.document?.fileURL })
        SimulatorStylus.shared.side = { [weak self] in self?.input.side($0, system: $1, phase: $2, pose: $3) }
        #endif
        launch.start(in: self)
        Task { [weak self] in
            await NoteInk.device.follow { names, left in
                Task { @MainActor in self?.dispatch("sigma-handwriting", ["bodies": names, "left": left] as [String: Any]) }
            }
        }
        NotificationCenter.default.addObserver(self, selector: #selector(accountChanged), name: AccountStore.changed, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(comeBack), name: UIApplication.willEnterForegroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(resign),
              name: UIApplication.willResignActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(finishInBackground),
              name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(documentStateChanged(_:)),
              name: UIDocument.stateChangedNotification, object: nil)
        // Beside or under the window of another app the page is seen all along, and the app may stay active as well. That it
        // is in front again shows only in how its window looks.
        registerForTraitChanges([UITraitActiveAppearance.self]) { (controller: NotebookController, _) in
            if controller.traitCollection.activeAppearance == .active { controller.dispatch("sigma-front", true) }
        }
    }

    // All windows lose the previous account immediately, even while the logout request is still pending.
    @objc private func accountChanged() { shared.announce() }
    // The name and the picture may have changed on another device.
    @objc private func comeBack() {
        InkRest.device.away(false)
        People.shared.refresh()
        // Pair the disconnection in finishInBackground even if the window's appearance stayed active.
        dispatch("sigma-front", true)
    }

    // Three fingers redo here. The text editing gestures of the system would open their own bar.
    override var editingInteractionConfiguration: UIEditingInteractionConfiguration { .none }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(launch.isEntry(action.request.url) ? .allow : .cancel)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        shared.reset()
        drag.update([:])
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
        #if DEBUG && targetEnvironment(simulator)
        let began = CACurrentMediaTime()
        defer {
            let took = CACurrentMediaTime() - began
            if (message.body as? [String:Any])?["action"] as? String == "ink" { SimulatorStylus.shared.inkTime(took) }
        }
        #endif
        guard message.frameInfo.isMainFrame, launch.isEntry(message.frameInfo.request.url),
              let body = message.body as? [String:Any], let action = body["action"] as? String else { return }
        let rect = (body["rect"] as? [String:CGFloat]).map {
            CGRect(x: $0["x"] ?? 0, y: $0["y"] ?? 0, width: $0["width"] ?? 0, height: $0["height"] ?? 0)
        }
        switch action {
        case "visible":
            launch.finish()
        // The process is still there, but the page in it cannot go on. What it sent before this is with the app.
        case "restart": webViewWebContentProcessDidTerminate(web)
        case "ready":
            guard !ready else { return }
            ready = true
            launch.answered()
            shared.reset()
            importer.reset()
            // A page which started again has no screen for the note behind: it is put away, and read again when shown.
            if let parked { self.parked = nil; putAway(parked) }
            sharedFront = nil
            sharedBehind = nil
            if let url = requestedURL { requestOpen(url) }
            else if let document {
                display(document)
                publishTabs()
                Task { await library.finishNaming(in: self) }
            }
            else { resume() }
        case "imported":
            importer.finish(body["report"] as? String ?? "", cancelled: body["operation"] as? String == "close")
        case "save":
            if let from = body["session"] as? String, let json = body["json"] as? String { save(json, separate: body["separate"] as? Bool == true, session: from) }
        case "tabs": tabAction(body)
        case "workspace":
            if body["operation"] == nil { stopOpening(); Task { await takeCover(); library.handle(body, in:self) } }
            else { library.handle(body, in:self) }
        case "dragmap": drag.update(body)
        case "folder": chooseDirectory()
        case "open": if body["operation"] as? String == "stop" { stopImport() }
        case "ink": ink(body)
        case "inkLog": if let json = body["json"] as? String { shareFile(Data(json.utf8), name: "ink-record.json") }
        case "file":
            if let name = body["name"] as? String, let data = (body["data"] as? String).flatMap({ Data(base64Encoded: $0) }) { shareFile(data, name: name) }
        case "photo": photos.take(body["source"] as? String ?? "library")
        case "tool": input.use(body, rect: rect)
        case "straight": input.straightened()
        case "pull": input.pulled(body["armed"] as? Bool == true)
        case "video": video.handle(body, rect: rect)
        case "field": keyboard.focus(formula: body["formula"] as? Bool == true)
        case "pageOutput":
            guard let input = body["output"] as? [String:Any], let output = PageOutput(input) else { return }
            Task { await saveOutput(output) }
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
            if let rect { ask(rect, polygon: body["polygon"] as? [[String: CGFloat]], purpose: body["purpose"] as? String) }
        case "reference":
            guard let id = body["id"] as? String else { return }
            switch body["operation"] as? String {
            case "link":
                // Only a page on the web, in the browser. The note never opens anything itself.
                if let url = URL(string: id), ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host != nil { UIApplication.shared.open(url) }
            case "note": library.openNote(docId: id, in: self)
            default: break
            }
        case "picture":
            if let rect { picture(rect, polygon: body["polygon"] as? [[String: CGFloat]], width: body["width"] as? CGFloat,
                                  pages: body["pages"] as? String ?? "1") }
        default: break
        }
    }

    func notice(_ title:String, _ message:String) {
        dispatch("sigma-notice", ["title":title,"message":message])
    }

    func clearQuestion() {
        shared.ai.closeSelection()
        answerTask?.cancel()
        answerTask = nil
        selectionID = nil
        selectionImage = nil
    }

    /**
     * What is seen in a part of the page, as the lasso went around it: outside a freehand line it is white. `width` is
     * how many pixels wide it is made; without it, as on the screen. The page waits for "sigma-picture-taken".
     */
    func capture(_ rect: CGRect, polygon: [[String: CGFloat]]?, width: CGFloat? = nil, done taken: @escaping (UIImage?) -> Void) {
        // The page hid the marks, the bars and the colored sheet for it, and shows them again.
        let done: (UIImage?) -> Void = { [weak self] image in
            self?.dispatch("sigma-picture-taken", [:] as [String: Any])
            taken(image)
        }
        let region = rect.intersection(web.bounds)
        guard !region.isNull, !region.isEmpty else { done(nil); return }
        let config = WKSnapshotConfiguration()
        config.rect = region
        let screen = web.window?.screen.scale ?? traitCollection.displayScale
        if let width, width > 0 { config.snapshotWidth = NSNumber(value: Double(width * region.width / rect.width / screen)) }
        web.takeSnapshot(with: config) { image, _ in
            guard let snapshot = image else { done(nil); return }
            guard let polygon else { done(snapshot); return }
            guard polygon.count >= 3 else { done(nil); return }
            let path = UIBezierPath()
            path.usesEvenOddFillRule = true
            for (index, point) in polygon.enumerated() {
                guard let x = point["x"], let y = point["y"] else { done(nil); return }
                let local = CGPoint(x: (x - region.minX) * snapshot.size.width / region.width,
                                    y: (y - region.minY) * snapshot.size.height / region.height)
                if index == 0 { path.move(to: local) } else { path.addLine(to: local) }
            }
            path.close()
            let bounds = CGRect(origin: .zero, size: snapshot.size)
            let format = UIGraphicsImageRendererFormat()
            format.scale = snapshot.scale
            format.opaque = true
            done(UIGraphicsImageRenderer(size: snapshot.size, format: format).image { context in
                UIColor.white.setFill()
                context.fill(bounds)
                path.addClip()
                snapshot.draw(in: bounds)
            })
        }
    }

    /** A picture of a part of the page, to save in Photos, copy or send. It is named after the note and its pages. */
    func picture(_ rect: CGRect, polygon: [[String: CGFloat]]?, width: CGFloat?, pages: String) {
        capture(rect, polygon: polygon, width: width) { [weak self] image in
            guard let self else { return }
            guard let image, let data = image.pngData() else { self.status("画像にできませんでした"); return }
            let note = self.document.map { NotebookLibrary.clean($0.fileURL.deletingPathExtension().lastPathComponent) } ?? "ノート"
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("Pictures", isDirectory: true)
            try? FileManager.default.removeItem(at: folder)
            let url = folder.appendingPathComponent("\(note) \(pages)ページ.png")
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try data.write(to: url, options: .atomic)
            } catch { self.status("画像にできませんでした"); return }
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = self.web
            sheet.popoverPresentationController?.sourceRect = rect.intersection(self.web.bounds)
            self.present(sheet, animated: true)
        }
    }

    /** `purpose` is what the page needs the picture for where nobody asks about it (採点). It is told that there is one, or none, and does not get to see it. */
    func ask(_ rect: CGRect, polygon: [[String: CGFloat]]?, purpose: String? = nil) {
        clearQuestion()
        let id = UUID().uuidString
        selectionID = id
        capture(rect, polygon: polygon) { [weak self] image in
            guard let self, self.selectionID == id else { return }
            if let purpose {
                self.selectionImage = image
                if image == nil { self.selectionID = nil }
                self.dispatch("sigma-question", image == nil ? ["purpose": purpose] : ["id": id, "purpose": purpose])
                return
            }
            guard let image else { self.status("選択部分の画像を取得できません"); return }
            guard let data = image.pngData() else { self.status("選択部分を読み込めません"); return }
            self.selectionImage = image
            var available = false
            if #available(iOS 26.0, *) { available = SystemLanguageModel.default.isAvailable }
            self.dispatch("sigma-question", ["id":id, "image":"data:image/png;base64," + data.base64EncodedString(),
                                             "available":available] as [String:Any])
            // What the selection seems to hold, read on this iPad, so the panel offers the requests that fit it
            // (a graph for a function, a figure for a triangle). It stays on the page: SIGMA AI gets the picture.
            Task { [weak self] in
                let text = (try? await Task.detached(priority: .utility) { try Self.recognize(data) }.value) ?? ""
                guard let self, self.selectionID == id else { return }
                self.dispatch("sigma-question-text", ["id": id, "text": String(text.prefix(500))] as [String: Any])
            }
        }
    }
}
