import XCTest

/// A stroke which rests at its end becomes the shape it was meant to be. Use a simulator without other notes.
@MainActor
final class ShapeTests: UXMeasure {
    func newNote() {
        start()
        makeNote()
        XCTAssertTrue(control("ペン").waitForExistence(timeout: 20))
        sleep(2)
        if control("ペン").value as? String != "1" { tap("ペン") }
    }
    /// Straight sides with round corners, as a hand draws them. A closed way begins and ends at its second corner.
    func rounded(_ corners: [CGPoint], closed: Bool, radius r: CGFloat = 16) -> [CGPoint] {
        let all = closed ? corners + [corners[0], corners[1]] : corners
        var way = closed ? [CGPoint]() : [corners[0]]
        for k in 1..<all.count-1 {
            let a = all[k-1], b = all[k], d = all[k+1], ab = hypot(b.x-a.x, b.y-a.y), bd = hypot(d.x-b.x, d.y-b.y)
            let p = CGPoint(x: b.x+(a.x-b.x)*r/ab, y: b.y+(a.y-b.y)*r/ab), q = CGPoint(x: b.x+(d.x-b.x)*r/bd, y: b.y+(d.y-b.y)*r/bd)
            for i in 0...8 {
                let t = CGFloat(i)/8
                way.append(CGPoint(x: (1-t)*(1-t)*p.x+2*(1-t)*t*b.x+t*t*q.x, y: (1-t)*(1-t)*p.y+2*(1-t)*t*b.y+t*t*q.y))
            }
        }
        way.append(closed ? way[0] : corners.last!)
        return way
    }
    func undo() {
        tap("取り消す")
        sleep(1)
    }
    func around(_ p: CGPoint, _ half: CGFloat = 2.5) -> CGRect { CGRect(x: p.x-half, y: p.y-half, width: half*2, height: half*2) }
    /// The shape has a sharp corner at `corner`, where the round corner of the hand does not reach.
    func check(_ name: String, _ way: [CGPoint], corner: CGPoint, all: CGRect) {
        pencil([way], rest: 1.0)
        sleep(1)
        shot("shape-\(name)")
        XCTAssertGreaterThan(ink(around(corner)), 0, "\(name): the corner is sharp")
        undo()
        shot("shape-\(name)-undone")
        XCTAssertEqual(ink(around(corner)), 0, "\(name): one undo brings the round hand-drawn corner back")
        XCTAssertGreaterThan(ink(all), 300, "\(name): the hand-drawn stroke is there")
        undo()
        XCTAssertEqual(ink(all), 0, "\(name): a second undo takes it away")
    }

    func testRestingMakesShapesAndUndoBringsTheHandBack() {
        newNote()
        check("square", rounded([CGPoint(x: 160, y: 420), CGPoint(x: 360, y: 420), CGPoint(x: 360, y: 560), CGPoint(x: 160, y: 560)], closed: true),
              corner: CGPoint(x: 360, y: 560), all: CGRect(x: 140, y: 400, width: 240, height: 180))
        check("triangle", rounded([CGPoint(x: 250, y: 620), CGPoint(x: 340, y: 760), CGPoint(x: 160, y: 760)], closed: true),
              corner: CGPoint(x: 160, y: 760), all: CGRect(x: 140, y: 600, width: 220, height: 180))
        check("polyline", rounded([CGPoint(x: 400, y: 640), CGPoint(x: 460, y: 760), CGPoint(x: 520, y: 640)], closed: false),
              corner: CGPoint(x: 460, y: 760), all: CGRect(x: 380, y: 620, width: 160, height: 160))
        // A circle with a bump at its top: the circle does not reach where the bump was.
        let ring = (0...52).map { i -> CGPoint in
            let t = -CGFloat.pi/2 + CGFloat(i)/48 * 2 * .pi, d = atan2(sin(t + .pi/2), cos(t + .pi/2)), bump = 12*exp(-d*d/0.04)
            return CGPoint(x: 460 + (80+bump)*cos(t), y: 500 + (80+bump)*sin(t))
        }
        pencil([ring], rest: 1.0)
        sleep(1)
        shot("shape-circle")
        let bump = CGRect(x: 455, y: 404, width: 10, height: 6), side = CGRect(x: 535, y: 490, width: 10, height: 20)
        XCTAssertEqual(ink(bump), 0, "circle: nothing is left of the bump")
        XCTAssertGreaterThan(ink(side), 0, "circle: the round line is there")
        undo()
        XCTAssertGreaterThan(ink(bump), 0, "circle: one undo brings the bump back")
        undo()
        XCTAssertEqual(ink(CGRect(x: 360, y: 396, width: 200, height: 200)), 0)
        // A line, as before.
        pencil([[CGPoint(x: 160, y: 700), CGPoint(x: 360, y: 704)]], rest: 0.8)
        sleep(1)
        XCTAssertEqual(ink(CGRect(x: 300, y: 704, width: 50, height: 6)), 0, "the line is level")
        XCTAssertGreaterThan(ink(CGRect(x: 170, y: 696, width: 180, height: 8)), 300)
    }

    func testMovingOnChangesTheSize() {
        newNote()
        // The way begins and ends next to its corner at the upper left, 16 below it. Twice as far from the middle is (90, 402).
        pencil([rounded([CGPoint(x: 160, y: 520), CGPoint(x: 160, y: 420), CGPoint(x: 300, y: 420), CGPoint(x: 300, y: 520)], closed: true)],
               rest: 1.0, then: [CGPoint(x: 125, y: 419), CGPoint(x: 90, y: 402)])
        sleep(1)
        shot("shape-grown")
        XCTAssertGreaterThan(ink(CGRect(x: 150, y: 366, width: 160, height: 8)), 150, "the top side moved up with the pencil")
        XCTAssertEqual(ink(CGRect(x: 190, y: 412, width: 80, height: 16)), 0, "nothing stays where the top side was")
        // A line takes its end to the pencil.
        pencil([[CGPoint(x: 160, y: 700), CGPoint(x: 360, y: 702)]], rest: 1.0, then: [CGPoint(x: 460, y: 703)])
        sleep(1)
        XCTAssertGreaterThan(ink(CGRect(x: 380, y: 695, width: 70, height: 10)), 100, "the line reaches the pencil")
        shot("shape-line-grown")
    }
}
