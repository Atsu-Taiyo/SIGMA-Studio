import Foundation

/// Restrict both the normal loader and the offline recovery path to Web inside this app.
struct WebResources {
    static let entry = URL(string: "sigma-app://local/index.html")!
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

    func isEntry(_ url: URL?, usingFile: Bool) -> Bool {
        guard let url else { return false }
        if !usingFile { return url.absoluteString == Self.entry.absoluteString }
        guard url.isFileURL, (url.host ?? "").isEmpty, url.query == nil, url.fragment == nil,
              let index = file(for: Self.entry) else { return false }
        return url.standardizedFileURL.path == index.path
    }
}
