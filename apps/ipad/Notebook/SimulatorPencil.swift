#if DEBUG && targetEnvironment(simulator)
import UIKit
import WebKit

/// Real pencil touches in the simulator, which has no pencil of its own. They reach the page the way those of an
/// Apple Pencil do, with pressure, tilt and direction. A test names a file on the Mac; each new content is played once.
/// {"id":1,"steps":[{"phase":"down","x":200,"y":300,"pressure":0.5,"altitude":1,"azimuth":0.6,"wait":16}, …]}
/// With "stop": n and "kill": "web" or "app", the pencil leaves the glass after the n-th stroke, and a moment later the
/// process of the page or the whole app ends without a chance to save, as in a crash. "before" is run on the page first.
/// With "outside": n, another writer adds a paragraph to the open file n times while the pencil writes, every "every" ms,
/// the way another device or a sync does.
/// The simulator cannot squeeze or double-tap either. A step `squeeze-began`, `squeeze-ended`, `squeeze-cancelled` or
/// `tap` reaches the page the way `PencilInput` sends those, with the pencil hovering at x, y (unless `"far":true`) and
/// the choice of Settings > Apple Pencil in `system` (`palette`, `eraser`, `previous`, `options` or `nothing`).
@MainActor final class SimulatorStylus {
    struct Step: Decodable {
        var phase: String
        var x, y: Double
        var pressure, altitude, azimuth, wait: Double?
        var system: String?
        var far: Bool?
    }
    struct Script: Decodable { var id: Int; var steps: [Step]; var stop: Int?; var kill: String?; var before: String?; var pause: Int?; var outside: Int?; var every: Int? }

    private typealias Event = Unmanaged<CFTypeRef>
    private typealias Digitizer = @convention(c) (CFAllocator?, UInt64, UInt32, UInt32, UInt32, UInt32, UInt32,
        Double, Double, Double, Double, Double, DarwinBoolean, DarwinBoolean, UInt32) -> Event
    private typealias Stylus = @convention(c) (CFAllocator?, UInt64, UInt32, UInt32, UInt32, UInt32,
        Double, Double, Double, Double, Double, Double, Double, Double, DarwinBoolean, DarwinBoolean, UInt32) -> Event
    private typealias SetInteger = @convention(c) (CFTypeRef, UInt32, Int) -> Void
    private typealias Append = @convention(c) (CFTypeRef, CFTypeRef, UInt32) -> Void
    private typealias Address = @convention(c) (CFTypeRef, UInt32, Bool, Bool, CFString?, Double, Float) -> Void

    static let shared = SimulatorStylus()
    /// Set by the app: the side of the pencil, as `PencilInput.side` sends it.
    var side: ((String, String, String?, (location: CGPoint, azimuth: CGFloat)?) -> Void)?
    private let file = ProcessInfo.processInfo.environment["SIGMA_PENCIL_FILE"]
    private var played = 0
    private var timer: Timer?
    private lazy var kit = dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", RTLD_NOW)
    private lazy var board = dlopen("/System/Library/PrivateFrameworks/BackBoardServices.framework/BackBoardServices", RTLD_NOW)
    private func function<T>(_ name: String, in library: UnsafeMutableRawPointer?, as type: T.Type) -> T {
        unsafeBitCast(dlsym(library, name)!, to: type)
    }

    /// What the page received, written next to the file after each script: each pointer event with the time it was
    /// handled and the frame which showed it, and the time each step was sent from here (both in ms since 1970).
    private weak var web: WKWebView?
    private var sent: [Double] = []
    /// How long the app took for each stroke from the page, in ms.
    private var inkTimes: [Double] = []
    func inkTime(_ seconds: Double) { inkTimes.append(seconds * 1000) }
    private static let recorder = """
    (() => {
      const trace = window.sigmaTrace = { events: [], frames: [] };
      const now = () => performance.timeOrigin + performance.now();
      let waiting = [];
      const frame = () => { const t = now(); for (const e of waiting) e.shown = t; waiting = []; requestAnimationFrame(frame); };
      requestAnimationFrame(frame);
      for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) window.addEventListener(type, e => {
        if (e.pointerType !== "pen") return;
        const entry = { type, id: e.pointerId, at: now(), x: e.clientX, y: e.clientY, n: e.getCoalescedEvents?.().length ?? 1 };
        trace.events.push(entry); waiting.push(entry);
        // Whether the tools on the page took it.
        if (type === "pointerdown") setTimeout(() => { entry.taken = e.defaultPrevented; });
      }, true);
      window.addEventListener("sigma-writing", e => trace.events.push({ type: e.detail ? "writing" : "lifted", at: now() }), true);
      window.addEventListener("sigma-open", () => trace.events.push({ type: "open", at: now() }), true);
      // When the page of the note is replaced by a new screen.
      new MutationObserver(records => {
        for (const r of records) for (const [list, type] of [[r.removedNodes, "gone"], [r.addedNodes, "new"]])
          for (const n of list) if (n instanceof Element && (n.matches(".page-canvas") || n.querySelector(".page-canvas"))) trace.events.push({ type: "canvas-" + type, at: now() });
      }).observe(document, { childList: true, subtree: true });
      // How long the page works on a lift, and what sending a stroke to the app costs of it.
      trace.lifts = []; trace.sends = [];
      // The page stops the lift from going further, so it is timed up to the next task.
      const after = new MessageChannel();
      let lifting = 0;
      after.port1.onmessage = () => trace.lifts.push(performance.now() - lifting);
      window.addEventListener("pointerup", e => { if (e.pointerType === "pen") { lifting = performance.now(); after.port2.postMessage(0); } }, true);
      const handler = window.webkit?.messageHandlers?.notebook, proto = handler && Object.getPrototypeOf(handler);
      if (proto?.postMessage) {
        const post = proto.postMessage;
        proto.postMessage = function (message) {
          if (message?.action !== "ink" || message.operation !== "add") return post.call(this, message);
          const t = performance.now(); post.call(this, message); const posted = performance.now() - t;
          const s = performance.now(); JSON.stringify(JSON.parse(message.json)); const parsed = performance.now() - s;
          trace.sends.push({ at: now(), posted, stringify: parsed / 2, bytes: message.json.length });
        };
      }
      window.addEventListener("sigma-arc-shown", e => trace.events.push({ type: "arc", at: now(), sent: e.detail.sent, shown: e.detail.shown }), true);
    })();
    """

    private var note: () -> URL? = { nil }
    func listen(to web: WKWebView, file note: @escaping () -> URL?) {
        if ProcessInfo.processInfo.environment["SIGMA_IN_HAND"] == "yes" { inHand(web) }
        guard let file, timer == nil else { return }
        self.web = web
        self.note = note
        web.configuration.userContentController.addUserScript(WKUserScript(source: Self.recorder, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        timer = .scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, let data = FileManager.default.contents(atPath: file),
                      let script = try? JSONDecoder().decode(Script.self, from: data), script.id != self.played else { return }
                self.played = script.id
                Task { await self.play(script) }
            }
        }
    }
    /// The simulator has the keyboard of the Mac and no Scribble. With this it does as an iPad in the hand: no keyboard is attached,
    /// and after a touch of the pencil the system expects handwriting and shows its small toolbar in the place of the keyboard.
    private func inHand(_ web: WKWebView) {
        let yes: @convention(block) (AnyObject) -> Bool = { _ in true }, no: @convention(block) (AnyObject) -> Bool = { _ in false }
        let languages: @convention(block) (AnyObject) -> NSArray = { _ in ["ja_JP"] }
        guard let keyboard = NSClassFromString("UIKeyboard") as? NSObject.Type, let settings = NSClassFromString("PKTextInputSettings"),
              let policy = NSClassFromString("PKTextInputKeyboardSuppressionPolicyDelegate") as? NSObject.Type else { return }
        for (method, answer) in [(class_getClassMethod(keyboard, NSSelectorFromString("isInHardwareKeyboardMode")), no as Any),
                                 (class_getInstanceMethod(settings, NSSelectorFromString("_isFeatureAvailableAndEnabled")), yes as Any),
                                 (class_getInstanceMethod(settings, NSSelectorFromString("recognitionLocaleIdentifiers")), languages as Any)] {
            if let method { method_setImplementation(method, imp_implementationWithBlock(answer)) }
        }
        // The keyboard holds it weakly.
        _ = keyboard.perform(NSSelectorFromString("setSuppressionPolicyDelegate:"), with: Unmanaged.passRetained(policy.init()).takeUnretainedValue())
        web.addGestureRecognizer(PencilExpected())
    }
    private func play(_ script: Script) async {
        sent = []
        inkTimes = []
        _ = try? await web?.evaluateJavaScript("window.sigmaTrace && (sigmaTrace.events = [], sigmaTrace.lifts = [], sigmaTrace.sends = [], true)")
        // Each step is due at its own time from the start, however late the one before was sent.
        let start = ContinuousClock.now
        var due = Duration.zero, lifted = 0
        if let times = script.outside {
            let every = Duration.milliseconds(script.every ?? 1500)
            Task {
                for change in 0..<times {
                    try? await Task.sleep(until: start + every * (change + 1), clock: .continuous)
                    if let url = note() { await Task.detached { Self.changeOutside(url, change) }.value }
                }
            }
        }
        for step in script.steps {
            try? await Task.sleep(until: start + due, clock: .continuous)
            send(step)
            sent.append(Date().timeIntervalSince1970 * 1000)
            due += .microseconds(Int((step.wait ?? 8) * 1000))
            if step.phase == "up" { lifted += 1 }
            if let stop = script.stop, lifted == stop, let kill = script.kill {
                try? await Task.sleep(for: .milliseconds(250))
                // Something the user does in between, such as renaming the note.
                if let before = script.before {
                    _ = try? await web?.evaluateJavaScript(before)
                    try? await Task.sleep(for: .milliseconds(script.pause ?? 1500))
                }
                try? Data("\(script.id) \(lifted)".utf8).write(to: URL(filePath: file! + ".done"))
                if kill == "app" { Darwin.kill(getpid(), SIGKILL) }
                web?.perform(NSSelectorFromString("_killWebContentProcess"))
                return
            }
        }
        try? await Task.sleep(for: .milliseconds(300))
        if let trace = try? await web?.evaluateJavaScript("JSON.stringify(window.sigmaTrace ?? null)") as? String,
           let sentJSON = try? JSONSerialization.data(withJSONObject: sent), let inkJSON = try? JSONSerialization.data(withJSONObject: inkTimes) {
            try? Data(("{\"sent\":" + String(decoding: sentJSON, as: UTF8.self) + ",\"app\":" + String(decoding: inkJSON, as: UTF8.self) + ",\"page\":" + trace + "}").utf8)
                .write(to: URL(filePath: file! + ".trace"))
        }
        try? Data("\(script.id)".utf8).write(to: URL(filePath: file! + ".done"))
    }
    /// Adds a paragraph to the file, coordinated like any other writer, without the app's own document.
    nonisolated private static func changeOutside(_ url: URL, _ change: Int) {
        var refused: NSError?
        NSFileCoordinator().coordinate(writingItemAt: url, options: .forMerging, error: &refused) { url in
            guard let data = try? Data(contentsOf: url), var doc = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  var content = doc["content"] as? [Any] else { return }
            content.append(["type": "paragraph", "id": "outside_\(change)", "children": [["type": "text", "text": "外の変更\(change)"]]])
            doc["content"] = content
            if let out = try? JSONSerialization.data(withJSONObject: doc) { try? out.write(to: url) }
        }
    }
    private func send(_ step: Step) {
        if step.phase == "tap" || step.phase.hasPrefix("squeeze-") {
            let pose = step.far == true ? nil : (location: CGPoint(x: step.x, y: step.y), azimuth: CGFloat(step.azimuth ?? 0.6))
            side?(step.phase == "tap" ? "tap" : "squeeze", step.system ?? "palette",
                  step.phase == "tap" ? nil : String(step.phase.dropFirst("squeeze-".count)), pose)
            return
        }
        guard let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first,
              let context = window.value(forKey: "_contextId") as? UInt32 else { return }
        // A hovering tip is in range without a touch.
        let touch = step.phase == "down" || step.phase == "move", near = step.phase == "hover", now = mach_absolute_time()
        // Range, touch, position and the values which are still estimates when the tip lands.
        let hand: UInt32 = step.phase == "move" ? 1<<2 | 1<<6 : 1<<1 | 1<<5
        let pen: UInt32 = near ? 1<<0 | 1<<2 : step.phase == "move" ? 1<<2 : step.phase == "down" ? 1<<1 | 1<<5 | 7<<28 : 1<<1 | 1<<5
        let outer = function("IOHIDEventCreateDigitizerEvent", in: kit, as: Digitizer.self)(
            nil, now, 3, 0, 0, hand, 0, 0, 0, 0, 0, 0, false, DarwinBoolean(touch), 0).takeRetainedValue()
        let set = function("IOHIDEventSetIntegerValue", in: kit, as: SetInteger.self)
        set(outer, 0xB0019, 1)
        // The system counts the force up to 500, turns the other way and leans from the vertical.
        let inner = function("IOHIDEventCreateDigitizerStylusEventWithPolarOrientation", in: kit, as: Stylus.self)(
            nil, now, 2, 2, pen, 0, step.x, step.y, near ? 0.2 : 0, touch ? (step.pressure ?? 0.4)*500 : 0, 0, 0,
            .pi/2 - (step.altitude ?? 1), .pi*2 - (step.azimuth ?? 0.6), DarwinBoolean(touch || near), false, touch ? 1<<17 : 0).takeRetainedValue()
        function("IOHIDEventAppendEvent", in: kit, as: Append.self)(outer, inner, 0)
        function("BKSHIDEventSetDigitizerInfo", in: board, as: Address.self)(outer, context, false, false, nil, 0, 0)
        UIApplication.shared.perform(NSSelectorFromString("_enqueueHIDEvent:"), with: outer)
    }
}

/// As the system does for a real pencil: the text which is written next is expected from it.
private final class PencilExpected: UIGestureRecognizer {
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        if touches.contains(where: { $0.type == .pencil }) { UITextInputContext.current().isPencilInputExpected = true }
        state = .failed
    }
}
#endif
