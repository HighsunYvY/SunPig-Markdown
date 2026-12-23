import AppKit

@objc(SunPigDocument)
final class MarkdownDocument: NSDocument {
    private var buffer = NSMutableString(string: "")
    private var lineBreak = "\n"
    private var bom = false
    private var lastSaved = "" {
        didSet { savedLength = lastSaved.utf16.count }
    }
    private var savedLength = 0
    private var session: EditorSession?
    private var draftFolder: URL?
    private var imageOrigins: [String: URL] = [:]
    var imageFolder: URL? { fileURL?.deletingLastPathComponent() ?? draftFolder }
    var contents: String { buffer as String }

    // Untitled documents can use the same relative Markdown as saved documents.
    func prepareImageFolder() throws -> URL {
        if let imageFolder { return imageFolder }
        let folder = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
            .appendingPathComponent("SunPig-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: 0o700])
        draftFolder = folder
        return folder
    }

    deinit {
        if let draftFolder { try? FileManager.default.removeItem(at: draftFolder) }
    }

    func rememberImage(_ path: String, in folder: URL) {
        imageOrigins[path] = folder
    }

    private func importedPaths(in text: String) -> Set<String> {
        guard text.contains("images/") else { return [] }
        let links = text.matches(of: #/!\[[^\]\r\n]*\]\([ \t]*<?(?:\.\/)?(images/[0-9a-f-]{36}\.(?:png|jpg|gif|webp|heic|avif))(?=[>)\s])/#)
        return Set(links.compactMap { match in
            let path = String(match.1)
            let name = String(path.dropFirst("images/".count).prefix(36))
            return UUID(uuidString: name) == nil ? nil : path
        })
    }

    override func makeWindowControllers() {
        let editor = EditorSession(document: self)
        session = editor
        addWindowController(WriterWindow(editor))
        editor.start()
    }

    override func read(from data: Data, ofType typeName: String) throws {
        guard var text = String(data: data, encoding: .utf8) else {
            throw CocoaError(.fileReadInapplicableStringEncoding)
        }
        bom = text.hasPrefix("\u{feff}")
        if bom { text.removeFirst() }
        lineBreak = text.contains("\r\n") ? "\r\n" : (text.contains("\r") ? "\r" : "\n")
        lastSaved = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        buffer = NSMutableString(string: lastSaved)
        if let session { Task { @MainActor in session.reload() } }
    }

    override func data(ofType typeName: String) throws -> Data {
        let text = lineBreak == "\n" ? contents : contents.replacingOccurrences(of: "\n", with: lineBreak)
        return Data(((bom ? "\u{feff}" : "") + text).utf8)
    }

    override func validateUserInterfaceItem(_ item: NSValidatedUserInterfaceItem) -> Bool {
        if session?.tableEditing == true,
           item.action == #selector(save(_:)) || item.action == #selector(saveAs(_:)) { return false }
        return super.validateUserInterfaceItem(item)
    }

    override func save(_ sender: Any?) {
        guard session?.tableEditing != true else { NSSound.beep(); return }
        guard let session, session.importingImages else { super.save(sender); return }
        session.afterImageImport { [weak self] in self?.save(nil) }
    }

    override func saveAs(_ sender: Any?) {
        guard session?.tableEditing != true else { NSSound.beep(); return }
        guard let session, session.importingImages else { super.saveAs(sender); return }
        session.afterImageImport { [weak self] in self?.saveAs(nil) }
    }

    override func canClose(withDelegate delegate: Any, shouldClose shouldCloseSelector: Selector?,
                           contextInfo: UnsafeMutableRawPointer?) {
        if let session, session.tableEditing {
            // Close the sheet first. NSDocument requires an immediate negative
            // reply so that cancelling the sheet cannot close the file later.
            session.call("window.dispatchEvent(new Event('dismissTable'))")
            if let target = delegate as? NSObject, let selector = shouldCloseSelector, target.responds(to: selector),
               let method = target.method(for: selector) {
                typealias Reply = @convention(c) (AnyObject, Selector, NSDocument, Bool, UnsafeMutableRawPointer?) -> Void
                unsafeBitCast(method, to: Reply.self)(target, selector, self, false, contextInfo)
            }
            return
        }
        guard let session, session.importingImages else {
            super.canClose(withDelegate: delegate, shouldClose: shouldCloseSelector, contextInfo: contextInfo)
            return
        }
        session.afterImageImport { [weak self] in
            self?.canClose(withDelegate: delegate, shouldClose: shouldCloseSelector, contextInfo: contextInfo)
        }
    }

    override func writeSafely(to url: URL, ofType typeName: String,
                              for saveOperation: NSDocument.SaveOperationType) throws {
        let destination = url.deletingLastPathComponent()
        // Copy only referenced imports, before publishing a document in a new folder.
        if let source = imageFolder, source.standardizedFileURL != destination.standardizedFileURL {
            for path in importedPaths(in: contents) {
                try LocalResources.copyImage(path, from: source, to: destination)
            }
        }
        try super.writeSafely(to: url, ofType: typeName, for: saveOperation)
    }

    override func updateChangeCount(_ change: NSDocument.ChangeType) {
        super.updateChangeCount(change)
        if change == .changeCleared { lastSaved = contents }
    }

    override var fileURL: URL? {
        didSet {
            if oldValue != fileURL {
                Task { @MainActor [weak self] in self?.session?.refreshImageFolder() }
            }
        }
    }

    // CodeMirror offsets and NSMutableString ranges both use UTF-16 units.
    func apply(_ edits: [[String: Any]]) -> Bool {
        var boundary = buffer.length
        var patches: [(NSRange,String)] = []
        for edit in edits.reversed() {
            guard let from = edit["from"] as? Int, let to = edit["to"] as? Int,
                  let insert = edit["insert"] as? String, from >= 0, from <= to, to <= boundary else { return false }
            patches.append((NSRange(location: from, length: to - from), insert))
            boundary = from
        }
        for (range, string) in patches {
            buffer.replaceCharacters(in: range, with: string)
            // Redo can restore a link that was absent at first save or Save As.
            guard !imageOrigins.isEmpty, string.contains("images/"), let folder = imageFolder else { continue }
            for path in importedPaths(in: string) {
                guard let origin = imageOrigins[path], origin != folder else { continue }
                do {
                    try LocalResources.copyImage(path, from: origin, to: folder)
                    imageOrigins[path] = folder
                } catch {
                    session?.errorText = error.localizedDescription
                }
            }
        }
        if buffer.length == savedLength && buffer.isEqual(to: lastSaved) {
            updateChangeCount(.changeCleared)
        } else if !isDocumentEdited {
            updateChangeCount(.changeDone)
        }
        return true
    }
}
