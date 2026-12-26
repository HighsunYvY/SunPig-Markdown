import AppKit
import Combine
import WebKit
import PDFKit
import UniformTypeIdentifiers

enum WritingMode: String, CaseIterable {
    case live, source, split, read, pdf
    var title: String {
        switch self {
        case .live: "即时渲染"
        case .source: "源码编辑"
        case .split: "双栏预览"
        case .read: "阅读"
        case .pdf: "PDF 预览"
        }
    }

    var symbol: String {
        switch self {
        case .live: "pencil.line"
        case .source: "chevron.left.forwardslash.chevron.right"
        case .split: "rectangle.split.2x1"
        case .read: "book"
        case .pdf: "doc.richtext"
        }
    }
}

@MainActor
private final class Messages: NSObject, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    weak var receiver: EditorSession?
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.scheme == "sunpig",
              let body = message.body as? [String:Any], let kind = body["kind"] as? String else { return }
        receiver?.receive(kind, body["payload"])
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        if message.name == "chartBridge" {
            guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.absoluteString == "sunpig://app/index.html",
                  let receiver, message.webView === receiver.webView, receiver.mode == .read || receiver.mode == .split,
                  let request = message.body as? [String:String], let kind = request["kind"],
                  let data = request["data"], receiver.copyChart(kind: kind, data: data) else {
                replyHandler(nil, "复制失败，请减少选定的数据或图形。")
                return
            }
            replyHandler(true, nil)
            return
        }
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.absoluteString == "sunpig://app/index.html",
              let receiver, message.webView === receiver.webView, let encoded = message.body as? String,
              encoded.utf8.count <= 4 * (LocalResources.maxImageBytes / 3) else {
            replyHandler(nil, "无法接收图片，请检查文件大小。")
            return
        }
        Task {
            do {
                let path = try await receiver.importImage(encoded)
                replyHandler(path, nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }
    }
}

@MainActor
final class EditorSession: NSObject, ObservableObject, WKNavigationDelegate {
    weak var document: MarkdownDocument?
    let resources = LocalResources()
    let webView: WritingWebView
    @Published var headings: [OutlineEntry] = []
    @Published var currentLine = 1
    @Published var showIndex = false
    @Published var showStats = false
    @Published private(set) var stats: WritingStats?
    @Published private(set) var selectionStats: WritingStats?
    @Published private(set) var tableEditing = false
    private var auxiliaryFocus = false
    var canEdit: Bool { ready && !tableEditing && !auxiliaryFocus && mode != .read && mode != .pdf }
    @Published var mode: WritingMode = .live
    @Published var paper = true
    @Published var ready = false
    @Published var errorText: String?
    @Published private(set) var preview: PDFDocument?
    @Published private(set) var pdfStyle = PDFStyle.preferred
    let pdfNavigation = PDFNavigation()
    private(set) var pdfIssues: [PDFIssue] = []
    private(set) var pdfTail: PagePlan.Tail?
    private var returnMode: WritingMode = .live
    private var printRequest = 0
    @Published private(set) var importingImages = false
    private var deferredActions: [() -> Void] = []
    private var requestedMode: WritingMode?
    private var pdfData: Data?
    private var exporting = false
    private var printing: Task<Void, Never>?
    private var backStack: [Int] = []
    var toolbarChanged: (() -> Void)?
    var canGoBack: Bool { !backStack.isEmpty }
    let pasteboard: NSPasteboard

    init(document: MarkdownDocument, pasteboard: NSPasteboard = .general) {
        self.document = document
        self.pasteboard = pasteboard
        let config = WKWebViewConfiguration()
        let handler = Messages()
        config.userContentController.add(handler, name: "documentBridge")
        config.userContentController.addScriptMessageHandler(handler, contentWorld: .page, name: "imageBridge")
        config.userContentController.addScriptMessageHandler(handler, contentWorld: .page, name: "chartBridge")
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(resources, forURLScheme: "sunpig")
        config.setURLSchemeHandler(resources, forURLScheme: "sunpig-asset")
        let surface = WritingWebView(frame: .zero, configuration: config)
        webView = surface
        super.init()
        surface.editor = self
        resources.documentFolder = document.imageFolder
        handler.receiver = self
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = false
    }

    fileprivate func copyChart(kind: String, data: String) -> Bool {
        let item = NSPasteboardItem()
        guard !data.isEmpty, data.utf8.count <= 24 * 1024 * 1024 else { return false }
        if kind == "tsv" {
            guard item.setString(data, forType: .string),
                  item.setString(data, forType: .tabularText) else { return false }
        } else if kind == "png", let bytes = Data(base64Encoded: data),
                  bytes.starts(with: [137, 80, 78, 71, 13, 10, 26, 10]),
                  let image = NSBitmapImageRep(data: bytes), image.pixelsWide > 0, image.pixelsHigh > 0,
                  image.pixelsWide <= 16_000_000 / image.pixelsHigh {
            guard item.setData(bytes, forType: .png) else { return false }
            if let tiff = image.tiffRepresentation { item.setData(tiff, forType: .tiff) }
        } else { return false }
        pasteboard.clearContents()
        return pasteboard.writeObjects([item])
    }

    fileprivate func importImage(_ encoded: String) async throws -> String {
        guard let document, ready, mode != .read, mode != .pdf else { throw CocoaError(.userCancelled) }
        let folder = try document.prepareImageFolder()
        resources.documentFolder = folder
        let path = try await Task.detached(priority: .userInitiated) {
            guard let data = Data(base64Encoded: encoded) else { throw CocoaError(.fileReadCorruptFile) }
            return try LocalResources.storeImage(data, in: folder)
        }.value
        // Saving an untitled document can finish while ImageIO is decoding.
        if let destination = document.imageFolder, folder != destination {
            try LocalResources.copyImage(path, from: folder, to: destination)
            resources.documentFolder = destination
        }
        document.rememberImage(path, in: document.imageFolder ?? folder)
        return path
    }

    // The Web process reports completion only after sending the Markdown edits.
    func afterImageImport(_ action: @escaping () -> Void) {
        if importingImages { deferredActions.append(action) }
        else { action() }
    }

    private func finishImageImport() {
        importingImages = false
        let actions = deferredActions
        deferredActions.removeAll()
        if let next = requestedMode, errorText == nil { switchTo(next) }
        else { exporting = false }
        requestedMode = nil
        for action in actions { action() }
    }

    func refreshImageFolder() {
        let folder = document?.imageFolder
        guard resources.documentFolder != folder else { return }
        resources.documentFolder = folder
        refreshResources()
    }

    func refreshResources() {
        guard ready else { return }
        call("window.sunpig.refreshResources()")
        if mode == .pdf { switchTo(.pdf) }
    }

    func start() {
        printing?.cancel()
        printRequest += 1
        errorText = nil
        ready = false
        tableEditing = false
        auxiliaryFocus = false
        stats = nil
        selectionStats = nil
        toolbarChanged?()
        webView.load(URLRequest(url: URL(string: "sunpig://app/index.html")!))
        DispatchQueue.main.asyncAfter(deadline: .now() + 12) { [weak self] in
            guard let self, !ready, errorText == nil else { return }
            errorText = "编辑器加载超时。请检查应用资源是否完整。"
        }
    }

    func reload() {
        guard ready, let document else { return }
        backStack.removeAll()
        headings = []
        currentLine = 1
        call("window.sunpig.load(text)", ["text": document.contents])
        switchTo(mode)
    }

    func call(_ code: String, _ args: [String:Any] = [:]) {
        guard ready else { return }
        webView.callAsyncJavaScript(code, arguments: args, in: nil, in: .page) { [weak self] result in
            if case .failure(let error) = result { self?.errorText = error.localizedDescription }
        }
    }

    func command(_ name: String) {
        guard ready, !tableEditing else { return }
        if EditingMenu.searches.contains(name) {
            if mode == .read || mode == .pdf { switchTo(.source) }
        } else if !canEdit { return }
        if name == "chartFile" { EditingMenu.chooseChartFile(self); return }
        call("window.sunpig.command(action)", ["action":name])
    }

    func setPDFStyle(_ style: PDFStyle) {
        guard ready, !tableEditing, style != pdfStyle else { return }
        pdfStyle = style
        PDFStyle.preferred = style
        switchTo(mode)
    }

    func editFromPDF(_ line: Int) {
        guard mode == .pdf else { return }
        switchTo(returnMode)
        jump(line, remember: false)
    }

    func toggleCompactTail() {
        guard mode == .pdf, let pdfTail else { return }
        switchTo(.pdf, compact: pdfTail == .available)
    }

    func switchTo(_ next: WritingMode, compact: Bool = false) {
        guard ready, !tableEditing else { return }
        if next == .pdf { showStats = false; showIndex = false }
        if importingImages && (next == .read || next == .pdf) {
            requestedMode = next
            return
        }
        requestedMode = nil
        printing?.cancel()
        printRequest += 1
        if mode == .live || mode == .source || mode == .split { returnMode = mode }
        if mode == .pdf || next == .pdf {
            pdfNavigation.reset(to: mode == .pdf ? pdfNavigation.line : currentLine)
        }
        mode = next
        if next != .pdf { exporting = false }
        pdfIssues = []
        pdfTail = nil
        preview = nil
        pdfData = nil
        errorText = nil
        toolbarChanged?()
        call("window.sunpig.switchMode(mode, paper, layout)",
             ["mode": next.rawValue, "paper": paper, "layout": pdfStyle.layout(request: printRequest, compact: compact)])
        if next != .pdf { webView.window?.makeFirstResponder(webView) }
    }

    func jump(_ line: Int, remember: Bool = true) {
        guard !tableEditing else { return }
        if mode == .pdf { pdfNavigation.jump(line); return }
        if remember && currentLine != line {
            backStack.append(currentLine)
            if backStack.count > 100 { backStack.remove(at: 1) }
        }
        call("window.sunpig.go(line)", ["line":line])
        toolbarChanged?()
    }

    func back() {
        guard let line = backStack.popLast() else { return }
        jump(line, remember: false)
    }

    fileprivate func receive(_ kind: String, _ payload: Any?) {
        switch kind {
        case "ready":
            ready = true
            reload()
        case "editorContext":
            webView.editorContext = payload as? Bool == true
            if webView.editorContext && auxiliaryFocus {
                auxiliaryFocus = false
                toolbarChanged?()
            }
        case "auxiliaryFocus":
            auxiliaryFocus = payload as? Bool == true
            toolbarChanged?()
        case "tableEditing":
            tableEditing = payload as? Bool == true
            if tableEditing {
                showStats = false
                showIndex = false
            }
            toolbarChanged?()
        case "stats":
            if let value = WritingStats(payload), stats != value { stats = value }
        case "selectionStats":
            let value = WritingStats(payload)
            if selectionStats != value { selectionStats = value }
        case "imageImport":
            if payload as? Bool == true { importingImages = true }
            else { finishImageImport() }
        case "changes":
            guard let edits = payload as? [[String:Any]], document?.apply(edits) == true else {
                errorText = "文本同步异常。请保留当前窗口，先拷贝修改内容。"
                return
            }
        case "index":
            if let payload, let data = try? JSONSerialization.data(withJSONObject: payload),
               let items = try? JSONDecoder().decode([OutlineEntry].self, from: data) {
                headings = items
            }
        case "position":
            if let line = payload as? Int, line != currentLine { currentLine = line }
        case "editChart":
            guard let line = payload as? Int, line > 0, mode == .read || mode == .split else { return }
            if mode == .read { switchTo(.source) }
            jump(line)
        case "printReady":
            guard mode == .pdf, let payload = payload as? [String: Any],
                  payload["request"] as? Int == printRequest else { return }
            guard let data = try? JSONSerialization.data(withJSONObject: payload),
                  let plan = try? JSONDecoder().decode(PagePlan.self, from: data) else {
                exporting = false
                errorText = "无法读取分页信息。"
                return
            }
            printing?.cancel()
            let style = pdfStyle
            printing = Task { [weak self] in
                guard let self else { return }
                do {
                    let bookmarks = plan.bookmarks(for: style)
                    let pages = try await plan.compose(in: webView, style: style, bookmarks: bookmarks)
                    try Task.checkCancellation()
                    let source = document?.contents ?? ""
                    let bytes = await Task.detached(priority: .userInitiated) {
                        PDFText.preservingCharacters(in: pages, source: source)
                    }.value
                    try Task.checkCancellation()
                    guard let pdf = PDFDocument(data: bytes), pdf.pageCount > 0 else {
                        throw CocoaError(.fileReadCorruptFile)
                    }
                    guard printRequest == plan.request else { return }
                    pdfNavigation.prepare(plan, bookmarks: bookmarks, document: pdf)
                    pdfIssues = plan.issues
                    pdfTail = plan.tail
                    pdfData = bytes
                    preview = pdf
                    toolbarChanged?()
                    if exporting { exporting = false; exportPDF() }
                } catch {
                    if !Task.isCancelled {
                        exporting = false
                        errorText = "无法生成 PDF。" + error.localizedDescription
                    }
                }
            }
        case "failure":
            exporting = false
            errorText = payload as? String ?? "文档渲染失败"
        default: break
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        if url?.scheme == "sunpig", url?.host == "app", url?.path == "/index.html" {
            decisionHandler(.allow)
            return
        }
        if action.navigationType == .linkActivated, let url,
           ["https","http","mailto"].contains(url.scheme?.lowercased() ?? "") {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        errorText = error.localizedDescription
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        start()
        if importingImages {
            errorText = "编辑器重新加载，图片导入已中断。请检查文档内容。"
            finishImageImport()
        }
    }

    func exportPDF() {
        guard ready, !tableEditing, let window = webView.window else { return }
        guard let pdfData else {
            exporting = true
            if mode != .pdf || errorText != nil { switchTo(.pdf) }
            return
        }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.pdf]
        panel.nameFieldStringValue = (document?.fileURL?.deletingPathExtension().lastPathComponent ?? "未命名") + ".pdf"
        panel.beginSheetModal(for: window) { result in
            guard result == .OK, let url = panel.url else { return }
            do { try pdfData.write(to: url, options: .atomic) }
            catch { NSApp.presentError(error) }
        }
    }
}
