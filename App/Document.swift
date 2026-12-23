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
    var contents: String { buffer as String }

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

    override func updateChangeCount(_ change: NSDocument.ChangeType) {
        super.updateChangeCount(change)
        if change == .changeCleared { lastSaved = contents }
    }

    override var fileURL: URL? {
        didSet {
            if oldValue != fileURL {
                Task { @MainActor [weak self] in self?.session?.resources.documentFolder = self?.fileURL?.deletingLastPathComponent() }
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
        for (range, string) in patches { buffer.replaceCharacters(in: range, with: string) }
        if buffer.length == savedLength && buffer.isEqual(to: lastSaved) {
            updateChangeCount(.changeCleared)
        } else if !isDocumentEdited {
            updateChangeCount(.changeDone)
        }
        return true
    }
}
