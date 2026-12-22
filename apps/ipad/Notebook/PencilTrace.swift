import CoreGraphics
import Foundation

/// What the pencil is doing, kept apart from UIKit so that it can be checked without a pencil.
struct PencilTrace {
    /// The web tools use the same numbers (`straight-stroke.ts`, `use-ink-gestures.ts`).
    static let hold: TimeInterval = 0.45
    static let still: CGFloat = 3
    static let palm: TimeInterval = 0.35

    private(set) var points = [CGPoint]()
    private(set) var touches = 0
    private(set) var straight = false
    private var restingAt = CGPoint.zero
    private var restingSince: TimeInterval = 0
    private var liftedAt = -Double.infinity

    var isDown: Bool { touches > 0 }
    /// A finger or a palm moves nothing while the pencil writes and shortly after it leaves the glass.
    func fingersWork(at time: TimeInterval) -> Bool { !isDown && time - liftedAt >= Self.palm }

    mutating func began(_ point: CGPoint, at time: TimeInterval) {
        touches += 1
        guard touches == 1 else { return }
        points = [point]
        straight = false
        restingAt = point
        restingSince = time
    }
    mutating func moved(_ point: CGPoint, at time: TimeInterval) {
        guard isDown else { return }
        points.append(point)
        if hypot(point.x-restingAt.x, point.y-restingAt.y) > Self.still {
            restingAt = point
            restingSince = time
        }
    }
    mutating func ended(at time: TimeInterval) {
        touches = max(0, touches-1)
        liftedAt = time
    }

    /// A letter that ends with a rest stays a letter. A marker may bend more, as it is drawn along text.
    func canStraighten(marker: Bool) -> Bool {
        guard let a = points.first, let b = points.last else { return false }
        // The trembling of a resting hand is not part of the way.
        var length: CGFloat = 0, last = a
        for p in points where hypot(p.x-last.x, p.y-last.y) >= Self.still {
            length += hypot(p.x-last.x, p.y-last.y)
            last = p
        }
        length += hypot(b.x-last.x, b.y-last.y)
        let direct = hypot(b.x-a.x, b.y-a.y)
        return direct >= 24 && direct/length > (marker ? 0.6 : 0.92)
    }
    /// True once, when the pencil has rested long enough at the end of a stroke.
    mutating func straighten(marker: Bool, at time: TimeInterval) -> Bool {
        guard isDown, !straight, time-restingSince >= Self.hold, canStraighten(marker: marker) else { return false }
        straight = true
        return true
    }
}
