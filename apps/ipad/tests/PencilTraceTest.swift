import Foundation

@main
enum PencilTraceTest {
    static func main() {
        var hand = PencilTrace()
        precondition(hand.fingersWork(at: 1), "fingers move the page before the pencil arrives")
        hand.began()
        precondition(!hand.fingersWork(at: 2.5), "a palm does nothing while the pencil writes")
        hand.ended(at: 3)
        precondition(!hand.fingersWork(at: 3.2) && hand.fingersWork(at: 3.36), "and shortly after")
        print("PencilTrace OK")
    }
}
