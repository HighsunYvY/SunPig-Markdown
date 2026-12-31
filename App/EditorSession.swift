import AppKit
import Combine
import WebKit
import PDFKit
import UniformTypeIdentifiers

enum SidebarTab { case files, outline }

enum WritingMode: String, CaseIterable {
    case live, source, split, read, pdf
    var isEditable: Bool { self != .read && self != .pdf }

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
    private let layoutEngine = LayoutEngine()

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.scheme == "sunpig",
              let body = message.body as? [String:Any], let kind = body["kind"] as? String else { return }
        receiver?.receive(kind, body["payload"])
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.absoluteString == LocalResources.editorURL.absoluteString,
              let receiver, message.webView === receiver.webView else {
            replyHandler(nil, "编辑器请求不可用。")
            return
        }
        switch message.name {
        case "layoutBridge":
            guard let payload = message.body as? String else {
                replyHandler(nil, "分页请求不可用。"); return
            }
            // Independent chart and math requests may overlap. Render revisions
            // discard stale responses without cancelling unrelated requests.
            Task { [layoutEngine] in
                do {
                    let result = try await layoutEngine.solve(payload)
                    try Task.checkCancellation()
                    replyHandler(result, nil)
                } catch let failure as LayoutFailure {
                    replyHandler(nil, failure.message)
                } catch is CancellationError {
                    replyHandler(nil, "分页请求已过期。")
                } catch PageSolver.Failure.noRoom {
                    replyHandler(nil, "正文区域过小，请调整纸张、页边距或超高内容。")
                } catch {
                    replyHandler(nil, "无法读取分页尺寸，请重新排版。")
                }
            }
        case "localFiles":
            guard let info = message.body as? [String:String] else {
                replyHandler(nil, "文件请求不可用。"); return
            }
            Task {
                do { replyHandler(try await receiver.local(info), nil) }
                catch { replyHandler(nil, error.localizedDescription) }
            }
        case "chartBridge":
            guard receiver.mode == .read || receiver.mode == .split,
                  let request = message.body as? [String:String], let kind = request["kind"],
                  let data = request["data"], receiver.copyChart(kind: kind, data: data) else {
                replyHandler(nil, "复制失败，请减少选定的数据或图形。")
                return
            }
            replyHandler(true, nil)
        case "imageBridge":
            guard let encoded = message.body as? String,
                  encoded.utf8.count <= 4 * (LocalResources.maxImageBytes / 3) else {
                replyHandler(nil, "无法接收图片，请检查文件大小。")
                return
            }
            Task {
                do { replyHandler(try await receiver.importImage(encoded), nil) }
                catch { replyHandler(nil, error.localizedDescription) }
            }
        default:
            replyHandler(nil, "编辑器请求不可用。")
        }
    }
}

@MainActor
final class EditorSession: NSObject, ObservableObject, WKNavigationDelegate, NSGestureRecognizerDelegate {
    weak var document: MarkdownDocument?
    let resources = LocalResources()
    let webView: WritingWebView
    @Published var headings: [OutlineEntry] = []
    @Published var currentLine = 1
    @Published var showIndex = false
    @Published var projectRoot: URL?
    @Published var sidebarTab: SidebarTab = .outline
    @Published var outlineFocus = 0
    @Published var outlineBookmarks = Set<OutlineBookmark>()
    @Published var sidebarVisible = false {
        didSet {
            guard oldValue != sidebarVisible else { return }
            if sidebarVisible { showIndex = false }
            toolbarChanged?()
        }
    }
    var inWorkspace: Bool { sidebarVisible && mode == .split }
    // Screen-only magnification belongs to this window, never to the print layout.
    private static let previewRange: ClosedRange<CGFloat> = 0.5...4
    private static let zoomSteps: [CGFloat] = [
        previewRange.lowerBound, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, previewRange.upperBound
    ]
    private var canZoomPreview: Bool { ready && mode == .split && !blockEditing }
    @Published private(set) var previewZoom: CGFloat = 1
    private var splitFraction: CGFloat = 0.5
    private var pinch: (scale: CGFloat, point: CGPoint)?
    private var pinchID = 0
    @Published var showStats = false
    @Published private(set) var stats: WritingStats?
    @Published private(set) var selectionStats: WritingStats?
    @Published private(set) var blockEditing = false
    private(set) var previewEditing = false
    private var auxiliaryFocus = false
    var canEdit: Bool {
        ready && !blockEditing && !auxiliaryFocus && mode.isEditable
            && !(webView.window?.firstResponder is NSTextView)
    }
    @Published var mode: WritingMode = .live
    @Published var paper = true
    @Published var ready = false
    @Published var errorText: String?
    private var usesChartPlaceholders = false

    var missingPDFPreview: Bool { mode == .pdf && preview == nil }

    var errorLine: Int? {
        guard let match = errorText?.firstMatch(of: #/第\s*([1-9][0-9]*)\s*行/#) else { return nil }
        return Int(match.1)
    }

    var chartFailure: Bool {
        missingPDFPreview && errorText?.contains("行的图表未能生成") == true
    }

    func inspectError(_ line: Int) {
        guard ready else { return }
        switchTo(.source)
        jump(line)
    }

    func retryRendering() {
        errorText = nil
        if !ready { start() }
        else if mode == .pdf { switchTo(.pdf) }
    }
    @Published private(set) var preview: PDFDocument?
    @Published private(set) var report: ReportSettings
    var pdfStyle: PDFStyle { report.style }
    @Published private(set) var progress: String?
    @Published private(set) var writingRange = false
    private var pdfPlan: PagePlan?
    private var pendingSettings: Task<Void, Never>?
    private var progressDelay: Task<Void, Never>?
    let pdfNavigation = PDFNavigation()
    var pdfQuality: PagePlan.Quality? { pdfPlan?.quality }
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
    private let pasteboard: NSPasteboard

    init(document: MarkdownDocument, pasteboard: NSPasteboard = .general) {
        self.document = document
        report = ReportSettings.forDocument(document.fileURL)
        self.pasteboard = pasteboard
        let config = WKWebViewConfiguration()
        let handler = Messages()
        config.userContentController.add(handler, name: "documentBridge")
        for name in ["layoutBridge", "imageBridge", "chartBridge", "localFiles"] {
            config.userContentController.addScriptMessageHandler(handler, contentWorld: .page, name: name)
        }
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
        webView.allowsMagnification = false
        let magnifier = NSMagnificationGestureRecognizer(target: self, action: #selector(magnifyPreview(_:)))
        magnifier.delegate = self
        webView.addGestureRecognizer(magnifier)
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: NSGestureRecognizer) -> Bool {
        canZoomPreview
    }

    // WebKit keeps its own recognizer installed even with whole-page zoom off.
    func gestureRecognizer(_ gestureRecognizer: NSGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: NSGestureRecognizer) -> Bool {
        otherGestureRecognizer is NSMagnificationGestureRecognizer
    }

    func nextPreviewZoom(_ direction: Int) -> CGFloat? {
        guard canZoomPreview else { return nil }
        if direction == 0 { return 1 }
        if direction > 0 { return Self.zoomSteps.first { $0 > previewZoom } }
        return Self.zoomSteps.last { $0 < previewZoom }
    }

    func stepPreviewZoom(_ direction: Int) {
        if let scale = nextPreviewZoom(direction) { setPreviewZoom(scale) }
    }

    private func setPreviewZoom(_ value: CGFloat, at point: CGPoint? = nil) {
        guard canZoomPreview, value.isFinite else { return }
        let scale = min(Self.previewRange.upperBound, max(Self.previewRange.lowerBound, value))
        guard scale != previewZoom else { return }
        previewZoom = scale
        call("window.sunpig.zoomPreview(scale, point, gesture)", [
            "scale": scale, "point": point.map { [$0.x, $0.y] } ?? [], "gesture": point == nil ? 0 : pinchID
        ])
    }

    @objc private func magnifyPreview(_ gesture: NSMagnificationGestureRecognizer) {
        let location = gesture.location(in: webView)
        let point = CGPoint(x: location.x, y: webView.isFlipped ? location.y : webView.bounds.height - location.y)
        updatePinch(gesture.state, at: point, magnification: gesture.magnification)
    }

    private func updatePinch(_ state: NSGestureRecognizer.State, at point: CGPoint, magnification: CGFloat) {
        if state == .began {
            pinch = nil
            let left = webView.bounds.width * splitFraction
            guard canZoomPreview, point.x > left, webView.bounds.contains(point) else { return }
            pinchID += 1
            pinch = (previewZoom, CGPoint(x: point.x - left, y: point.y))
        }
        guard let start = pinch else { return }
        if state == .ended || state == .cancelled || state == .failed { pinch = nil }
        if state == .cancelled { setPreviewZoom(start.scale, at: start.point) }
        else if state == .began || state == .changed || state == .ended {
            setPreviewZoom(start.scale * (1 + magnification), at: start.point)
        }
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
        guard let document, ready, mode.isEditable else { throw CocoaError(.userCancelled) }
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
        resources.resetData()
        guard ready else { return }
        call("window.sunpig.refreshResources()")
        if mode == .pdf { switchTo(.pdf) }
    }

    func start() {
        printing?.cancel()
        printRequest += 1
        errorText = nil
        ready = false
        blockEditing = false
        previewEditing = false
        auxiliaryFocus = false
        stats = nil
        selectionStats = nil
        toolbarChanged?()
        webView.load(URLRequest(url: LocalResources.editorURL))
        DispatchQueue.main.asyncAfter(deadline: .now() + 12) { [weak self] in
            guard let self, !ready, errorText == nil else { return }
            errorText = "编辑器加载超时。请检查应用资源是否完整。"
        }
    }

    func reload() {
        guard ready, let document else { return }
        resources.resetData()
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
        guard ready, !blockEditing else { return }
        if EditingMenu.searches.contains(name) {
            if !mode.isEditable { switchTo(.source) }
        } else if !canEdit { return }
        if name == "fold" && mode != .source { switchTo(.source) }
        if name == "attachments" { chooseAttachments(); return }
        if name == "chartFile" { EditingMenu.chooseChartFile(self); return }
        call("window.sunpig.command(action)", ["action":name])
    }

    func setPDFStyle(_ style: PDFStyle) {
        guard ready, !blockEditing, style != pdfStyle else { return }
        var settings = report
        settings.style = style
        apply(settings)
    }

    func inheritWorkspace(from source: EditorSession) {
        let next: WritingMode = source.mode.isEditable ? source.mode : .live
        report.facing = source.report.facing
        // A newly opened document may still be loading its WebView.
        if ready { switchTo(next) } else { mode = next }
    }

    func apply(_ settings: ReportSettings, debounce: Bool = false, openSplit: Bool = false) {
        guard settings.valid, !blockEditing, !writingRange else { return }
        pendingSettings?.cancel()
        let previous = report
        report = settings
        report.info.normalize()
        if previous.style != report.style { PDFStyle.preferred = report.style }
        func update() {
            report.store(for: document?.fileURL)
            pendingSettings = nil
            guard ready else { return }
            if openSplit && mode != .split { switchTo(.split) }
            else if mode == .pdf { switchTo(.pdf) }
            else {
                toolbarChanged?()
                call("window.sunpig.updateLayout(paper, layout)",
                     ["paper": paper, "layout": report.layout(request: printRequest, compact: false)])
            }
        }
        if debounce {
            pendingSettings = Task { [weak self] in
                do { try await Task.sleep(for: .milliseconds(280)) } catch { return }
                guard let self, !self.blockEditing else { return }
                update()
            }
        } else { update() }
    }

    private func beginProgress(_ value: String) {
        progressDelay?.cancel()
        progress = nil
        progressDelay = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(320)) } catch { return }
            self?.progress = value
        }
    }

    private func endProgress() {
        progressDelay?.cancel()
        progressDelay = nil
        progress = nil
        writingRange = false
    }

    func cancelPrint() {
        printing?.cancel()
        exporting = false
        endProgress()
        if missingPDFPreview { switchTo(returnMode) }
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

    func switchTo(_ next: WritingMode, compact: Bool = false, chartPlaceholders: Bool = false) {
        guard ready, !blockEditing else { return }
        if pendingSettings != nil {
            pendingSettings?.cancel()
            pendingSettings = nil
            report.store(for: document?.fileURL)
        }
        if next == .pdf { showStats = false; showIndex = false }
        if importingImages && !next.isEditable {
            requestedMode = next
            return
        }
        requestedMode = nil
        printing?.cancel()
        endProgress()
        if next == .pdf { beginProgress("正在排版 · " + pdfStyle.title) }
        pdfPlan = nil
        printRequest += 1
        if mode.isEditable { returnMode = mode }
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
        usesChartPlaceholders = next == .pdf && chartPlaceholders
        var layout = report.layout(request: printRequest, compact: compact)
        layout["chartPlaceholders"] = usesChartPlaceholders
        pinch = nil
        call("window.sunpig.switchMode(mode, paper, layout, zoom)",
             ["mode": next.rawValue, "paper": paper, "layout": layout, "zoom": previewZoom])
        if next != .pdf { webView.window?.makeFirstResponder(webView) }
    }

    func jump(_ line: Int, remember: Bool = true) {
        guard !blockEditing else { return }
        if mode == .pdf { pdfNavigation.jump(line); return }
        if remember && currentLine != line {
            backStack.append(currentLine)
            if backStack.count > 100 { backStack.remove(at: 1) }
        }
        if mode != .read { webView.window?.makeFirstResponder(webView) }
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
        case "splitFraction":
            if let fraction = payload as? Double, fraction > 0, fraction < 1 {
                splitFraction = CGFloat(fraction)
            }
        case "editorContext":
            webView.editorContext = payload as? Bool == true
            if webView.editorContext && auxiliaryFocus {
                auxiliaryFocus = false
                toolbarChanged?()
            }
        case "previewEditing":
            previewEditing = payload as? Bool == true
        case "auxiliaryFocus":
            auxiliaryFocus = payload as? Bool == true
            toolbarChanged?()
        case "blockEditing":
            blockEditing = payload as? Bool == true
            if blockEditing {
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
                endProgress()
                errorText = "无法读取分页信息。"
                return
            }
            printing?.cancel()
            let settings = report
            printing = Task { [weak self] in
                guard let self else { return }
                do {
                    let bookmarks = plan.bookmarks(in: settings.format)
                    let pages = try await plan.compose(in: webView, settings: settings, bookmarks: bookmarks) { done, total in
                        if self.progress != nil { self.progress = "正在生成 PDF · \(done) / \(total)" }
                    }
                    try Task.checkCancellation()
                    let source = document?.contents ?? ""
                    let (bytes, notices) = await Task.detached(priority: .userInitiated) {
                        (PDFText.preservingCharacters(in: pages, source: source, plan: plan, info: settings.info),
                         GlyphCheck.issues(in: plan.glyphs ?? [], format: settings.format))
                    }.value
                    try Task.checkCancellation()
                    guard let pdf = PDFDocument(data: bytes), pdf.pageCount > 0 else {
                        throw CocoaError(.fileReadCorruptFile)
                    }
                    guard printRequest == plan.request else { return }
                    pdfNavigation.prepare(plan, format: settings.format, bookmarks: bookmarks, document: pdf)
                    pdfIssues = Array((plan.issues + notices).prefix(20))
                    pdfTail = plan.tail
                    pdfPlan = plan
                    endProgress()
                    pdfData = bytes
                    preview = pdf
                    toolbarChanged?()
                    if exporting { exporting = false; exportPDF() }
                } catch {
                    if !Task.isCancelled {
                        exporting = false
                        endProgress()
                        errorText = "无法生成 PDF。" + error.localizedDescription
                    }
                }
            }
        case "failure":
            exporting = false
            endProgress()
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
        guard ready, !blockEditing, !writingRange, let window = webView.window else { return }
        guard let pdfData, let pdfPlan, pendingSettings == nil else {
            exporting = true
            if mode != .pdf || errorText != nil || pendingSettings != nil { switchTo(.pdf) }
            return
        }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.pdf]
        panel.directoryURL = ExportLocation.directory(for: document?.fileURL)
        panel.nameFieldStringValue = (document?.fileURL?.deletingPathExtension().lastPathComponent ?? "未命名") + ".pdf"
        if usesChartPlaceholders {
            panel.message = "此预览中有图表未生成，导出的 PDF 会保留相应的占位提示。"
        }
        let control = PageRangeControl(pdfPlan.slices.count)
        if pdfPlan.slices.count > 1 {
            panel.delegate = control
            panel.accessoryView = control.view
        }
        panel.beginSheetModal(for: window) { [weak self] result in
            guard let self, result == .OK, let url = panel.url, let range = control.range else { return }
            guard printRequest == pdfPlan.request, mode == .pdf, pendingSettings == nil else {
                errorText = "排版已更新，请重新选择导出页码。"
                return
            }
            if range == pdfPlan.slices.indices {
                do {
                    try pdfData.write(to: url, options: .atomic)
                    ExportLocation.record(url)
                } catch { NSApp.presentError(error) }
                return
            }
            writingRange = true
            beginProgress("正在导出所选页面")
            printing = Task {
                do {
                    let bytes = try await self.selectedPages(pdfPlan, range: range)
                    try Task.checkCancellation()
                    try bytes.write(to: url, options: .atomic)
                    ExportLocation.record(url)
                } catch {
                    if !Task.isCancelled { self.errorText = "无法导出所选页面。" + error.localizedDescription }
                }
                if !Task.isCancelled { self.endProgress() }
            }
        }
    }

    // Reuse measured pages and the exact data snapshot. Re-composing only the
    // requested pages removes links to omitted targets without rasterization.
    func selectedPages(_ plan: PagePlan, range: Range<Int>) async throws -> Data {
        guard plan.request == printRequest, mode == .pdf else { throw CancellationError() }
        let settings = report
        let bytes = try await plan.compose(in: webView, settings: settings,
            bookmarks: plan.bookmarks(in: settings.format), range: range) { done,total in
            if self.progress != nil { self.progress = "正在导出 · \(done) / \(total)" }
        }
        try Task.checkCancellation()
        let source = document?.contents ?? ""
        return await Task.detached(priority: .userInitiated) {
            PDFText.preservingCharacters(in: bytes, source: source, plan: plan, info: settings.info, range: range)
        }.value
    }
}
