import XCTest

/// Several fingers at once. XCTest offers them only for elements it can measure, which the inside of a
/// web page is not, so this sends the same event records that XCTest makes for itself.
enum Fingers {
    typealias Step = (point: CGPoint, time: TimeInterval)

    static func play(_ fingers: [[Step]]) throws {
        guard let pathClass = NSClassFromString("XCPointerEventPath") as? NSObject.Type,
              let recordClass = NSClassFromString("XCSynthesizedEventRecord") as? NSObject.Type
        else { throw XCTSkip("This Xcode has no event records") }
        typealias At = @convention(c) (AnyObject, Selector, CGPoint, Double) -> Unmanaged<AnyObject>?
        typealias Move = @convention(c) (AnyObject, Selector, CGPoint, Double) -> Void
        typealias Lift = @convention(c) (AnyObject, Selector, Double) -> Void
        typealias Named = @convention(c) (AnyObject, Selector, NSString, Int) -> Unmanaged<AnyObject>?
        typealias Send = @convention(c) (AnyObject, Selector, UnsafeMutablePointer<NSError?>?) -> Bool
        func call<T>(_ object: AnyObject, _ name: String, _ type: T.Type) -> (T, Selector) {
            let selector = NSSelectorFromString(name)
            return (unsafeBitCast((object as! NSObject).method(for: selector), to: type), selector)
        }
        func allocate(_ type: NSObject.Type) -> AnyObject {
            (type as AnyObject).perform(NSSelectorFromString("alloc"))!.takeUnretainedValue()
        }
        let empty = allocate(recordClass)
        let (named, namedSelector) = call(empty, "initWithName:interfaceOrientation:", Named.self)
        let record = named(empty, namedSelector, "fingers", UIInterfaceOrientation.portrait.rawValue)!.takeUnretainedValue()
        for steps in fingers {
            let blank = allocate(pathClass)
            let (at, atSelector) = call(blank, "initForTouchAtPoint:offset:", At.self)
            let path = at(blank, atSelector, steps[0].point, steps[0].time)!.takeUnretainedValue()
            let (move, moveSelector) = call(path, "moveToPoint:atOffset:", Move.self)
            for step in steps.dropFirst() { move(path, moveSelector, step.point, step.time) }
            let (lift, liftSelector) = call(path, "liftUpAtOffset:", Lift.self)
            lift(path, liftSelector, steps.last!.time+0.02)
            _ = record.perform(NSSelectorFromString("addPointerEventPath:"), with: path)
        }
        let (send, sendSelector) = call(record, "synthesizeWithError:", Send.self)
        var error: NSError?
        guard send(record, sendSelector, &error) else { throw error ?? NSError(domain: "Fingers", code: 1) }
    }
    static func tap(_ count: Int, near p: CGPoint) throws {
        try play((0..<count).map { i in
            let point = CGPoint(x: p.x+CGFloat(i)*70, y: p.y+CGFloat(i%2)*30)
            return [(point, 0), (point, 0.06)]
        })
    }
    /// One finger along each line in turn. `rest` keeps it still at the end before it lifts.
    static func write(_ lines: [[CGPoint]], rest: TimeInterval = 0) throws {
        for points in lines {
            var steps = [Step]()
            for (i, p) in points.enumerated() {
                guard i > 0 else { steps.append((p, 0)); continue }
                let last = points[i-1], parts = max(1, Int(hypot(p.x-last.x, p.y-last.y)/5))
                for part in 1...parts {
                    let t = CGFloat(part)/CGFloat(parts)
                    steps.append((CGPoint(x: last.x+(p.x-last.x)*t, y: last.y+(p.y-last.y)*t), steps.last!.time+0.009))
                }
            }
            if rest > 0 { steps.append((points.last!, steps.last!.time+rest)) }
            try play([steps])
        }
    }
    static func slide(_ paths: [(from: CGPoint, to: CGPoint)], for duration: TimeInterval = 0.6) throws {
        try play(paths.map { path in
            (0...30).map { i in
                let t = CGFloat(i)/30
                return (CGPoint(x: path.from.x+(path.to.x-path.from.x)*t, y: path.from.y+(path.to.y-path.from.y)*t), Double(t)*duration)
            }
        })
    }
}
