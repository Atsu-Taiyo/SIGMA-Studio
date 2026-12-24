import CoreGraphics
import Foundation

@main
enum FieldPressTest {
    static func main() {
        var press = FieldPress()
        precondition(!press.opens(at: 0), "nothing was pressed: a note which opens by itself brings no keyboard")

        press.began(at: CGPoint(x: 100, y: 100), pencil: true)
        precondition(!press.wantsKeyboard && press.opens(at: 1))
        press.went(to: CGPoint(x: 104, y: 103)); press.ended(at: 1)
        precondition(press.wantsKeyboard, "a tap of the pencil wants the keyboard")
        precondition(press.opens(at: 1.5), "the field of a comment is made a moment after the press")
        precondition(!press.opens(at: 3), "what takes the focus much later was not asked for")

        press.began(at: CGPoint(x: 100, y: 100), pencil: true)
        press.went(to: CGPoint(x: 140, y: 100)); press.went(to: CGPoint(x: 101, y: 100)); press.ended(at: 4)
        precondition(!press.wantsKeyboard, "a letter written into a field is left to Scribble")

        press.began(at: CGPoint(x: 100, y: 100), pencil: false); press.ended(at: 5)
        precondition(press.wantsKeyboard, "a finger after the pencil wants the keyboard")
        press.began(at: CGPoint(x: 100, y: 100), pencil: false)
        press.went(to: CGPoint(x: 300, y: 300)); press.ended(at: 6)
        precondition(press.wantsKeyboard, "a finger never writes by hand")
        print("FieldPress OK")
    }
}
