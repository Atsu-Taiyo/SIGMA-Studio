import UIKit
import WebKit

/// The keyboard of every field of the page: it comes up with the first press of a field, whichever way that gets the focus.
///
/// With Scribble on, the system expects the pencil to write by hand: after the pencil it shows its small toolbar in the place
/// of the keyboard, also for a finger. A tap says that the keyboard is wanted (`UITextInputContext`). What is written into a
/// field by hand still becomes text.
///
/// WebKit brings the keyboard only for a field which gets the focus while the page handles the press. A field may be made a
/// moment later, as a new box on the paper is, so what gets the focus right after a press counts as pressed (`FieldPress`).
/// With a keyboard attached WebKit does not ask for this: a simulator, which has that of the Mac, hides a mistake here.
///
/// The field of a formula opens with the keyboard of English, because a formula is written with its letters. The person can go
/// to another keyboard as anywhere, and text keeps the one it had. The system asks the view with the focus for its
/// `textInputMode`. Without a keyboard of English everything stays as it is.
///
/// Inside a page the view with the focus is one of WebKit. It gets a class of its own which answers for this.
@MainActor
final class FieldKeyboard: NSObject {
    private weak var field: UIView?
    private var formula = false
    /// What is answered until the person takes another keyboard, and when this began. The system announces the change
    /// to this one as well, while it opens it.
    private var opening: UITextInputMode?
    private var opened: CFTimeInterval = 0
    /// The keyboard text had last.
    private var text: UITextInputMode?
    private var press = FieldPress()
    private let watch = PressWatch()
    private var up = false

    func attach(to web: WKWebView) {
        guard field == nil,
              let view = web.scrollView.subviews.first(where: { NSStringFromClass(type(of: $0)).hasPrefix("WKContent") }),
              let answering = Self.answering(object_getClass(view)) else { return }
        object_setClass(view, answering)
        field = view
        Self.keyboards.setObject(self, forKey: view)
        watch.cancelsTouchesInView = false
        watch.delaysTouchesEnded = false
        watch.delegate = self
        watch.changed = { [weak self] in self?.pressed($0, $1) }
        web.addGestureRecognizer(watch)
        for (name, up) in [(UIResponder.keyboardDidShowNotification, true), (UIResponder.keyboardDidHideNotification, false)] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.up = up } }
        }
        NotificationCenter.default.addObserver(self, selector: #selector(changed),
              name: UITextInputMode.currentInputModeDidChangeNotification, object: nil)
    }

    private func pressed(_ phase: UITouch.Phase, _ touch: UITouch) {
        let point = touch.location(in: nil), pencil = touch.type == .pencil, now = CACurrentMediaTime()
        switch phase {
        case .began:
            press.began(at: point, pencil: pencil, time: now)
            // A keyboard which is up stays. Going away at the touch of the pencil it would move the page under the tip, and
            // what was pressed there would hear nothing.
            guard up, pencil else { return }
            UITextInputContext.current()?.isPencilInputExpected = false
            DispatchQueue.main.async { UITextInputContext.current()?.isPencilInputExpected = false }
        case .moved: press.went(to: point, pencil: pencil)
        default:
            press.ended(pencil: pencil, time: now)
            expectKeyboard()
            // Scribble looks at the tap as well, and says a little later that it was the pencil.
            for wait in [0.15, 0.5] { DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self] in self?.expectKeyboard() } }
        }
    }
    private func expectKeyboard() {
        guard press.wantsKeyboard, let context = UITextInputContext.current(), context.isPencilInputExpected,
              field?.interactions.contains(where: { ($0 as? __UIIndirectScribbleInteraction)?.isHandlingWriting == true }) != true else { return }
        context.isPencilInputExpected = false
    }
    /// A field has got the focus. Whether it was opened by a press.
    private func focused() -> Bool {
        guard press.opens(at: CACurrentMediaTime()) else { return false }
        expectKeyboard()
        return true
    }

    /// The page has given the focus to a formula, or to something else.
    func focus(formula: Bool) {
        guard let field, formula || self.formula else { return }
        self.formula = formula
        opened = CACurrentMediaTime()
        opening = formula ? UITextInputMode.activeInputModes.first { $0.primaryLanguage?.hasPrefix("en") == true } : text
        if opening != nil { field.reloadInputViews() }
    }

    @objc private func changed() {
        guard CACurrentMediaTime() - opened > 0.5 else { return }
        opening = nil
        // Asked once more, so that the keyboard taken for text is known.
        _ = field?.textInputMode
    }

    private func answer(_ system: UITextInputMode?) -> UITextInputMode? {
        if let opening { return opening }
        if !formula, let system { text = system }
        return system
    }

    private static let keyboards = NSMapTable<UIView, FieldKeyboard>.weakToWeakObjects()

    private static func answering(_ original: AnyClass?) -> AnyClass? {
        guard let original else { return nil }
        let name = "SigmaField_" + NSStringFromClass(original)
        if let made = NSClassFromString(name) { return made }
        let selector = #selector(getter: UIResponder.textInputMode)
        guard let inherited = class_getInstanceMethod(original, selector),
              let made = objc_allocateClassPair(original, name, 0) else { return nil }
        typealias Getter = @convention(c) (UIView, Selector) -> UITextInputMode?
        let system = unsafeBitCast(method_getImplementation(inherited), to: Getter.self)
        let answer: @convention(block) (UIView) -> UITextInputMode? = { view in
            MainActor.assumeIsolated {
                let mode = system(view, selector)
                return keyboards.object(forKey: view)?.answer(mode) ?? mode
            }
        }
        class_addMethod(made, selector, imp_implementationWithBlock(answer), method_getTypeEncoding(inherited))
        bringUp(made, original)
        objc_registerClassPair(made)
        return made
    }

    /// `userIsInteracting` is true as well for what a press has opened a moment ago. A WebKit without this method is left as it is.
    private static func bringUp(_ made: AnyClass, _ original: AnyClass) {
        let selector = NSSelectorFromString("_elementDidFocus:userIsInteracting:blurPreviousNode:activityStateChanges:userObject:")
        guard let inherited = class_getInstanceMethod(original, selector) else { return }
        typealias Focus = @convention(c) (UIView, Selector, UnsafeRawPointer, Bool, Bool, UInt, AnyObject?) -> Void
        let system = unsafeBitCast(method_getImplementation(inherited), to: Focus.self)
        let focus: @convention(block) (UIView, UnsafeRawPointer, Bool, Bool, UInt, AnyObject?) -> Void = { view, element, interacting, blur, changes, object in
            let opened = MainActor.assumeIsolated { keyboards.object(forKey: view)?.focused() ?? false }
            system(view, selector, element, interacting || opened, blur, changes, object)
        }
        class_addMethod(made, selector, imp_implementationWithBlock(focus), method_getTypeEncoding(inherited))
    }
}

extension FieldKeyboard: UIGestureRecognizerDelegate {
    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}

/// Hears of every touch and takes none.
private final class PressWatch: UIGestureRecognizer {
    var changed: ((UITouch.Phase, UITouch) -> Void)?
    private func tell(_ phase: UITouch.Phase, _ touches: Set<UITouch>) { for touch in touches { changed?(phase, touch) } }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { tell(.began, touches) }
    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) { tell(.moved, touches) }
    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { tell(.ended, touches); rest(event) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { tell(.cancelled, touches); rest(event) }
    private func rest(_ event: UIEvent) {
        if event.touches(for: self)?.allSatisfy({ $0.phase == .ended || $0.phase == .cancelled }) != false { state = .failed }
    }
}
