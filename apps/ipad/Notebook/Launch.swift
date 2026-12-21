import UIKit
import WebKit

/// Remains usable when the web process has not drawn its first screen yet.
@MainActor
final class NotebookLaunch {
    private var usingFile = false
    private var navigation: WKNavigation?
    private var timer: Task<Void, Never>?
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let label = UILabel()
    private let retry = UIButton(type: .system)
    private let stack = UIStackView()
    private var complete = false

    func isEntry(_ url: URL?) -> Bool {
        WebResources.bundled.isEntry(url, usingFile: usingFile)
    }

    func start(in owner: NotebookController) {
        let view = owner.view!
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
                self.showProgress()
                owner.library.handle(["operation":"local"], in: owner)
                self.scheduleTimeout(in: owner)
            } else {
                self.load(in: owner, file: false)
            }
        }, for: .touchUpInside)
        stack.axis = .vertical
        stack.spacing = 12
        stack.alignment = .center
        stack.translatesAutoresizingMaskIntoConstraints = false
        [spinner, label, retry].forEach(stack.addArrangedSubview)
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualTo: view.layoutMarginsGuide.widthAnchor),
            retry.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
        ])
        load(in: owner, file: false)
    }

    private func showProgress() {
        stack.isHidden = false
        retry.isHidden = true
        spinner.startAnimating()
        label.text = "sigma note を開いています"
    }

    private func load(in owner: NotebookController, file: Bool) {
        timer?.cancel()
        complete = false
        owner.ready = false
        usingFile = file
        showProgress()
        owner.pencil.isHidden = true
        navigation = nil
        owner.web.stopLoading()
        let assets = WebResources.bundled
        if file {
            guard let url = assets.file(for: WebResources.entry) else { showFailure("L1"); return }
            navigation = owner.web.loadFileURL(url, allowingReadAccessTo: assets.directory)
        } else {
            navigation = owner.web.load(URLRequest(url: WebResources.entry, cachePolicy: .reloadIgnoringLocalCacheData))
        }
        scheduleTimeout(in: owner)
    }

    private func scheduleTimeout(in owner: NotebookController) {
        timer?.cancel()
        timer = Task { [weak self, weak owner] in
            try? await Task.sleep(for: .seconds(15))
            guard !Task.isCancelled, let self, let owner, !self.complete else { return }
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
        spinner.stopAnimating()
        label.text = "画面を開けませんでした（\(stage)）"
        retry.isHidden = false
        stack.isHidden = false
    }

    func finish() {
        complete = true
        navigation = nil
        timer?.cancel()
        spinner.stopAnimating()
        stack.isHidden = true
    }
}
