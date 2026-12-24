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
    /// The pencil touches the glass. A hand which rests there meanwhile presses nothing.
    private var tip = false
    private var last = -Double.infinity

    mutating func began(at point: CGPoint, pencil: Bool, time: TimeInterval) {
        guard !tip else { return }
        start = point; self.pencil = pencil; tip = pencil; moved = false
        last = time
    }
    mutating func went(to point: CGPoint, pencil: Bool) {
        if pencil == self.pencil, hypot(point.x-start.x, point.y-start.y) > Self.still { moved = true }
    }
    mutating func ended(pencil: Bool, time: TimeInterval) {
        if pencil { tip = false }
        if !tip { last = time }
    }

    /// The keyboard is wanted for what has been pressed: with the pencil after a tap, but not while it writes.
    var wantsKeyboard: Bool { !tip && (!pencil || !moved) }
    /// What gets the focus now was opened by the last press.
    func opens(at time: TimeInterval) -> Bool { time-last <= Self.late }
}
