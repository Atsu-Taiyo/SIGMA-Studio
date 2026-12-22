import UIKit
import WebKit

/// One video at a time, played over its frame on the page by a web view of its own.
///
/// The page of the note loads from `sigma-app://`, and an embedded player inside it gets no Referer, which YouTube
/// refuses (error 153). This view loads the player of the site by itself, with the id of the app as the Referer,
/// as YouTube asks of apps. It keeps nothing (no cookies, no storage, no login), is told nothing of the note, and
/// shows only the player: every other page opens in Safari or the app of the site.
final class VideoPlayer: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private weak var owner: NotebookController?
    private var view: WKWebView?
    private var id: String?
    private var player: URL?
    private var offset: NSKeyValueObservation?
    /// The part of the screen that shows the page. Touches outside the player go through it to the page.
    private let clip = PassThrough()
    /// Where the player was put, on the stage, and where the page was scrolled to then.
    private var placed: (frame: CGRect, offset: CGPoint)?

    /// Only the players of these sites, under these paths, are ever loaded (`embedUrl` in `notebook-video.ts`).
    static let players: [String: String] = ["www.youtube-nocookie.com": "/embed/", "player.vimeo.com": "/video/"]
    /// The smallest player YouTube allows.
    static let smallest: CGFloat = 200

    static var referer: String { "https://" + (Bundle.main.bundleIdentifier ?? "com.chocoschools.sigma.note").lowercased() + "/" }

    /// What YouTube shows when it does not play the video here, sent back as a reason.
    private static let watch = """
        (() => {
          const look = () => {
            const shown = document.querySelector('.ytp-error');
            if (!shown || shown.offsetParent === null) return;
            observer.disconnect();
            webkit.messageHandlers.player.postMessage('blocked');
          };
          const observer = new MutationObserver(look);
          observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
          look();
        })();
        """

    func attach(to owner: NotebookController) { self.owner = owner }

    func handle(_ body: [String: Any], rect: CGRect?) {
        switch body["operation"] as? String {
        case "play":
            guard let id = body["id"] as? String, let text = body["url"] as? String, let url = URL(string: text),
                  Self.isPlayer(url), let rect else { return }
            play(id, url, at: rect)
        case "move":
            if let rect { place(rect) }
        case "stop": stop(report: false)
        case "open":
            if let text = body["link"] as? String, let url = URL(string: text) { Self.openOutside(url) }
        default: break
        }
    }

    static func isPlayer(_ url: URL) -> Bool {
        guard url.scheme == "https", url.user == nil, url.password == nil, let host = url.host,
              let path = players[host] else { return false }
        return url.path.hasPrefix(path) && url.path.count > path.count
    }
    static func openOutside(_ url: URL) {
        guard url.scheme == "https" || url.scheme == "http" else { return }
        UIApplication.shared.open(url)
    }

    private func play(_ id: String, _ url: URL, at rect: CGRect) {
        stop(report: true)
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        let content = configuration.userContentController
        content.addUserScript(WKUserScript(source: Self.watch, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
        content.add(self, contentWorld: .defaultClient, name: "player")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = self
        view.uiDelegate = self
        view.allowsLinkPreview = false
        view.isOpaque = false
        view.backgroundColor = .black
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.accessibilityIdentifier = "video-player"
        self.view = view
        self.id = id
        self.player = url
        place(rect)
        var request = URLRequest(url: url)
        request.setValue(Self.referer, forHTTPHeaderField: "Referer")
        view.load(request)
        tell("playing")
    }

    /// Over the frame, at least as large as YouTube allows, inside the part of the screen that shows the page. It
    /// follows the scroller of the page as it moves, here and at once. (A view put into WebKit's own scroller is not
    /// drawn: WebKit sets the layers of its scrollers itself.)
    private func place(_ rect: CGRect) {
        guard view != nil, let owner else { return }
        let grow = CGSize(width: max(0, Self.smallest - rect.width), height: max(0, Self.smallest - rect.height))
        let frame = owner.web.convert(rect.insetBy(dx: -grow.width / 2, dy: -grow.height / 2), to: owner.stage)
        let scroller = owner.input.pageScroller()
        clip.clipsToBounds = true
        clip.frame = scroller.map { $0.convert($0.bounds, to: owner.stage) } ?? owner.stage.bounds
        if clip.superview !== owner.stage { owner.stage.addSubview(clip) }
        if let view, view.superview !== clip { clip.addSubview(view) }
        placed = (frame, scroller?.contentOffset ?? .zero)
        if let scroller, offset == nil {
            offset = scroller.observe(\.contentOffset) { [weak self] scroller, _ in self?.follow(scroller) }
        }
        follow(scroller)
    }
    /// Where the frame is now that the page moved by itself. Off the screen, it stops.
    private func follow(_ scroller: UIScrollView?) {
        guard let view, let owner, let placed else { return }
        let now = scroller?.contentOffset ?? placed.offset
        let frame = placed.frame.offsetBy(dx: placed.offset.x - now.x, dy: placed.offset.y - now.y)
        view.frame = owner.stage.convert(frame, to: clip)
        if !clip.bounds.intersects(view.frame) { stop(report: true) }
    }

    func stop(report: Bool) {
        guard let view else { return }
        offset = nil
        view.stopLoading()
        view.configuration.userContentController.removeAllScriptMessageHandlers()
        view.configuration.userContentController.removeAllUserScripts()
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.removeFromSuperview()
        clip.removeFromSuperview()
        placed = nil
        self.view = nil
        if report { tell("stopped") }
        id = nil
        player = nil
    }

    private func tell(_ state: String, reason: String? = nil) {
        guard let id else { return }
        var detail: [String: Any] = ["id": id, "state": state]
        if let reason { detail["reason"] = reason }
        owner?.dispatch("sigma-video", detail)
    }
    private func fail(_ reason: String) {
        tell("failed", reason: reason)
        stop(report: false)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        // The frames of the player itself (and of the site) may load; the view itself shows the player only.
        if action.targetFrame?.isMainFrame == false {
            decisionHandler(url.scheme == "https" || url.scheme == "about" ? .allow : .cancel)
            return
        }
        if url == player || (Self.isPlayer(url) && url.host == player?.host) { decisionHandler(.allow); return }
        decisionHandler(.cancel)
        if action.navigationType == .linkActivated { Self.openOutside(url) }
    }
    /// A link which would open a window ("Watch on YouTube") opens outside.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { Self.openOutside(url) }
        return nil
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }
    private func failed(_ error: Error) {
        let code = (error as NSError).code
        if (error as NSError).domain == NSURLErrorDomain, code == NSURLErrorCancelled { return }
        let offline = [NSURLErrorNotConnectedToInternet, NSURLErrorNetworkConnectionLost, NSURLErrorCannotFindHost,
                       NSURLErrorCannotConnectToHost, NSURLErrorTimedOut, NSURLErrorDataNotAllowed, NSURLErrorDNSLookupFailed]
        fail((error as NSError).domain == NSURLErrorDomain && offline.contains(code) ? "offline" : "error")
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { stop(report: true) }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.webView === view, message.body as? String == "blocked" else { return }
        fail("blocked")
    }
}

/// A view that takes no touch itself, only those of what is in it.
final class PassThrough: UIView {
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self ? nil : hit
    }
}
