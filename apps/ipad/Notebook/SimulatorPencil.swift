#if DEBUG && targetEnvironment(simulator)
import UIKit
import WebKit

/// Real pencil touches in the simulator, which has no pencil of its own. They reach the page the way those of an
/// Apple Pencil do, with pressure, tilt and direction. A test names a file on the Mac; each new content is played once.
/// {"id":1,"steps":[{"phase":"down","x":200,"y":300,"pressure":0.5,"altitude":1,"azimuth":0.6,"wait":16}, …]}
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
    struct Script: Decodable { var id: Int; var steps: [Step] }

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
      }, true);
      window.addEventListener("sigma-writing", e => trace.events.push({ type: e.detail ? "writing" : "lifted", at: now() }), true);
      window.addEventListener("sigma-arc-shown", e => trace.events.push({ type: "arc", at: now(), sent: e.detail.sent, shown: e.detail.shown }), true);
    })();
    """

    func listen(to web: WKWebView) {
        guard let file, timer == nil else { return }
        self.web = web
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
    private func play(_ script: Script) async {
        sent = []
        _ = try? await web?.evaluateJavaScript("window.sigmaTrace && (sigmaTrace.events = [], true)")
        // Each step is due at its own time from the start, however late the one before was sent.
        let start = ContinuousClock.now
        var due = Duration.zero
        for step in script.steps {
            try? await Task.sleep(until: start + due, clock: .continuous)
            send(step)
            sent.append(Date().timeIntervalSince1970 * 1000)
            due += .microseconds(Int((step.wait ?? 8) * 1000))
        }
        try? await Task.sleep(for: .milliseconds(300))
        if let trace = try? await web?.evaluateJavaScript("JSON.stringify(window.sigmaTrace ?? null)") as? String,
           let sentJSON = try? JSONSerialization.data(withJSONObject: sent) {
            try? Data(("{\"sent\":" + String(decoding: sentJSON, as: UTF8.self) + ",\"page\":" + trace + "}").utf8)
                .write(to: URL(filePath: file! + ".trace"))
        }
        try? Data("\(script.id)".utf8).write(to: URL(filePath: file! + ".done"))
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
#endif
