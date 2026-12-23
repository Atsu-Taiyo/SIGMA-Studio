import UIKit
import WebKit

/// Follows the pencil without taking it away from the page, which draws with it.
final class PencilWatch: UIGestureRecognizer {
    private(set) var trace = PencilTrace()
    var changed: ((Bool) -> Void)?

    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        let first = !trace.isDown
        for _ in touches { trace.began() }
        if first { changed?(true) }
    }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { lift(touches) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { lift(touches) }
    private func lift(_ touches: Set<UITouch>) {
        for _ in touches { trace.ended(at: ProcessInfo.processInfo.systemUptime) }
        guard !trace.isDown else { return }
        changed?(false)
        state = .failed
    }
}

/// The pencil writes, one finger moves the page, two fingers zoom. Nothing has to be switched for that.
/// The page itself draws the strokes. A second picture of them from here would never quite be the same.
final class PencilInput: NSObject, UIGestureRecognizerDelegate, UIPencilInteractionDelegate {
    private weak var owner: NotebookController?
    private let watch = PencilWatch()
    private let pinch = UIPinchGestureRecognizer()
    private let undo = StillTap(), redo = StillTap()
    private var page = CGRect.zero
    private var finger = false
    private var release: DispatchWorkItem?
    /// The pencil is on the glass.
    private(set) var writing = false
    private var busy = false
    private var waiting: (String, [String:Any])?
    private weak var scroller: UIScrollView?
    private var web: WKWebView? { owner?.web }
    private var haptic: UICanvasFeedbackGenerator?
    private let bump = UIImpactFeedbackGenerator(style: .medium)
    /// The view goes from page to page: the end of the last one can be pulled to add a page.
    private var pages = false
    private weak var pullPan: UIPanGestureRecognizer?
    /// Points of the screen per second.
    private static let flick: CGFloat = 800
    /// When the finger moved last.
    private var moved: TimeInterval = 0
    /// The next look for the scroll view of the page.
    private var looking: DispatchWorkItem?
    /// This touch of the finger has pulled the end of the page into view.
    private var pulling = false
    /// The page shows a pull now.
    private var shown = false

    func attach(to owner: NotebookController) {
        self.owner = owner
        owner.stage.addInteraction(UIPencilInteraction(delegate: self))
        haptic = UICanvasFeedbackGenerator(view: owner.stage)

        let pencil = [NSNumber(value: UITouch.TouchType.pencil.rawValue)]
        let direct = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        watch.allowedTouchTypes = pencil
        watch.changed = { [weak self] in self?.pencil($0) }
        pinch.addTarget(self, action: #selector(zoom))
        undo.numberOfTouchesRequired = 2
        redo.numberOfTouchesRequired = 3
        undo.addTarget(self, action: #selector(stepBack))
        redo.addTarget(self, action: #selector(stepForward))
        NotificationCenter.default.addObserver(self, selector: #selector(tellPreview), name: UIApplication.didBecomeActiveNotification, object: nil)
        for recognizer in [pinch, undo, redo] { recognizer.allowedTouchTypes = direct }
        for recognizer in [watch, pinch, undo, redo] {
            recognizer.cancelsTouchesInView = false
            recognizer.delaysTouchesEnded = false
            recognizer.delegate = self
            owner.stage.addGestureRecognizer(recognizer)
        }
    }
    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
        recognizer === watch || (watch.trace.fingersWork(at: ProcessInfo.processInfo.systemUptime)
            && page.contains(recognizer.location(in: owner?.stage)))
    }

    func use(_ body: [String:Any], rect: CGRect?) {
        finger = body["finger"] as? Bool ?? false
        pages = body["pages"] as? Bool ?? false
        page = rect ?? .zero
        guide()
        scribble(body["scribble"] as? Bool ?? true)
        tellPreview()
    }
    /// Settings > Apple Pencil: whether the tool is shown on the paper where the pencil hovers. The page draws it.
    @objc private func tellPreview() { owner?.dispatch("sigma-hover-preview", UIPencilInteraction.prefersHoverToolPreview) }

    /// Scribble turns the pencil into text wherever the page could be edited. With a tool which draws, the page
    /// says so and the web view loses it until the text tool comes back.
    private var takenScribble: [(view: UIView, interaction: UIInteraction)] = []
    private static func isScribble(_ interaction: any UIInteraction) -> Bool {
        // WebKit adds the second one, the type of UIKit for a view with several fields. Swift has a generic
        // class of its own under that name and keeps the one of the header with the underscores.
        interaction is UIScribbleInteraction || interaction is __UIIndirectScribbleInteraction
    }
    private func scribble(_ allowed: Bool) {
        if allowed {
            for (view, interaction) in takenScribble where view.window != nil && !view.interactions.contains(where: Self.isScribble) {
                view.addInteraction(interaction)
            }
            takenScribble = []
            return
        }
        func look(_ view: UIView) {
            let found = view.interactions.filter(Self.isScribble)
            // A page which was loaded anew has a new one, and the one before is of no use any more.
            if !found.isEmpty { takenScribble.removeAll { $0.view === view } }
            for interaction in found {
                view.removeInteraction(interaction)
                takenScribble.append((view, interaction))
            }
            view.subviews.forEach(look)
        }
        if let web { look(web) }
    }
    /// The stroke has become a straight line under the pencil.
    func straightened() {
        guard let stage = owner?.stage else { return }
        haptic?.alignmentOccurred(at: watch.location(in: stage))
    }

    /// The scroll view of the page. The library, menus and comments have their own.
    func pageScroller() -> UIScrollView? {
        if let scroller, scroller.window != nil { return scroller }
        guard let web, let view = owner?.stage, !page.isEmpty else { return nil }
        var found: UIScrollView?
        func look(_ parent: UIView) {
            for child in parent.subviews {
                if let scroll = child as? UIScrollView {
                    let frame = scroll.convert(scroll.bounds, to: view)
                    if abs(frame.minX-page.minX) < 2, abs(frame.width-page.width) < 2, abs(frame.height-page.height) < 2 { found = scroll }
                }
                look(child)
            }
        }
        look(web.scrollView)
        scroller = found
        if let found { prepare(found) }
        return found
    }
    /// WebKit puts the scroll view of the page in a little after the page has said where it is, so it is looked for
    /// until it is there. Without it the end of the page has nothing to be pulled by.
    private func guide(tries: Int = 50) {
        looking?.cancel()
        looking = nil
        if let scroll = pageScroller() { prepare(scroll); return }
        guard tries > 0, !page.isEmpty else { return }
        let again = DispatchWorkItem { [weak self] in self?.guide(tries: tries - 1) }
        looking = again
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1, execute: again)
    }
    private func prepare(_ scroll: UIScrollView) {
        let pan = scroll.panGestureRecognizer
        pan.allowedTouchTypes = [UITouch.TouchType.direct, .indirectPointer].map { NSNumber(value: $0.rawValue) }
        pan.minimumNumberOfTouches = finger ? 2 : 1
        // A short note can be pulled as well. A whiteboard has no end.
        scroll.alwaysBounceVertical = pages
        if pullPan !== pan { pan.addTarget(self, action: #selector(pull)); pullPan = pan }
    }

    /// How far the end of the page has come up from the bottom of the view, while a finger holds it. The page says when
    /// that is far enough, and adds a page when the finger lets go there. The glide and the bounce after it do not count.
    @objc private func pull(_ pan: UIPanGestureRecognizer) {
        guard let owner, let scroll = pan.view as? UIScrollView, pages else { return }
        let inset = scroll.adjustedContentInset
        let end = max(scroll.contentSize.height + inset.bottom, scroll.bounds.height - inset.top)
        let over = scroll.contentOffset.y + scroll.bounds.height - end
        // On a short note most of a flick is past the end. A finger that still flies is scrolling, not pulling.
        // The speed is that of the last movement, also when the finger has rested since.
        let now = ProcessInfo.processInfo.systemUptime, rested = now - moved > 0.1
        if pan.state == .began || pan.state == .changed { moved = now }
        let fast = -pan.velocity(in: scroll).y > Self.flick && !(pan.state == .ended && rested)
        switch pan.state {
        case .began, .changed:
            if over > 0 {
                if !pulling { bump.prepare() }
                pulling = true
                shown = true
                send("sigma-pull", ["phase":"changed", "distance":over, "fast":fast])
            } else if shown {
                shown = false
                send("sigma-pull", ["phase":"changed", "distance":0])
            }
        case .ended, .cancelled, .failed:
            guard pulling else { return }
            pulling = false
            shown = false
            waiting = nil
            // Where the finger let go decides. One taken away by the pencil or a second finger adds nothing.
            owner.dispatch("sigma-pull", ["phase":"changed", "distance":pan.state == .ended ? max(0, over) : 0, "fast":fast])
            owner.dispatch("sigma-pull", ["phase":"ended"])
        default: break
        }
    }
    /// The pull has gone far enough, and letting go adds a page.
    func pulled(_ armed: Bool) {
        if armed { bump.impactOccurred() }
    }
    /// Disabling a recognizer also stops the movement a palm has already begun.
    private func fingers(_ work: Bool) {
        pageScroller()?.panGestureRecognizer.isEnabled = work
        for recognizer in [pinch, undo, redo] { recognizer.isEnabled = work }
    }

    private func pencil(_ down: Bool) {
        release?.cancel()
        writing = down
        owner?.dispatch("sigma-writing", down)
        if !down { owner?.lifted() }
        if down { fingers(false); return }
        let work = DispatchWorkItem { [weak self] in self?.fingers(true) }
        release = work
        DispatchQueue.main.asyncAfter(deadline: .now()+PencilTrace.palm, execute: work)
    }

    /// Only the newest position matters. The next one goes out when the page has taken the one before.
    private func send(_ name: String, _ detail: [String:Any]) {
        guard !busy else { waiting = (name, detail); return }
        busy = true
        owner?.dispatch(name, detail) { [weak self] in
            guard let self else { return }
            self.busy = false
            if let next = self.waiting { self.waiting = nil; self.send(next.0, next.1) }
        }
    }

    /// Two fingers hold two places of the page. When one leaves and comes back, the page is taken anew from there.
    @objc private func zoom(_ recognizer: UIPinchGestureRecognizer) {
        guard let owner else { return }
        let point = recognizer.location(in: owner.stage), held = recognizer.numberOfTouches > 1
        func detail(_ phase: String) -> [String:Any] { ["phase":phase, "scale":recognizer.scale, "x":point.x, "y":point.y] }
        switch recognizer.state {
        case .began:
            pageScroller()?.panGestureRecognizer.isEnabled = false
            holds = held
            if held { owner.dispatch("sigma-pinch", detail("began")) }
        case .changed:
            // With one finger left the middle would jump to it.
            if held && holds { send("sigma-pinch", detail("changed")) }
            else if held { waiting = nil; owner.dispatch("sigma-pinch", detail("began")) }
            holds = held
        case .ended, .cancelled, .failed:
            if let last = waiting { waiting = nil; owner.dispatch(last.0, last.1) }
            owner.dispatch("sigma-pinch", ["phase":"ended"])
            holds = false
            pageScroller()?.panGestureRecognizer.isEnabled = true
        default: break
        }
    }
    private var holds = false
    @objc private func stepBack() { owner?.dispatch("sigma-undo", true) }
    @objc private func stepForward() { owner?.dispatch("sigma-redo", true) }

    /// The page knows whether something else was chosen there than in Settings > Apple Pencil. The tool palette of the
    /// iPad is the arc beside the tip there. A squeeze is sent as it begins, so that the arc is there at once; the
    /// page does everything else when it ends. Where the pencil hovers, and which way its cap points, place the arc.
    func perform(_ gesture: String, _ preferred: UIPencilPreferredAction, phase: String?, pose: (location: CGPoint, azimuth: CGFloat)?) {
        var system = "nothing"
        switch preferred {
        case .switchEraser: system = "eraser"
        case .switchPrevious: system = "previous"
        case .showColorPalette, .showInkAttributes: system = "options"
        default:
            if #available(iOS 17.5, *), preferred == .showContextualPalette { system = "palette" }
        }
        side(gesture, system: system, phase: phase, pose: pose)
    }
    func side(_ gesture: String, system: String, phase: String?, pose: (location: CGPoint, azimuth: CGFloat)?) {
        var detail: [String:Any] = ["gesture":gesture, "system":system, "at":Date().timeIntervalSince1970 * 1000]
        if let phase { detail["phase"] = phase }
        if let pose, let web {
            let point = owner?.stage.convert(pose.location, to: web) ?? pose.location
            detail["x"] = point.x; detail["y"] = point.y; detail["azimuth"] = pose.azimuth
        }
        owner?.dispatch("sigma-pencil-action", detail)
    }
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap) {
        perform("tap", UIPencilInteraction.preferredTapAction, phase: nil, pose: tap.hoverPose.map { ($0.location, $0.azimuthAngle) })
    }
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        let phase: String
        switch squeeze.phase {
        case .began: phase = "began"
        case .ended: phase = "ended"
        case .cancelled: phase = "cancelled"
        default: return
        }
        perform("squeeze", UIPencilInteraction.preferredSqueezeAction, phase: phase, pose: squeeze.hoverPose.map { ($0.location, $0.azimuthAngle) })
    }
}

/// A tap of several fingers. UIKit follows only the point between them, and that one stays in place while they pinch.
private final class StillTap: UITapGestureRecognizer {
    private var starts: [UITouch: CGPoint] = [:]
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        for touch in touches { starts[touch] = touch.location(in: view) }
    }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        for touch in touches {
            guard let start = starts[touch] else { continue }
            let now = touch.location(in: view)
            if hypot(now.x-start.x, now.y-start.y) > 12 { state = .failed }
        }
    }
    override func reset() {
        super.reset()
        starts = [:]
    }
}
