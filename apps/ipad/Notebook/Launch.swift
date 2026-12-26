import UIKit
import WebKit

/// Remains usable when the web process has not drawn its first screen yet. The page shows the logo by itself, on the ground
/// of the launch screen: words come only when it takes long, or when the page does not come.
@MainActor
final class NotebookLaunch {
    /// The first page of a cold start is the only one with ∀.
    private static var started = false
    private var usingFile = false
    private var navigation: WKNavigation?
    private var timer: Task<Void, Never>?
    private let screen = UIView()
    private let label = UILabel()
    private let retry = UIButton(type: .system)
    /// The words stand where the page has its own, under the logo. Without a page they stand in the middle.
    private var low: NSLayoutConstraint?
    private var complete = false

    func isEntry(_ url: URL?) -> Bool {
        WebResources.bundled.isEntry(url, usingFile: usingFile)
    }

    func start(in owner: NotebookController) {
        let view = owner.view!, stack = UIStackView(arrangedSubviews: [label, retry])
        view.backgroundColor = .systemBackground
        label.textAlignment = .center
        label.numberOfLines = 0
        label.font = .preferredFont(forTextStyle: .body)
        label.adjustsFontForContentSizeCategory = true
        retry.setTitle("再読み込み", for: .normal)
        retry.tintColor = .label
        retry.addAction(UIAction { [weak self, weak owner] _ in
            guard let self, let owner else { return }
            if owner.ready {
                self.answered()
                owner.library.handle(["operation":"local"], in: owner)
                self.scheduleTimeout(in: owner)
            } else {
                self.load(in: owner, file: false)
            }
        }, for: .touchUpInside)
        stack.axis = .vertical
        stack.spacing = 12
        stack.alignment = .center
        [screen, stack].forEach { $0.translatesAutoresizingMaskIntoConstraints = false }
        screen.addSubview(stack)
        view.addSubview(screen)
        let middle = stack.centerYAnchor.constraint(equalTo: screen.centerYAnchor)
        middle.priority = .defaultHigh
        low = stack.topAnchor.constraint(equalTo: screen.centerYAnchor, constant: 182)
        NSLayoutConstraint.activate([
            screen.topAnchor.constraint(equalTo: owner.stage.topAnchor),
            screen.bottomAnchor.constraint(equalTo: owner.stage.bottomAnchor),
            screen.leadingAnchor.constraint(equalTo: owner.stage.leadingAnchor),
            screen.trailingAnchor.constraint(equalTo: owner.stage.trailingAnchor),
            stack.centerXAnchor.constraint(equalTo: screen.centerXAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualTo: screen.layoutMarginsGuide.widthAnchor),
            middle,
            retry.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
        ])
        load(in: owner, file: false)
    }

    private func say(_ words: String, failed: Bool) {
        label.text = words
        retry.isHidden = !failed
        low?.isActive = !failed
        screen.backgroundColor = failed ? .systemBackground : .clear
        screen.isHidden = false
    }

    private func load(in owner: NotebookController, file: Bool) {
        timer?.cancel()
        complete = false
        owner.ready = false
        usingFile = file
        screen.isHidden = true
        navigation = nil
        owner.web.stopLoading()
        let assets = WebResources.bundled, page = Self.started ? WebResources.again : WebResources.entry
        Self.started = true
        if file {
            guard let url = assets.file(for: page) else { showFailure("L1"); return }
            navigation = owner.web.loadFileURL(url, allowingReadAccessTo: assets.directory)
        } else {
            navigation = owner.web.load(URLRequest(url: page, cachePolicy: .reloadIgnoringLocalCacheData))
        }
        scheduleTimeout(in: owner)
    }

    private func scheduleTimeout(in owner: NotebookController) {
        timer?.cancel()
        timer = Task { [weak self, weak owner] in
            // As long as the splash of the page may take by itself (`SPLASH_MAX_VISIBLE_MS`).
            try? await Task.sleep(for: .seconds(3.5))
            guard !Task.isCancelled else { return }
            if let self, let owner, !self.complete, !owner.ready { self.say("sigma note を開いています", failed: false) }
            var waited = 3.5
            while waited < 15 {
                try? await Task.sleep(for: .seconds(0.5))
                guard !Task.isCancelled, let self, let owner, !self.complete else { return }
                // A file the app was started with takes as long as it takes. The page shows how far it is, and can be told to stop.
                let importing = owner.ready && (owner.arriving != nil || owner.importer.isRunning)
                waited = importing ? 0 : waited + 0.5
            }
            guard let self, let owner else { return }
            if owner.ready {
                self.showFailure("L3")
            } else {
                self.failed(self.navigation, in: owner)
            }
        }
    }

    func failed(_ navigation: WKNavigation?, in owner: NotebookController) {
        guard !complete, !owner.ready, navigation === self.navigation else { return }
        if usingFile { showFailure("L2") }
        else { load(in: owner, file: true) }
    }

    func terminated(in owner: NotebookController) {
        owner.ready = false
        if !complete && usingFile { showFailure("L4"); return }
        load(in: owner, file: !complete || usingFile)
    }

    private func showFailure(_ stage: String) {
        timer?.cancel()
        say("画面を開けませんでした（\(stage)）", failed: true)
    }

    /// The page runs. It says by itself what it waits for.
    func answered() { screen.isHidden = true }

    func finish() {
        complete = true
        navigation = nil
        timer?.cancel()
        screen.isHidden = true
    }
}
