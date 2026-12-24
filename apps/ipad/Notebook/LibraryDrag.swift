import UIKit
import UniformTypeIdentifiers
import WebKit

/// Notes and folders of the library are dragged with the system's own drag and drop, by finger or pencil: into
/// another folder or onto the path above, out to other apps as files, and files from other apps into a folder.
/// The page tells where its items are; the web view's own dragging is set aside while the library is shown.
@MainActor
final class LibraryDrag: NSObject, UIDragInteractionDelegate, UIDropInteractionDelegate {
    struct Spot {
        let id: String
        let kind: String
        let rect: CGRect
        let selected: Bool
        let name: String
        let cover: String
    }
    private weak var owner: NotebookController?
    private var spots: [Spot] = []
    /// The list itself. What is dropped on it goes into the folder which is shown.
    private var area = CGRect.zero
    private var here = ""
    private var dragging: UIDragInteraction?
    private var dropping: UIDropInteraction?
    /// The web view's own drop targets, given back when the editor is shown again.
    private var setAside: [(view: UIView, interaction: UIInteraction)] = []
    private var pasting: [(view: UIView, configuration: UIPasteConfiguration)] = []
    private var shownTarget: String?
    static let context = "sigma-library"
    static let accepted: [UTType] = [.pdf, .image, .zip] + ["com.atsutaiyo.sigmastudio.document", "com.atsutaiyo.sigmastudio.goodnotes",
        "org.openxmlformats.presentationml.presentation", "org.tug.tex"].compactMap { UTType($0) }

    var isActive: Bool { !spots.isEmpty || area != .zero }

    func attach(to owner: NotebookController) {
        self.owner = owner
        let drag = UIDragInteraction(delegate: self)
        drag.isEnabled = false
        drag.allowsSimultaneousRecognitionDuringLift = false
        owner.web.addInteraction(drag)
        dragging = drag
        let drop = UIDropInteraction(delegate: self)
        owner.web.addInteraction(drop)
        dropping = drop
    }

    /// The page sends where its notes, folders and the path above are, whenever the list moves.
    func update(_ body: [String: Any]) {
        func rect(_ value: Any?) -> CGRect {
            guard let r = value as? [String: CGFloat] else { return .zero }
            return CGRect(x: r["x"] ?? 0, y: r["y"] ?? 0, width: r["width"] ?? 0, height: r["height"] ?? 0)
        }
        let wasActive = isActive
        spots = (body["items"] as? [[String: Any]] ?? []).compactMap { item in
            guard let id = item["id"] as? String, let kind = item["kind"] as? String else { return nil }
            return Spot(id: id, kind: kind, rect: rect(item["rect"]), selected: item["selected"] as? Bool == true,
                        name: item["name"] as? String ?? "", cover: item["cover"] as? String ?? "")
        }
        area = rect(body["area"])
        here = body["here"] as? String ?? ""
        if isActive != wasActive { activate(isActive) }
    }

    /// While the library is shown, the web view neither starts drags of its own nor takes drops.
    private func activate(_ on: Bool) {
        guard let owner else { return }
        dragging?.isEnabled = on
        if on {
            func collect(_ view: UIView) {
                for interaction in view.interactions {
                    if let drag = interaction as? UIDragInteraction { drag.isEnabled = false; setAside.append((view, drag)) }
                    else if interaction is UIDropInteraction { view.removeInteraction(interaction); setAside.append((view, interaction)) }
                }
                // Without its own target, UIKit would hand the drop to the web content as a paste, which it does not take: the app ends.
                if let configuration = view.pasteConfiguration { pasting.append((view, configuration)); view.pasteConfiguration = nil }
                view.subviews.forEach(collect)
            }
            owner.web.subviews.forEach(collect)
        } else {
            for (view, interaction) in setAside {
                if let drag = interaction as? UIDragInteraction { drag.isEnabled = true } else { view.addInteraction(interaction) }
            }
            for (view, configuration) in pasting { view.pasteConfiguration = configuration }
            setAside = []; pasting = []
            show(nil)
        }
    }

    private func spot(at point: CGPoint, kinds: Set<String>) -> Spot? {
        spots.last { kinds.contains($0.kind) && $0.rect.contains(point) }
    }

    // MARK: Lifting

    func dragInteraction(_ interaction: UIDragInteraction, itemsForBeginning session: UIDragSession) -> [UIDragItem] {
        guard let owner, let start = spot(at: session.location(in: owner.web), kinds: ["note", "folder"]) else { return [] }
        session.localContext = Self.context
        // A note which is open hands out what was written last.
        owner.flush()
        let lifted = start.selected ? spots.filter { $0.selected && $0.kind != "crumb" } : [start]
        let items = lifted.compactMap(item)
        if !items.isEmpty { owner.dispatch("sigma-drag", ["lifted": lifted.map(\.id)]) }
        return items
    }

    func dragInteraction(_ interaction: UIDragInteraction, itemsForAddingTo session: UIDragSession, withTouchAt point: CGPoint) -> [UIDragItem] {
        guard let owner, let spot = spot(at: point, kinds: ["note", "folder"]) else { return [] }
        let taken = Set(session.items.compactMap { ($0.localObject as? Lifted)?.id })
        guard !taken.contains(spot.id), let item = item(spot) else { return [] }
        owner.dispatch("sigma-drag", ["lifted": Array(taken) + [spot.id]])
        return [item]
    }

    /// Folders only move within the library. A note goes out to other apps as its file.
    func dragInteraction(_ interaction: UIDragInteraction, sessionIsRestrictedToDraggingApplication session: UIDragSession) -> Bool {
        session.items.contains { ($0.localObject as? Lifted)?.folder == true }
    }

    func dragInteraction(_ interaction: UIDragInteraction, previewForLifting item: UIDragItem, session: UIDragSession) -> UITargetedDragPreview? {
        guard let owner, let lifted = item.localObject as? Lifted else { return nil }
        let card = Self.card(lifted)
        let center = CGPoint(x: lifted.rect.midX, y: lifted.rect.midY)
        let parameters = UIDragPreviewParameters()
        parameters.visiblePath = UIBezierPath(roundedRect: card.bounds, cornerRadius: 10)
        return UITargetedDragPreview(view: card, parameters: parameters, target: UIDragPreviewTarget(container: owner.web, center: center))
    }

    func dragInteraction(_ interaction: UIDragInteraction, session: UIDragSession, didEndWith operation: UIDropOperation) {
        owner?.dispatch("sigma-drag", ["lifted": [String]()])
    }

    final class Lifted: NSObject {
        let id: String, url: URL, folder: Bool, name: String, cover: String, rect: CGRect
        init(id: String, url: URL, folder: Bool, name: String, cover: String, rect: CGRect) {
            self.id = id; self.url = url; self.folder = folder; self.name = name; self.cover = cover; self.rect = rect
        }
    }

    private func item(_ spot: Spot) -> UIDragItem? {
        guard let owner, let url = owner.library.url(for: spot.id) else { return nil }
        let folder = spot.kind == "folder"
        let provider = NSItemProvider()
        provider.suggestedName = spot.name
        if !folder {
            let type = UTType(filenameExtension: url.pathExtension) ?? .json
            // The file is read when another app takes it. One in iCloud is downloaded first.
            provider.registerFileRepresentation(forTypeIdentifier: type.identifier, fileOptions: [], visibility: .all) { done in
                Task.detached {
                    do {
                        let copy = try Self.coordinatedCopy(of: url)
                        done(copy, false, nil)
                    } catch { done(nil, false, error) }
                }
                return nil
            }
        }
        let item = UIDragItem(itemProvider: provider)
        item.localObject = Lifted(id: spot.id, url: url, folder: folder, name: spot.name, cover: spot.cover, rect: spot.rect)
        return item
    }

    private nonisolated static func coordinatedCopy(of url: URL) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("Drag-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let target = folder.appendingPathComponent(url.lastPathComponent)
        var refused: NSError?, failed: Error?
        NSFileCoordinator().coordinate(readingItemAt: url, options: .withoutChanges, error: &refused) { from in
            do { try FileManager.default.copyItem(at: from, to: target) } catch { failed = error }
        }
        if let error = refused ?? failed { throw error }
        return target
    }

    /// What is under the finger while it moves: the first page of a note, or a folder, with the name.
    private static func card(_ lifted: Lifted) -> UIView {
        let width: CGFloat = lifted.folder ? 200 : 150
        let card = UIView(frame: CGRect(x: 0, y: 0, width: width, height: lifted.folder ? 52 : 210))
        card.backgroundColor = .systemBackground
        card.layer.cornerRadius = 10
        card.layer.borderColor = UIColor.separator.cgColor
        card.layer.borderWidth = 1
        let label = UILabel()
        label.text = lifted.name
        label.font = .systemFont(ofSize: 14, weight: .semibold)
        label.textColor = .label
        label.lineBreakMode = .byTruncatingTail
        if lifted.folder {
            let icon = UIImageView(image: UIImage(systemName: "folder.fill"))
            icon.tintColor = .secondaryLabel
            icon.frame = CGRect(x: 14, y: 15, width: 24, height: 22)
            icon.contentMode = .scaleAspectFit
            label.frame = CGRect(x: 48, y: 0, width: width-60, height: 52)
            card.addSubview(icon)
        } else {
            let picture = UIImageView(frame: CGRect(x: 10, y: 10, width: width-20, height: 160))
            picture.contentMode = .scaleAspectFit
            picture.backgroundColor = .secondarySystemBackground
            if let url = CoverCache.device.file(at: URL(string: lifted.cover) ?? URL(fileURLWithPath: "/")), let image = UIImage(contentsOfFile: url.path) {
                picture.image = image
                picture.backgroundColor = .white
            } else {
                picture.image = UIImage(systemName: "doc.text")
                picture.tintColor = .tertiaryLabel
                picture.contentMode = .center
            }
            label.frame = CGRect(x: 10, y: 176, width: width-20, height: 24)
            label.textAlignment = .center
            card.addSubview(picture)
        }
        card.addSubview(label)
        return card
    }

    // MARK: Dropping

    private func isOurs(_ session: UIDropSession) -> Bool {
        session.localDragSession?.localContext as? String == Self.context
    }

    func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool {
        isActive && (isOurs(session) || session.hasItemsConforming(toTypeIdentifiers: Self.accepted.map(\.identifier)))
    }

    /// The folder under the point, the path above, or the list itself for the folder which is shown.
    private func target(_ session: UIDropSession) -> String? {
        guard let owner else { return nil }
        let point = session.location(in: owner.web)
        if let spot = spot(at: point, kinds: ["folder", "crumb"]) { return spot.id }
        return area.contains(point) ? here : nil
    }

    /// A move which would change nothing, or put a folder into itself, is no drop at all.
    private func proposal(_ session: UIDropSession) -> (target: String?, operation: UIDropOperation) {
        guard let owner, let target = target(session), let place = owner.library.url(for: target) else { return (nil, .forbidden) }
        guard isOurs(session) else { return (target, .copy) }
        let items = session.items.compactMap { $0.localObject as? Lifted }
        let moves = items.contains { item in
            !owner.library.isInside(place, item.url)
                && item.url.deletingLastPathComponent().standardizedFileURL.path != place.standardizedFileURL.path
        }
        return moves ? (target, .move) : (nil, .forbidden)
    }

    private func show(_ target: String?) {
        guard target != shownTarget else { return }
        shownTarget = target
        owner?.dispatch("sigma-drop", ["target": target ?? ""])
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
        let (target, operation) = proposal(session)
        show(target)
        return UIDropProposal(operation: operation)
    }
    func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: UIDropSession) { show(nil) }
    func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: UIDropSession) { show(nil) }

    func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
        let (target, operation) = proposal(session)
        show(nil)
        guard let owner, operation != .forbidden, let target, let place = owner.library.url(for: target) else { return }
        if isOurs(session) {
            let items = session.items.compactMap { ($0.localObject as? Lifted)?.url }
            Task { await owner.library.relocate(items, into: place, in: owner) }
            return
        }
        let providers = session.items.map(\.itemProvider)
        Task { await bringIn(providers, into: place) }
    }

    /// Files from other apps: a note is copied as it is, anything else is read the way a file from Files is.
    /// One after the other, because one conversion runs at a time. Together they can be taken back.
    private func bringIn(_ providers: [NSItemProvider], into place: URL) async {
        guard let owner else { return }
        var made: [URL] = [], skipped = 0
        owner.dispatch("sigma-loading", true)
        defer { owner.dispatch("sigma-loading", false) }
        let sigma = UTType("com.atsutaiyo.sigmastudio.document")
        for provider in providers {
            guard let type = Self.accepted.first(where: { provider.hasItemConformingToTypeIdentifier($0.identifier) }),
                  let file = await Self.load(provider, type) else { skipped += 1; continue }
            defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
            if let sigma, type == sigma || ["sigma", "sigmadoc"].contains(file.pathExtension.lowercased()) {
                let url = owner.library.free(file.deletingPathExtension().lastPathComponent, folder: false, in: place)
                do {
                    let data = try Data(contentsOf: file)
                    guard String(data: data, encoding: .utf8) != nil else { throw CocoaError(.fileReadCorruptFile) }
                    try data.write(to: url, options: .withoutOverwriting)
                    made.append(url)
                } catch { skipped += 1 }
                continue
            }
            let landed = await withCheckedContinuation { (done: CheckedContinuation<[URL], Never>) in
                owner.importNotebook(file, scope: nil, into: place) { done.resume(returning: $0) }
            }
            if landed.isEmpty { skipped += 1 } else { made += landed }
        }
        owner.library.handle([:], in: owner)
        if skipped > 0 && made.isEmpty { owner.status("読み込めませんでした"); return }
        guard !made.isEmpty else { return }
        let message = (made.count == 1 ? "「\(made[0].shownName(folder: made[0].hasDirectoryPath))」を" : "\(made.count)件を") + "読み込みました"
            + (skipped > 0 ? "（\(skipped)件は読み込めませんでした）" : "")
        owner.library.undoable(message, undo: made.count == 1 ? "読み込んだノートを消す" : "読み込んだ\(made.count)件を消す", in: owner) { [weak owner] in
            guard let owner else { return }
            await owner.library.discard(made, in: owner)
        }
    }

    /// A copy of the dropped file, under its own name, in a folder of its own.
    private static func load(_ provider: NSItemProvider, _ type: UTType) async -> URL? {
        let suggested = provider.suggestedName
        return await withCheckedContinuation { done in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                guard let url else { done.resume(returning: nil); return }
                let folder = FileManager.default.temporaryDirectory.appendingPathComponent("Drop-" + UUID().uuidString, isDirectory: true)
                var name = suggested.map(NotebookLibrary.clean) ?? ""
                if name.isEmpty { name = url.deletingPathExtension().lastPathComponent }
                let ext = url.pathExtension.isEmpty ? type.preferredFilenameExtension ?? "" : url.pathExtension
                if !ext.isEmpty, (name as NSString).pathExtension.lowercased() != ext.lowercased() { name += "." + ext }
                let copy = folder.appendingPathComponent(name)
                do {
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    try FileManager.default.copyItem(at: url, to: copy)
                    done.resume(returning: copy)
                } catch { done.resume(returning: nil) }
            }
        }
    }
}
