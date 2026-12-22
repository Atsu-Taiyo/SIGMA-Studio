import UIKit
import ImageIO
import PhotosUI
import UniformTypeIdentifiers
import VisionKit

/// A picture made ready for the note, as the page takes it (`photos.ts`): upright, no longer than `longSide`, a JPEG of
/// `quality`, or a PNG when part of it is clear. It is drawn anew, so what the camera wrote into it (the place, the
/// time) is left behind. A photo of 12 MP becomes about 0.6 MB.
enum PhotoFile {
    static let longSide = 1600
    /// A scanned page is read up close and asked about: at 2400 the small kana over the letters of an A4 page stay
    /// readable when it is enlarged, which they are not at 1600.
    static let scanLongSide = 2400
    static let quality = 0.8

    static func prepare(_ data: Data, name: String? = nil, longSide: Int = PhotoFile.longSide) -> [String: Any]? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        return prepare(source, name: name, longSide: longSide)
    }
    static func prepare(_ image: UIImage, name: String? = nil, longSide: Int = PhotoFile.longSide) -> [String: Any]? {
        // A picture of the camera or the scanner: its own turn goes into the file, which is read as any other.
        guard let data = image.jpegData(compressionQuality: 1) else { return nil }
        return prepare(data, name: name, longSide: longSide)
    }
    private static func prepare(_ source: CGImageSource, name: String?, longSide: Int) -> [String: Any]? {
        guard let picture = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: longSide,
            kCGImageSourceShouldCacheImmediately: true,
        ] as CFDictionary) else { return nil }
        let clear = [.first, .last, .premultipliedFirst, .premultipliedLast].contains(picture.alphaInfo) && seeThrough(picture)
        let type: UTType = clear ? .png : .jpeg
        let out = NSMutableData()
        guard let target = CGImageDestinationCreateWithData(out, type.identifier as CFString, 1, nil) else { return nil }
        // Only the picture: no properties of the original are copied.
        CGImageDestinationAddImage(target, picture, clear ? nil : [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(target) else { return nil }
        let mime = clear ? "image/png" : "image/jpeg"
        var photo: [String: Any] = ["src": "data:\(mime);base64," + (out as Data).base64EncodedString(), "width": picture.width,
                                    "height": picture.height, "mimeType": mime, "bytes": out.length]
        if let name, !name.isEmpty { photo["name"] = name }
        return photo
    }
    /// Whether some of it can be seen through. A picture with a channel for that which is opaque everywhere is a photo.
    private static func seeThrough(_ image: CGImage) -> Bool {
        let width = image.width, height = image.height
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let pixels = context.data?.bindMemory(to: UInt8.self, capacity: width * height * 4) else { return false }
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        for i in stride(from: 3, to: width * height * 4, by: 4) where pixels[i] < 255 { return true }
        return false
    }
}

/// The photo button of the page: the library (no permission is asked, the picker shows only what is chosen), the camera,
/// the scanner of documents, or picture files. What comes back is made ready away from the screen and sent to the page at once.
final class PhotoTaker: NSObject, PHPickerViewControllerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate,
                        VNDocumentCameraViewControllerDelegate, UIDocumentPickerDelegate {
    weak var owner: NotebookController?
    /// No more at once than the page lays out well.
    static let most = 20

    func take(_ source: String) {
        guard let owner else { return }
        switch source {
        case "camera":
            guard UIImagePickerController.isSourceTypeAvailable(.camera) else { owner.notice("カメラを使えません", "この iPad ではカメラを使えません。"); return }
            let camera = UIImagePickerController()
            camera.sourceType = .camera
            camera.mediaTypes = [UTType.image.identifier]
            camera.delegate = self
            owner.present(camera, animated: true)
        case "scan":
            guard VNDocumentCameraViewController.isSupported else { owner.notice("スキャンできません", "この iPad では書類をスキャンできません。"); return }
            let scanner = VNDocumentCameraViewController()
            scanner.delegate = self
            owner.present(scanner, animated: true)
        case "file":
            let files = UIDocumentPickerViewController(forOpeningContentTypes: [.image], asCopy: true)
            files.allowsMultipleSelection = true
            files.delegate = self
            owner.present(files, animated: true)
        default:
            var configuration = PHPickerConfiguration()
            configuration.filter = .images
            configuration.selectionLimit = Self.most
            configuration.selection = .ordered
            configuration.preferredAssetRepresentationMode = .current
            let picker = PHPickerViewController(configuration: configuration)
            picker.delegate = self
            owner.present(picker, animated: true)
        }
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard !results.isEmpty else { return }
        Task {
            var photos: [[String: Any]] = []
            for result in results {
                if let photo = await Self.load(result.itemProvider) { photos.append(photo) }
            }
            send(photos, scan: false, asked: results.count)
        }
    }
    private static func load(_ provider: NSItemProvider) async -> [String: Any]? {
        guard provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) else { return nil }
        let name = provider.suggestedName
        return await withCheckedContinuation { done in
            // A file of its own (HEIC, a RAW, a PNG), read where it lies and made ready there.
            provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { url, _ in
                // The file is there only until this returns.
                done.resume(returning: url.flatMap { try? Data(contentsOf: $0, options: .mappedIfSafe) }.flatMap { PhotoFile.prepare($0, name: name) })
            }
        }
    }

    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        picker.dismiss(animated: true)
        guard let image = info[.originalImage] as? UIImage else { return }
        Task.detached { [weak self] in
            let photo = PhotoFile.prepare(image)
            await self?.send(photo.map { [$0] } ?? [], scan: false, asked: 1)
        }
    }
    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { picker.dismiss(animated: true) }

    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
        controller.dismiss(animated: true)
        let pages = (0..<scan.pageCount).map { scan.imageOfPage(at: $0) }
        Task.detached { [weak self] in
            let photos = pages.compactMap { PhotoFile.prepare($0, longSide: PhotoFile.scanLongSide) }
            await self?.send(photos, scan: true, asked: pages.count)
        }
    }
    func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) { controller.dismiss(animated: true) }
    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) {
        controller.dismiss(animated: true)
        owner?.notice("スキャンできませんでした", "もう一度お試しください。")
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        let chosen = Array(urls.prefix(Self.most))
        Task.detached { [weak self] in
            let photos = chosen.compactMap { url in
                (try? Data(contentsOf: url, options: .mappedIfSafe)).flatMap { PhotoFile.prepare($0, name: url.deletingPathExtension().lastPathComponent) }
            }
            await self?.send(photos, scan: false, asked: chosen.count)
        }
    }

    @MainActor private func send(_ photos: [[String: Any]], scan: Bool, asked: Int) {
        guard let owner else { return }
        if !photos.isEmpty { owner.dispatch("sigma-photos", ["photos": photos, "scan": scan] as [String: Any]) }
        if photos.count < asked { owner.notice("読み込めない写真がありました", "\(asked - photos.count)枚を入れられませんでした。") }
    }
}
