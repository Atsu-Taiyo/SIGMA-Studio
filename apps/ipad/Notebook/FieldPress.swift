import CoreGraphics
import Foundation

/// What was pressed last, kept apart from UIKit so that it can be checked without a finger or a pencil. It decides whether
/// a field which gets the focus was asked for, and whether with the keyboard or to be written in by hand.
struct FieldPress {
    /// A field may be made only after the press, such as that of a comment. What takes the focus later was not asked for.
    static let late: TimeInterval = 0.8
    /// A tip or a finger which goes no further has not written.
    static let still: CGFloat = 10

    private var start = CGPoint.zero
    private var pencil = false, moved = false
    private(set) var down = 0
    private var liftedAt = -Double.infinity

    mutating func began(at point: CGPoint, pencil: Bool) {
        if down == 0 { start = point; self.pencil = pencil; moved = false } else { moved = true }
        down += 1
    }
    mutating func went(to point: CGPoint) { if hypot(point.x-start.x, point.y-start.y) > Self.still { moved = true } }
    mutating func ended(at time: TimeInterval) {
        down = max(0, down-1)
        liftedAt = time
    }

    /// The keyboard is wanted for what has been pressed: with the pencil after a tap, but not while it writes.
    var wantsKeyboard: Bool { down == 0 && (!pencil || !moved) }
    /// What gets the focus now was opened by the last press.
    func opens(at time: TimeInterval) -> Bool { down > 0 || time-liftedAt <= Self.late }
}
