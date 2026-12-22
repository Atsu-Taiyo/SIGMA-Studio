import Foundation

/// Whether the pencil is on the glass, kept apart from UIKit so that it can be checked without a pencil.
struct PencilTrace {
    static let palm: TimeInterval = 0.35

    private var touches = 0
    private var liftedAt = -Double.infinity

    var isDown: Bool { touches > 0 }
    /// A finger or a palm moves nothing while the pencil writes and shortly after it leaves the glass.
    func fingersWork(at time: TimeInterval) -> Bool { !isDown && time - liftedAt >= Self.palm }

    mutating func began() { touches += 1 }
    mutating func ended(at time: TimeInterval) {
        touches = max(0, touches-1)
        liftedAt = time
    }
}
