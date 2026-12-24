import CoreGraphics
import Foundation

@main
enum FieldPressTest {
    static func main() {
        let here = CGPoint(x: 100, y: 100), near = CGPoint(x: 104, y: 103), far = CGPoint(x: 140, y: 100)
        var press = FieldPress()
        precondition(!press.opens(at: 0), "nothing was pressed: a note which opens by itself brings no keyboard")

        press.began(at: here, pencil: true, time: 1)
        precondition(!press.wantsKeyboard && press.opens(at: 1))
        press.went(to: near, pencil: true); press.ended(pencil: true, time: 1.1)
        precondition(press.wantsKeyboard, "a tap of the pencil wants the keyboard")
        precondition(press.opens(at: 1.6), "a new box is made a moment after the press")
        precondition(!press.opens(at: 3), "what takes the focus much later was not asked for")

        press.began(at: here, pencil: true, time: 4)
        press.went(to: far, pencil: true); press.went(to: here, pencil: true); press.ended(pencil: true, time: 4.2)
        precondition(!press.wantsKeyboard, "a letter written into a field is left to Scribble")

        press.began(at: here, pencil: false, time: 5); press.ended(pencil: false, time: 5.1)
        precondition(press.wantsKeyboard, "a finger after the pencil wants the keyboard")
        press.began(at: here, pencil: false, time: 6)
        press.went(to: far, pencil: false); press.ended(pencil: false, time: 6.1)
        precondition(press.wantsKeyboard, "a finger never writes by hand")

        press.began(at: far, pencil: false, time: 7)
        press.began(at: here, pencil: true, time: 9)
        press.went(to: CGPoint(x: 200, y: 200), pencil: false); press.ended(pencil: true, time: 9.1)
        precondition(press.wantsKeyboard && press.opens(at: 9.3), "a tap of the pencil while the hand rests on the glass")
        print("FieldPress OK")
    }
}
