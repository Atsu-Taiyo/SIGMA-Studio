import Foundation

// Run on macOS with the same Foundation path aliases encountered in an iPad bundle.
@main
struct WebResourcesTest {
    static func main() {
        let alias = URL(fileURLWithPath: "/private/var", isDirectory: true)
        let child = URL(string: "sigma-app://local/tmp")!
        let before = alias.appendingPathComponent(child.path).standardizedFileURL
        let normalized = WebResources(directory: alias)
        let expected = URL(fileURLWithPath: "/var/tmp").resolvingSymlinksInPath().standardizedFileURL
        precondition(normalized.file(for: child)?.path == expected.path)
        print("Unnormalized parent matched:", before.path.hasPrefix(alias.path + "/"))

        let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let resources = WebResources(directory: root)
        let index = resources.file(for: WebResources.entry)!
        precondition(FileManager.default.fileExists(atPath: index.path))
        precondition(resources.isEntry(WebResources.entry, usingFile: false))
        precondition(resources.isEntry(index, usingFile: true))
        precondition(!resources.isEntry(index, usingFile: false))
        precondition(!resources.isEntry(WebResources.entry, usingFile: true))
        precondition(!resources.isEntry(root.appendingPathComponent("notebook.js"), usingFile: true))
        let script = resources.file(for: URL(string: "sigma-app://local/notebook.js")!)!
        precondition(FileManager.default.fileExists(atPath: script.path))
        print("Bundled resources and both launch locations verified")
    }
}
