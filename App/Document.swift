import AppKit

@objc(SunPigDocument)
final class MarkdownDocument: NSDocument {
    private static let documentType = "net.daringfireball.markdown"
    private var buffer = NSMutableString(string: "")
    private var lineBreak = "\n"
    private var bom = false
    private var lastSaved = "" {
        didSet { savedLength = lastSaved.utf16.count }
    }
    private var savedLength = 0
    private var mixedLineSource: Data?
    private var session: EditorSession?
    private var storage = DraftStorage()
    private var draftTask: Task<Void, Never>?
    private var recovered: DraftStorage.Record?
    private var draftFolder: URL?
    private var draftError = false
    private var savingAutomatically = false
    private var warnedAboutDisk = false
    private var restoredCopy = false
    private var saveAssets: ProjectAssets?
    private var saveSnapshot: [String:Data] = [:]
    private var imageOrigins: [String: URL] = [:]
    var imageFolder: URL? { fileURL?.deletingLastPathComponent() ?? draftFolder }
    var contents: String { buffer as String }
    @MainActor var busyForUpdate: Bool {
        savingAutomatically || session?.blockEditing == true || session?.importingImages == true
    }

    // Untitled documents can use the same relative Markdown as saved documents.
    func prepareImageFolder() throws -> URL {
        if let imageFolder { return imageFolder }
        let folder = try storage.prepare()
        draftFolder = folder
        return folder
    }

    @MainActor func recover(_ record: DraftStorage.Record, storage: DraftStorage) throws {
        try read(from:record.bytes,ofType:Self.documentType)
        self.storage = storage
        recovered = record
        restoredCopy = true
        draftFolder = record.original?.deletingLastPathComponent() ?? storage.folder
        lastSaved = ""
        self.fileType = Self.documentType
        updateChangeCount(.changeDone)
    }

    override func close() {
        draftTask?.cancel()
        storage.discard()
        super.close()
    }

    // Debounce outside the input transaction. Draft bytes and untitled image
    // imports share one private folder, removed only after a normal close.
    @MainActor private func scheduleSave() {
        draftTask?.cancel()
        guard isDocumentEdited else { storage.clear();return }
        draftTask = Task { @MainActor [weak self] in
            do { try await Task.sleep(for:.milliseconds(900)) } catch { return }
            guard let self, self.isDocumentEdited else {return}
            let text = self.contents
            let url = self.fileURL
            do {
                let record = DraftStorage.Record(bytes:try self.data(ofType:Self.documentType),
                    original:url ?? self.recovered?.original,date:Date(),settings:self.session?.report)
                try await self.storage.write(record)
                self.draftError = false
            } catch {
                if !Task.isCancelled && !self.draftError {
                    self.draftError = true
                    self.session?.errorText = "草稿保存失败，请手动保存。" + error.localizedDescription
                }
            }
            guard !Task.isCancelled, let url, self.fileURL == url, !self.savingAutomatically,
                  UserDefaults.standard.bool(forKey:"autosaveNamed"), self.isDocumentEdited,
                  self.session?.blockEditing != true, self.session?.importingImages != true else {return}
            // Check exact saved text and encoding so an external writer wins.
            // NSDocument still coordinates the final replacement with the OS.
            let expected = self.mixedLineSource ?? self.encoded(self.lastSaved)
            let unchanged = await Task.detached(priority:.utility) {
                (try? Data(contentsOf:url,options:.mappedIfSafe)) == expected
            }.value
            guard !Task.isCancelled, self.fileURL == url, self.contents == text, self.isDocumentEdited else {return}
            guard unchanged else {
                if !self.warnedAboutDisk {
                    self.warnedAboutDisk = true
                    self.session?.errorText = "磁盘上的文稿已更改，已暂停自动保存。请检查差异或另存副本。"
                }
                return
            }
            self.savingAutomatically = true
            self.save(to:url,ofType:self.fileType ?? Self.documentType,for:.saveOperation) { [weak self] error in
                guard let self else {return}
                self.savingAutomatically = false
                if let error { self.session?.errorText = "自动保存失败，编辑内容已保留。" + error.localizedDescription }
                else if self.isDocumentEdited { self.scheduleSave() }
            }
        }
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

    @MainActor func showProject(_ url: URL, from source: EditorSession) {
        session?.showProject(url)
        session?.inheritWorkspace(from: source)
    }

    override func makeWindowControllers() {
        let editor = EditorSession(document: self)
        session = editor
        if let recoveredSettings = recovered?.settings, recoveredSettings.valid { editor.apply(recoveredSettings) }
        addWindowController(WriterWindow(editor))
        editor.start()
    }

    override func read(from data: Data, ofType typeName: String) throws {
        draftTask?.cancel()
        warnedAboutDisk = false
        // Foundation may consume a UTF-8 signature during decoding. Read it
        // from the bytes first so an untouched file compares byte for byte.
        let hasBOM = data.starts(with: [0xef, 0xbb, 0xbf])
        guard let text = String(validating: data.dropFirst(hasBOM ? 3 : 0), as: UTF8.self) else {
            throw CocoaError(.fileReadInapplicableStringEncoding)
        }
        bom = hasBOM
        lineBreak = text.contains("\r\n") ? "\r\n" : (text.contains("\r") ? "\r" : "\n")
        lastSaved = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        mixedLineSource = text.utf8.contains(13) && encoded(lastSaved) != data ? data : nil
        buffer = NSMutableString(string: lastSaved)
        if let session { Task { @MainActor in session.reload() } }
    }

    override func data(ofType typeName: String) throws -> Data {
        encoded(contents)
    }

    private func encoded(_ string: String) -> Data {
        let text = lineBreak == "\n" ? string : string.replacingOccurrences(of: "\n", with: lineBreak)
        return Data(((bom ? "\u{feff}" : "") + text).utf8)
    }

    override func validateUserInterfaceItem(_ item: NSValidatedUserInterfaceItem) -> Bool {
        if session?.blockEditing == true,
           item.action == #selector(save(_:)) || item.action == #selector(saveAs(_:)) { return false }
        return super.validateUserInterfaceItem(item)
    }

    override func save(_ sender: Any?) {
        guard session?.blockEditing != true else { NSSound.beep(); return }
        if restoredCopy && fileURL == nil {saveAs(sender);return}
        guard let session, session.importingImages else { super.save(sender); return }
        session.afterImageImport { [weak self] in self?.save(nil) }
    }

    override func saveAs(_ sender: Any?) {
        guard session?.blockEditing != true else { NSSound.beep(); return }
        guard let session else { super.saveAs(sender); return }
        if session.importingImages {
            session.afterImageImport { [weak self] in self?.saveAs(nil) }
            return
        }
        guard (fileURL != nil || restoredCopy) && session.ready else { super.saveAs(sender); return }
        Task { @MainActor in
            do {
                try await prepareCopy(in: session)
                startSaveAs()
            } catch { session.errorText = error.localizedDescription }
        }
    }

    @MainActor func prepareCopy(in session: EditorSession) async throws {
        saveAssets = nil
        saveSnapshot.removeAll()
        let text = contents
        let source = imageFolder
        let refs = try await session.webResult("manifest", as: ProjectAssets.self)
        guard contents == text, imageFolder == source else {
            throw FileIssue("文稿已更新，请重新选择另存为。")
        }
        saveAssets = refs
        saveSnapshot = session.resources.snapshot
    }

    private func startSaveAs() { super.saveAs(nil) }

    override func prepareSavePanel(_ savePanel: NSSavePanel) -> Bool {
        if let refs = saveAssets, !refs.charts.isEmpty {
            savePanel.message = "跨目录另存时将复制当前图表引用的 \(refs.charts.count) 份完整数据和本地图片。若目标同名文件内容不同，文稿与原有文件都会保留。"
        }
        return super.prepareSavePanel(savePanel)
    }

    override func canClose(withDelegate delegate: Any, shouldClose shouldCloseSelector: Selector?,
                           contextInfo: UnsafeMutableRawPointer?) {
        if let session, session.blockEditing {
            // Close the sheet first. NSDocument requires an immediate negative
            // reply so that cancelling the sheet cannot close the file later.
            session.call("window.dispatchEvent(new Event('dismissBlockEditor'))")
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
        var receipt: ProjectAssets.Receipt?
        // Snapshot the actual references before publishing the new file. A
        // stale namesake CSV must never silently become a different experiment.
        if let source = imageFolder, source.standardizedFileURL != destination.standardizedFileURL {
            if let manifest = saveAssets, saveOperation == .saveAsOperation {
                receipt = try manifest.transfer(from: source, to: destination, snapshot: saveSnapshot, excluding: url)
            } else {
                for path in importedPaths(in: contents) {
                    try LocalResources.copyImage(path, from: source, to: destination)
                }
            }
        }
        saveAssets = nil
        saveSnapshot.removeAll()
        do {
            try super.writeSafely(to: url, ofType: typeName, for: saveOperation)
        } catch {
            receipt?.rollBack()
            throw error
        }
        if saveOperation == .saveOperation || saveOperation == .saveAsOperation { mixedLineSource = nil }
    }

    override func updateChangeCount(_ change: NSDocument.ChangeType) {
        super.updateChangeCount(change)
        if change == .changeCleared {
            draftTask?.cancel()
            lastSaved = contents
            storage.clear()
            restoredCopy = false
            warnedAboutDisk = false
        }
    }

    override var fileURL: URL? {
        didSet {
            if oldValue != fileURL {
                Task { @MainActor [weak self] in
                    guard let self, let session else { return }
                    session.objectWillChange.send()
                    session.report.store(for: fileURL)
                    session.refreshImageFolder()
                }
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
        saveAssets = nil
        saveSnapshot.removeAll()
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
        if !restoredCopy && buffer.length == savedLength && buffer.isEqual(to: lastSaved) {
            updateChangeCount(.changeCleared)
        } else if !isDocumentEdited {
            updateChangeCount(.changeDone)
        }
        scheduleSave()
        return true
    }
}
