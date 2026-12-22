import CoreGraphics
import Foundation

@main
enum PencilTraceTest {
    static func trace(_ path: [CGPoint], rest: TimeInterval = 0) -> (PencilTrace, TimeInterval) {
        var trace = PencilTrace(), time = 10.0
        trace.began(path[0], at: time)
        for point in path.dropFirst() { time += 0.01; trace.moved(point, at: time) }
        return (trace, time+rest)
    }
    static func main() {
        let line = (0...30).map { CGPoint(x: Double($0)*6, y: 100+sin(Double($0)/4)*3) }
        let bend = (0...30).map { CGPoint(x: Double($0)*6, y: 100+sin(Double($0)/10)*50) }
        let loop = (0...40).map { CGPoint(x: 100+40*cos(Double($0)/6), y: 100+40*sin(Double($0)/6)) }

        var (quick, now) = trace(line)
        precondition(!quick.straighten(marker: false, at: now), "a stroke without a rest stays free")
        precondition(!quick.straighten(marker: false, at: now+0.4))
        precondition(quick.straighten(marker: false, at: now+0.46), "a rest straightens a line")
        precondition(!quick.straighten(marker: false, at: now+0.6), "only once")

        var (curve, later) = trace(bend, rest: 0.5)
        precondition(!curve.straighten(marker: false, at: later), "a bent pen stroke stays a letter")
        precondition(curve.straighten(marker: true, at: later), "a marker along text becomes straight")
        var (circle, after) = trace(loop, rest: 0.5)
        precondition(!circle.straighten(marker: true, at: after))

        // Shaking a little is still a rest.
        var (shaky, start) = trace(line)
        for i in 0..<50 { shaky.moved(CGPoint(x: 180+Double(i%2), y: 100), at: start+Double(i)*0.01) }
        precondition(shaky.straighten(marker: false, at: start+0.5))

        var hand = PencilTrace()
        precondition(hand.fingersWork(at: 1), "fingers move the page before the pencil arrives")
        hand.began(.zero, at: 2)
        precondition(!hand.fingersWork(at: 2.5), "a palm does nothing while the pencil writes")
        hand.ended(at: 3)
        precondition(!hand.fingersWork(at: 3.2) && hand.fingersWork(at: 3.36), "and shortly after")
        print("PencilTrace OK")
    }
}
