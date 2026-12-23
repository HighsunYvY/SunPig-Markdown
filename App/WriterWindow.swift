import SwiftUI
import AppKit
import PDFKit
import WebKit

private struct WebSurface: NSViewRepresentable {
    let web: WKWebView
    func makeNSView(context: Context) -> WKWebView { web }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}

private struct PDFSurface: NSViewRepresentable {
    let pdf: PDFDocument
    func makeNSView(context: Context) -> PDFView {
        let surface = PDFView()
        surface.displayMode = .singlePageContinuous
        surface.displayDirection = .vertical
        surface.displaysPageBreaks = true
        surface.autoScales = true
        return surface
    }
    func updateNSView(_ view: PDFView, context: Context) {
        if view.document !== pdf { view.document = pdf }
    }
}

private struct Workspace: View {
    @ObservedObject var editor: EditorSession
    @State private var showImportProgress = false

    var body: some View {
        ZStack {
            WebSurface(web: editor.webView)
                .allowsHitTesting(editor.mode != .pdf)
            WaveOutline(entries: editor.headings, currentLine: editor.currentLine,
                        showIndex: $editor.showIndex, onJump: { editor.jump($0) })
                .opacity(editor.mode == .pdf || editor.tableEditing ? 0 : 1)
                .allowsHitTesting(editor.mode != .pdf && !editor.tableEditing)
            if editor.mode == .pdf {
                if let pdf = editor.preview { PDFSurface(pdf: pdf) }
                else {
                    Color(nsColor: .windowBackgroundColor)
                    ProgressView("正在完成 A4 排版…").controlSize(.small)
                }
            }
            if let error = editor.errorText {
                VStack(alignment: .leading, spacing: 12) {
                    Text(error).lineLimit(6).textSelection(.enabled)
                    Button("关闭") {
                        editor.errorText = nil
                        if editor.mode == .pdf { editor.switchTo(.live) }
                    }
                }
                .frame(maxWidth: 350, alignment: .leading)
                .padding(18)
                .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 16))
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if editor.mode != .pdf, !editor.tableEditing, let stats = editor.stats {
                StatisticsButton(editor: editor, total: stats)
                    .padding(.trailing, 16).padding(.bottom, 14)
            }
        }
        .overlay(alignment: .bottom) {
            if showImportProgress {
                ProgressView("正在导入图片…")
                    .controlSize(.small)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .glassEffect(.regular, in: Capsule())
                    .padding(.bottom, 16)
                    .allowsHitTesting(false)
            }
        }
        .task(id: editor.importingImages) {
            showImportProgress = false
            guard editor.importingImages else { return }
            do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
            showImportProgress = true
        }
        .frame(minWidth: 510, minHeight: 370)
    }
}

@MainActor
final class WriterWindow: NSWindowController, NSToolbarDelegate, NSMenuItemValidation {
    private let editor: EditorSession
    private let insertItem = NSMenuToolbarItem(itemIdentifier: .init("insert"))
    private let modeItem = NSMenuToolbarItem(itemIdentifier: .init("mode"))
    private let backItem = NSToolbarItem(itemIdentifier: .init("back"))
    private let paperItem = NSToolbarItem(itemIdentifier: .init("paper"))
    private let appearanceItem = NSMenuToolbarItem(itemIdentifier: .init("appearance"))
    private let indexItem = NSToolbarItem(itemIdentifier: .init("outline"))
    private let pdfItem = NSToolbarItem(itemIdentifier: .init("export"))
    private var items: [NSToolbarItem] { [indexItem, backItem, insertItem, modeItem, paperItem, appearanceItem, pdfItem] }

    init(_ editor: EditorSession) {
        self.editor = editor
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1040, height: 760),
                              styleMask: [.titled,.closable,.resizable,.miniaturizable,.fullSizeContentView],
                              backing: .buffered, defer: false)
        super.init(window: window)
        let host = NSHostingController(rootView: Workspace(editor: editor))
        host.sizingOptions = [.minSize]
        window.contentViewController = host
        window.title = "SunPig Markdown"
        window.toolbarStyle = .unified
        window.titlebarSeparatorStyle = .none
        window.minSize = NSSize(width: 540,height: 420)
        configure(indexItem, "章节索引", "list.bullet.indent", #selector(showOutline(_:)))
        configure(backItem, "返回上一处", "chevron.left", #selector(goBack(_:)))
        configure(paperItem, "切换纸张宽度", "doc", #selector(togglePaper(_:)))
        configure(pdfItem, "导出 PDF", "square.and.arrow.up", #selector(exportPDF(_:)))
        insertItem.label = "插入"
        insertItem.toolTip = "插入或编辑表格，插入公式"
        insertItem.image = NSImage(systemSymbolName: "plus.circle", accessibilityDescription: "插入")
        let insertMenu = NSMenu(title: "插入")
        EditingMenu.insert(insertMenu)
        insertItem.menu = toolbarMenu(insertMenu)
        insertItem.showsIndicator = false
        insertItem.autovalidates = false
        modeItem.autovalidates = false
        appearanceItem.label = "外观"
        appearanceItem.toolTip = "外观"
        appearanceItem.image = NSImage(systemSymbolName: "circle.lefthalf.filled", accessibilityDescription: "外观")
        appearanceItem.menu = toolbarMenu(AppearanceSettings.shared.makeMenu())
        appearanceItem.showsIndicator = false
        modeItem.showsIndicator = true
        let modes = NSMenu(title: "模式")
        for (i, mode) in WritingMode.allCases.enumerated() {
            let item = NSMenuItem(title: mode.title, action: #selector(choose(_:)), keyEquivalent: String(i+1))
            item.image = NSImage(systemSymbolName: mode.symbol, accessibilityDescription: mode.title)
            item.target = self
            item.tag = i
            modes.addItem(item)
        }
        modeItem.menu = toolbarMenu(modes)
        editor.toolbarChanged = { [weak self] in self?.sync() }
        sync()
        let toolbar = NSToolbar(identifier: "SunPigToolbar")
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        window.toolbar = toolbar
        if !window.setFrameUsingName("SunPigWritingWindow") {
            let space = window.screen?.visibleFrame.size ?? NSSize(width: 1040, height: 810)
            window.setContentSize(NSSize(width: min(1040, space.width - 36),
                                         height: min(760, space.height - 68)))
            window.center()
        }
        window.setFrameAutosaveName("SunPigWritingWindow")
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    private func toolbarMenu(_ menu: NSMenu) -> NSMenu {
        // A toolbar pull-down uses its first item as the button title.
        let title = NSMenuItem(title: menu.title, action: nil, keyEquivalent: "")
        title.isHidden = true
        menu.insertItem(title, at: 0)
        return menu
    }

    private func configure(_ item: NSToolbarItem, _ label: String, _ icon: String, _ action: Selector) {
        item.label = label
        item.toolTip = label
        item.image = NSImage(systemSymbolName: icon, accessibilityDescription: label)
        item.target = self
        item.action = action
        item.autovalidates = false
    }

    private func sync() {
        modeItem.label = editor.mode.title
        modeItem.toolTip = editor.mode.title
        modeItem.image = NSImage(systemSymbolName: editor.mode.symbol, accessibilityDescription: editor.mode.title)
        for item in modeItem.menu.items where item.action == #selector(choose(_:)) {
            item.state = WritingMode.allCases[item.tag] == editor.mode ? .on : .off
        }
        let available = editor.ready && !editor.tableEditing
        insertItem.isEnabled = editor.canEdit
        modeItem.isEnabled = available
        pdfItem.isEnabled = available
        indexItem.isEnabled = available && editor.mode != .pdf
        backItem.isEnabled = indexItem.isEnabled && editor.canGoBack
        paperItem.isEnabled = indexItem.isEnabled && editor.mode != .split
        paperItem.image = NSImage(systemSymbolName: editor.paper ? "doc.text" : "arrow.left.and.right",
                                  accessibilityDescription: "切换纸张宽度")
        paperItem.toolTip = editor.paper ? "纸张宽度 · 切换至自适应" : "自适应 · 切换至纸张宽度"
    }

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [indexItem.itemIdentifier,backItem.itemIdentifier,.flexibleSpace,
         insertItem.itemIdentifier,modeItem.itemIdentifier,paperItem.itemIdentifier,appearanceItem.itemIdentifier,pdfItem.itemIdentifier]
    }
    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar)
    }
    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier,
                 willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        items.first { $0.itemIdentifier == id }
    }

    @objc func choose(_ sender: NSMenuItem) {
        guard WritingMode.allCases.indices.contains(sender.tag) else { return }
        editor.switchTo(WritingMode.allCases[sender.tag])
    }
    @objc func showOutline(_ sender: Any?) {
        if editor.mode != .pdf { editor.showIndex.toggle() }
    }
    @objc func togglePaper(_ sender: Any?) {
        guard editor.mode != .pdf && editor.mode != .split else { return }
        editor.paper.toggle()
        editor.switchTo(editor.mode)
    }
    @objc func goBack(_ sender: Any?) { if editor.mode != .pdf { editor.back() } }
    @objc func exportPDF(_ sender: Any?) { editor.exportPDF() }
    @objc func showStatistics(_ sender: Any?) { editor.showStats.toggle() }
    @objc func performEditorAction(_ sender: NSMenuItem) {
        if let action = sender.representedObject as? String { editor.command(action) }
    }
    @objc func performHistory(_ sender: NSMenuItem) {
        guard let action = sender.representedObject as? String else { return }
        // WebKit's own undo stack does not record CodeMirror transactions.
        if editor.canEdit && window?.firstResponder === editor.webView {
            editor.command(action)
        } else {
            NSApp.sendAction(NSSelectorFromString(action + ":"), to: nil, from: sender)
        }
    }
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(performHistory(_:)) {
            return editor.ready && editor.mode != .read && editor.mode != .pdf
        }
        guard editor.ready, !editor.tableEditing else { return false }
        switch item.action {
        case #selector(performEditorAction(_:)):
            guard let action = item.representedObject as? String else { return false }
            return editor.canEdit || EditingMenu.searches.contains(action)
        case #selector(showStatistics(_:)): return editor.stats != nil && editor.mode != .pdf
        case #selector(goBack(_:)): return backItem.isEnabled
        case #selector(showOutline(_:)): return indexItem.isEnabled
        case #selector(togglePaper(_:)): return paperItem.isEnabled
        default: return true
        }
    }
}
