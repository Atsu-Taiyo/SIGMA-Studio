import Foundation

/// Restrict both the normal loader and the offline recovery path to Web inside this app.
struct WebResources {
    /// The page of the app. It starts with ∀, and then the pen of the logo writes it.
    static let entry = URL(string: "sigma-app://local/index.html")!
    /// The same page when it has to be loaded once more: the logo alone.
    static let again = URL(string: "sigma-app://local/again.html")!
    /// The same page without a splash, for the covers of the library.
    static let cover = URL(string: "sigma-app://local/cover.html")!
    static let bundled = WebResources(directory: Bundle.main.bundleURL.appendingPathComponent("Web", isDirectory: true))

    let directory: URL

    init(directory: URL) {
        // Foundation can turn /private/var into /var on an iPad. Never compare a
        // standardized child URL to an unstandardized parent URL.
        self.directory = directory.resolvingSymlinksInPath().standardizedFileURL
    }

    func file(for request: URL) -> URL? {
        guard request.scheme == Self.entry.scheme, request.host == Self.entry.host else { return nil }
        let path = request.path
        let parts = path.split(separator: "/")
        guard !parts.isEmpty, !parts.contains("."), !parts.contains("..") else { return nil }
        let file = directory.appendingPathComponent(path).resolvingSymlinksInPath().standardizedFileURL
        guard file.path.hasPrefix(directory.path + "/") else { return nil }
        return file
    }

    /// Whether it is the page which the app itself shows, from its first or a later loading.
    func isEntry(_ url: URL?, usingFile: Bool) -> Bool {
        guard let url else { return false }
        let pages = [Self.entry, Self.again]
        if !usingFile { return pages.contains { url.absoluteString == $0.absoluteString } }
        guard url.isFileURL, (url.host ?? "").isEmpty, url.query == nil, url.fragment == nil else { return false }
        return pages.contains { url.standardizedFileURL.path == file(for: $0)?.path }
    }
}
