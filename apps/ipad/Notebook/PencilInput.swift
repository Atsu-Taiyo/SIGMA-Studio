import UIKit
import WebKit
import PencilKit

final class PencilLayer: PKCanvasView {
    var controls = [CGRect]()
    #if DEBUG && targetEnvironment(simulator)
    /// The simulator has no pencil. UI tests let one finger stand in for it.
    static let fingerStandsIn = ProcessInfo.processInfo.environment["SIGMA_UI_FINGER_PENCIL"] == "yes"
    #else
    static let fingerStandsIn = false
    #endif
    // The strokes belong to the document. PencilKit must not bring back what it has already handed over.
    override var undoManager: UndoManager? { nil }
    // PencilKit previews the active stroke. Fingers keep scrolling the editor.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard Self.fingerStandsIn ? (event?.allTouches?.count ?? 0) < 2
            : event?.allTouches?.contains(where: { $0.type == .pencil }) == true else { return nil }
        let local = convert(point, to:superview)
        if controls.contains(where: { $0.contains(local) }) { return nil }
        return super.hitTest(point, with: event)
    }
}

/// Follows the pencil without taking it away from PencilKit or from the web tools.
final class PencilWatch: UIGestureRecognizer {
    private(set) var trace = PencilTrace()
    private(set) var samples = [[String:CGFloat]]()
    var changed: ((Phase) -> Void)?
    enum Phase { case began, moved, ended, cancelled }

    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
    private func sample(_ touch: UITouch) -> [String:CGFloat] {
        let p = touch.preciseLocation(in: view)
        return ["x":p.x, "y":p.y, "pressure":touch.maximumPossibleForce > 0 ? min(1, touch.force) : 0.5,
                "altitude":touch.altitudeAngle, "azimuth":touch.azimuthAngle(in: view), "time":touch.timestamp*1000]
    }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        for touch in touches {
            trace.began(touch.preciseLocation(in: view), at: touch.timestamp)
            if trace.touches == 1 { samples = [sample(touch)]; changed?(.began) }
        }
    }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let touch = touches.first else { return }
        for part in event.coalescedTouches(for: touch) ?? [touch] {
            trace.moved(part.preciseLocation(in: view), at: part.timestamp)
            samples.append(sample(part))
        }
        changed?(.moved)
    }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { lift(touches, .ended) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { lift(touches, .cancelled) }
    private func lift(_ touches: Set<UITouch>, _ phase: Phase) {
        for _ in touches { trace.ended(at: ProcessInfo.processInfo.systemUptime) }
        guard !trace.isDown else { return }
        changed?(phase)
        state = .failed
    }
    func straighten(marker: Bool) -> Bool { trace.straighten(marker: marker, at: ProcessInfo.processInfo.systemUptime) }
}

/// The pencil writes, one finger moves the page, two fingers zoom. Nothing has to be switched for that.
final class PencilInput: NSObject, PKCanvasViewDelegate, UIGestureRecognizerDelegate, UIPencilInteractionDelegate {
    private weak var owner: NotebookController?
    let layer = PencilLayer()
    private let watch = PencilWatch()
    private let pinch = UIPinchGestureRecognizer()
    private let undo = StillTap(), redo = StillTap()
    private let page = CGRectBox()
    private var brush = "off"
    private var finger = false
    private var writesHere = false
    private var holding: DispatchWorkItem?, release: DispatchWorkItem?
    private var sent = 0, shown = 0
    private var busy = false
    private var waiting: (String, [String:Any])?
    private weak var scroller: UIScrollView?
    private var web: WKWebView? { owner?.web }
    private var haptic: UICanvasFeedbackGenerator?

    final class CGRectBox { var rect = CGRect.zero }

    func attach(to owner: NotebookController) {
        self.owner = owner
        layer.isOpaque = false
        layer.backgroundColor = .clear
        // PencilKit would change the ink colors in dark mode, but the paper stays white.
        layer.overrideUserInterfaceStyle = .light
        layer.drawingPolicy = PencilLayer.fingerStandsIn ? .anyInput : .pencilOnly
        layer.isScrollEnabled = false
        layer.isHidden = true
        layer.delegate = self
        owner.stage.addSubview(layer)
        owner.stage.addInteraction(UIPencilInteraction(delegate: self))
        haptic = UICanvasFeedbackGenerator(view: owner.stage)

        let pencil = [NSNumber(value: UITouch.TouchType.pencil.rawValue)]
        let direct = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        watch.allowedTouchTypes = PencilLayer.fingerStandsIn ? pencil+direct : pencil
        watch.changed = { [weak self] in self?.pencil($0) }
        pinch.addTarget(self, action: #selector(zoom))
        undo.numberOfTouchesRequired = 2
        redo.numberOfTouchesRequired = 3
        undo.addTarget(self, action: #selector(stepBack))
        redo.addTarget(self, action: #selector(stepForward))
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
            && page.rect.contains(recognizer.location(in: owner?.stage)))
    }

    /// The web side names the tool, the place of the page and the controls which stay reachable with the pencil.
    func use(_ body: [String:Any], rect: CGRect?) {
        guard let owner else { return }
        brush = body["brush"] as? String ?? "off"
        finger = body["finger"] as? Bool ?? false
        page.rect = rect ?? .zero
        guide()
        guard brush != "off", let rect, let hex = body["color"] as? String, let rgb = UInt32(hex.dropFirst(), radix: 16),
              let width = body["width"] as? CGFloat else { layer.isHidden = true; return }
        layer.frame = rect.intersection(owner.stage.bounds)
        layer.controls = (body["controls"] as? [[String:CGFloat]] ?? []).map {
            CGRect(x:$0["x"] ?? 0, y:$0["y"] ?? 0, width:$0["width"] ?? 0, height:$0["height"] ?? 0)
        }
        let color = UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                            blue: CGFloat(rgb & 255) / 255, alpha: 1)
        // The ballpoint pen and the tape keep one width on the page, so the line under the pencil has to as well.
        let type: PKInkingTool.InkType = switch brush {
        case "pencil": .pencil
        case "fountain": .fountainPen
        case "highlighter": .marker
        default: .monoline
        }
        if let previous = layer.tool as? PKInkingTool,
           previous.inkType == type, previous.color == color, previous.width == width {
            // Moving the palette only changes hit testing.
        } else {
            layer.tool = PKInkingTool(type, color: color, width: width)
        }
        layer.isHidden = false
    }

    /// The scroll view of the page. The library, menus and comments have their own.
    private func pageScroller() -> UIScrollView? {
        if let scroller, scroller.window != nil { return scroller }
        guard let web, let view = owner?.stage, !page.rect.isEmpty else { return nil }
        var found: UIScrollView?
        func look(_ parent: UIView) {
            for child in parent.subviews {
                if let scroll = child as? UIScrollView {
                    let frame = scroll.convert(scroll.bounds, to: view)
                    if abs(frame.minX-page.rect.minX) < 2, abs(frame.width-page.rect.width) < 2, abs(frame.height-page.rect.height) < 2 { found = scroll }
                }
                look(child)
            }
        }
        look(web.scrollView)
        scroller = found
        return found
    }
    private func guide() {
        guard let pan = pageScroller()?.panGestureRecognizer else { return }
        pan.allowedTouchTypes = [UITouch.TouchType.direct, .indirectPointer].map { NSNumber(value: $0.rawValue) }
        pan.minimumNumberOfTouches = finger || PencilLayer.fingerStandsIn ? 2 : 1
    }
    /// Disabling a recognizer also stops the movement a palm has already begun.
    private func fingers(_ work: Bool) {
        pageScroller()?.panGestureRecognizer.isEnabled = work
        for recognizer in [pinch, undo, redo] { recognizer.isEnabled = work }
    }

    private func pencil(_ phase: PencilWatch.Phase) {
        guard let owner else { return }
        switch phase {
        case .began:
            release?.cancel()
            if !PencilLayer.fingerStandsIn { fingers(false) }
            writesHere = !layer.isHidden && layer.frame.contains(watch.location(in: owner.stage))
                && !layer.controls.contains { $0.contains(watch.location(in: owner.stage)) }
            owner.dispatch("sigma-writing", true)
            awaitRest()
        case .moved:
            if watch.trace.straight { send("sigma-line", ["points":ends]) }
        case .ended, .cancelled:
            holding?.cancel()
            if watch.trace.straight {
                waiting = nil
                if phase == .ended { hand(over: ends, held: true) }
                else { owner.dispatch("sigma-line", ["points":[Any]()]) }
            }
            owner.dispatch("sigma-writing", false)
            let work = DispatchWorkItem { [weak self] in self?.fingers(true); self?.tidy() }
            release = work
            DispatchQueue.main.asyncAfter(deadline: .now()+PencilTrace.palm, execute: work)
        }
    }
    private var ends: [[String:CGFloat]] { [watch.samples.first, watch.samples.last].compactMap { $0 } }

    /// Rest at the end of a stroke to make it straight. The line then follows the pencil until it is lifted.
    private func awaitRest() {
        holding?.cancel()
        guard writesHere else { return }
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.watch.trace.isDown, !self.watch.trace.straight else { return }
            guard self.watch.straighten(marker: self.brush == "highlighter" || self.brush == "tape") else { self.awaitRest(); return }
            // Cancelling PencilKit's gesture takes away its picture of the free stroke.
            self.layer.drawingGestureRecognizer.isEnabled = false
            self.layer.drawingGestureRecognizer.isEnabled = true
            self.haptic?.alignmentOccurred(at: self.watch.location(in: self.owner?.stage))
            self.send("sigma-line", ["points":self.ends])
        }
        holding = work
        DispatchQueue.main.asyncAfter(deadline: .now()+0.05, execute: work)
    }

    func canvasViewDrawingDidChange(_ canvasView: PKCanvasView) {
        let strokes = canvasView.drawing.strokes
        guard strokes.count > sent else { sent = strokes.count; return }
        for stroke in strokes[sent...] {
            hand(over: stroke.path.map { sample in
                let p = sample.location.applying(stroke.transform)
                return ["x": p.x + canvasView.frame.minX, "y": p.y + canvasView.frame.minY,
                        "pressure": min(1, max(0, sample.force)), "altitude": sample.altitude,
                        "azimuth": sample.azimuth, "time": sample.timeOffset * 1000]
            }, drawn: true)
        }
        sent = strokes.count
    }
    /// The picture under the pencil stays until the page shows the same stroke, so that writing never blinks.
    private func hand(over points: [[String:CGFloat]], held: Bool = false, drawn: Bool = false) {
        web?.callAsyncJavaScript("""
            const detail = { points, held };
            window.dispatchEvent(new CustomEvent("sigma-pencil", { detail }));
            await detail.painted;
            """, arguments: ["points":points, "held":held], in: nil, in: .page) { [weak self] _ in
            guard drawn, let self else { return }
            self.shown += 1
            self.tidy()
        }
    }
    private func tidy() {
        guard !watch.trace.isDown, shown >= sent, sent > 0 else { return }
        sent = 0
        shown = 0
        layer.drawing = PKDrawing()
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

    // The choice in Settings > Apple Pencil applies to both gestures.
    private func perform(_ action: UIPencilPreferredAction) {
        switch action {
        case .switchEraser: owner?.dispatch("sigma-pencil-action", "eraser")
        case .switchPrevious: owner?.dispatch("sigma-pencil-action", "previous")
        case .showColorPalette, .showInkAttributes: owner?.dispatch("sigma-pencil-action", "options")
        default:
            if #available(iOS 17.5, *), action == .showContextualPalette { owner?.dispatch("sigma-pencil-action", "options") }
        }
    }
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap) {
        perform(UIPencilInteraction.preferredTapAction)
    }
    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        if squeeze.phase == .ended { perform(UIPencilInteraction.preferredSqueezeAction) }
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
