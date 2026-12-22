import UIKit
import WebKit

/// The keyboard the field of a formula opens with: the one of English, because a formula is written with its letters.
/// The person can go to another keyboard as anywhere, and text keeps the one it had.
///
/// The system asks the view with the focus for its `textInputMode`. Inside a page this is a view of WebKit, so that
/// one view gets a class of its own which answers. Without a keyboard of English everything stays as it is.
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

    func attach(to web: WKWebView) {
        guard field == nil,
              let view = web.scrollView.subviews.first(where: { NSStringFromClass(type(of: $0)).hasPrefix("WKContent") }),
              let answering = Self.answering(object_getClass(view)) else { return }
        object_setClass(view, answering)
        field = view
        Self.keyboards.setObject(self, forKey: view)
        NotificationCenter.default.addObserver(self, selector: #selector(changed),
              name: UITextInputMode.currentInputModeDidChangeNotification, object: nil)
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
        objc_registerClassPair(made)
        return made
    }
}
