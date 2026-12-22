#if DEBUG && targetEnvironment(simulator)
import PencilKit

extension NotebookController {
    /// Exercise PencilKit serialization, coordinate conversion, WK messaging and persistence.
    /// Only run on the simulator with a separate, explicitly supplied test document.
    func replayTestStroke() {
        let given = ProcessInfo.processInfo.environment
        guard given["SIGMA_UI_FIXTURE"] ?? given["SIGMA_UI_OPEN"] != nil,
              !pencil.isHidden, pencil.bounds.width > 400 else { return }
        let samples = (0..<9).map { index -> PKStrokePoint in
            let t = CGFloat(index)
            let location = CGPoint(x: 150 + 26*t, y: 790 + 40*sin(t/2))
            return PKStrokePoint(location: location, timeOffset: Double(index)/60,
                size: CGSize(width: 3, height: 3), opacity: 1, force: 0.2 + t/16,
                azimuth: 1.4, altitude: 1.1)
        }
        let stroke = PKStroke(ink: PKInk(.pen, color: .blue),
            path: PKStrokePath(controlPoints: samples, creationDate: Date()))
        pencil.drawing = PKDrawing(strokes: [stroke])
        // Programmatic drawing assignment need not notify the delegate on every OS release.
        if !pencil.drawing.strokes.isEmpty { input.canvasViewDrawingDidChange(pencil) }
    }
}
#endif
