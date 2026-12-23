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
private final class Messages: NSObject, WKScriptMessageHandler {
    weak var receiver: EditorSession?
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.scheme == "sunpig",
              let body = message.body as? [String:Any], let kind = body["kind"] as? String else { return }
        receiver?.receive(kind, body["payload"])
    }
}

@MainActor
final class EditorSession: NSObject, ObservableObject, WKNavigationDelegate {
    weak var document: MarkdownDocument?
    let resources = LocalResources()
    let webView: WKWebView
    @Published var headings: [OutlineEntry] = []
    @Published var currentLine = 1
    @Published var showIndex = false
    @Published var mode: WritingMode = .live
    @Published var paper = true
    @Published var ready = false
    @Published var errorText: String?
    @Published var preview: PDFDocument?
    private var pdfData: Data?
    private var exporting = false
    private var printing: Task<Void, Never>?
    private var backStack: [Int] = []
    var toolbarChanged: (() -> Void)?
    var canGoBack: Bool { !backStack.isEmpty }

    init(document: MarkdownDocument) {
        self.document = document
        let config = WKWebViewConfiguration()
        let handler = Messages()
        config.userContentController.add(handler, name: "documentBridge")
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(resources, forURLScheme: "sunpig")
        config.setURLSchemeHandler(resources, forURLScheme: "sunpig-asset")
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        resources.documentFolder = document.fileURL?.deletingLastPathComponent()
        handler.receiver = self
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = false
    }

    func start() {
        errorText = nil
        ready = false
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
        call("window.sunpig.command(action)", ["action":name])
    }

    func switchTo(_ next: WritingMode) {
        guard ready else { return }
        printing?.cancel()
        mode = next
        if next != .pdf { exporting = false }
        preview = nil
        pdfData = nil
        errorText = nil
        toolbarChanged?()
        call("window.sunpig.switchMode(mode, paper)", ["mode": next.rawValue, "paper":paper])
        if next != .pdf { webView.window?.makeFirstResponder(webView) }
    }

    func jump(_ line: Int, remember: Bool = true) {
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
        case "printReady":
            guard mode == .pdf, let payload,
                  let data = try? JSONSerialization.data(withJSONObject: payload),
                  let plan = try? JSONDecoder().decode(PagePlan.self, from: data) else { return }
            printing?.cancel()
            printing = Task { [weak self] in
                guard let self else { return }
                do {
                    let pages = try await plan.compose(in: webView)
                    let source = document?.contents ?? ""
                    let bytes = await Task.detached(priority: .userInitiated) {
                        PDFText.preservingCharacters(in: pages, source: source)
                    }.value
                    try Task.checkCancellation()
                    guard let pdf = PDFDocument(data: bytes), pdf.pageCount > 0 else {
                        throw CocoaError(.fileReadCorruptFile)
                    }
                    pdfData = bytes
                    preview = pdf
                    if exporting { exporting = false; exportPDF() }
                } catch {
                    if !Task.isCancelled {
                        exporting = false
                        errorText = "无法生成 PDF。" + error.localizedDescription
                    }
                }
            }
        case "failure":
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
    }

    func exportPDF() {
        guard ready, let window = webView.window else { return }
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
