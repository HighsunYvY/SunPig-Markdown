import SwiftUI
import AppKit
import PDFKit
import WebKit

private struct WebSurface: NSViewRepresentable {
    let web: WKWebView
    func makeNSView(context: Context) -> WKWebView { web }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}

private struct Workspace: View {
    @ObservedObject var editor: EditorSession
    @ObservedObject var navigation: PDFNavigation
    @State private var showImportProgress = false

    var body: some View {
        if editor.showFolder, let root = editor.projectRoot {
            HSplitView {
                ManuscriptFolder(root: root, current: editor.document?.fileURL,
                    close: { editor.showFolder = false }, choose: editor.chooseProject)
                    .id(root)
                writingSurface
            }
        } else { writingSurface }
    }

    private var writingSurface: some View {
        ZStack {
            WebSurface(web: editor.webView)
                .allowsHitTesting(editor.mode != .pdf)
            if editor.mode == .pdf {
                if let pdf = editor.preview {
                    PDFSurface(pdf: pdf, navigation: navigation)
                } else { Color(nsColor: .textBackgroundColor) }
                if let status = editor.progress {
                    HStack(spacing: 12) {
                        ProgressView().controlSize(.small)
                        Text(status).monospacedDigit()
                        Button("取消", action: editor.cancelPrint)
                    }
                    .padding(12)
                    .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 14))
                }
            }
            WaveOutline(entries: editor.headings, currentLine: editor.mode == .pdf ? navigation.line : editor.currentLine,
                        overPaper: editor.mode == .pdf && navigation.outlineOverPaper,
                        showIndex: $editor.showIndex, onJump: { editor.jump($0) })
                .opacity((editor.mode == .pdf && editor.preview == nil) || editor.tableEditing ? 0 : 1)
                .allowsHitTesting((editor.mode != .pdf || editor.preview != nil) && !editor.tableEditing)
            if let error = editor.errorText {
                VStack(alignment: .leading, spacing: 12) {
                    Text(error).lineLimit(6).textSelection(.enabled)
                    if editor.chartFailure {
                        Text("可返回源码修正，或在本次预览中用提示代替出错的图表。原文和数据保持不变。")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                    HStack {
                        Button("关闭") {
                            editor.errorText = nil
                            if editor.mode == .pdf && editor.preview == nil { editor.cancelPrint() }
                        }
                        if !editor.ready || (editor.mode == .pdf && editor.preview == nil) {
                            Button("重试", action: editor.retryRendering)
                        }
                        if let line = editor.errorLine, editor.ready {
                            Button("查看第 \(line) 行") { editor.inspectError(line) }
                        }
                    }
                    if editor.chartFailure {
                        HStack {
                            Button("重新读取图表数据") { editor.refreshResources() }
                            Button("保留占位并预览") { editor.switchTo(.pdf, chartPlaceholders: true) }
                        }
                    }
                }
                .frame(maxWidth: 350, alignment: .leading)
                .padding(18)
                .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 16))
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if editor.mode == .pdf, let pdf = editor.preview {
                PDFControls(navigation: navigation, count: pdf.pageCount, issues: editor.pdfIssues,
                            tail: editor.pdfTail, compact: editor.toggleCompactTail, edit: editor.editFromPDF)
                    .padding(.trailing, 16).padding(.bottom, 14)
            } else if editor.mode != .pdf, !editor.tableEditing, let stats = editor.stats {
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
    private var inspector: LayoutPanel?
    private let settingsItem = NSToolbarItem(itemIdentifier: .init("settings"))
    private let pdfItem = NSToolbarItem(itemIdentifier: .init("export"))
    private let styleItem = NSToolbarItem(itemIdentifier: .init("pdfStyle"))
    private lazy var styleControl = NSSegmentedControl(labels: PDFStyle.allCases.map(\.title),
        trackingMode: .selectOne, target: self, action: #selector(changeStyle(_:)))
    private var items: [NSToolbarItem] {
        [indexItem, backItem, insertItem, modeItem, paperItem, appearanceItem, settingsItem, pdfItem, styleItem]
    }

    init(_ editor: EditorSession) {
        self.editor = editor
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1040, height: 760),
                              styleMask: [.titled,.closable,.resizable,.miniaturizable,.fullSizeContentView],
                              backing: .buffered, defer: false)
        super.init(window: window)
        let host = NSHostingController(rootView: Workspace(editor: editor, navigation: editor.pdfNavigation))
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
        configure(settingsItem, "排版与导出", "slider.horizontal.3", #selector(layoutOptions(_:)))
        settingsItem.visibilityPriority = .high
        pdfItem.visibilityPriority = .high
        modeItem.visibilityPriority = .high
        appearanceItem.visibilityPriority = .low
        styleItem.label = "PDF 样式"
        styleItem.autovalidates = false
        let styleMenu = NSMenuItem(title: styleItem.label, action: nil, keyEquivalent: "")
        styleMenu.submenu = Self.makePDFStyleMenu()
        styleItem.menuFormRepresentation = styleMenu
        styleControl.setToolTip("与阅读模式一致，保留原文标题与代码颜色", forSegment: 0)
        styleControl.setToolTip("学术报告版式，自动处理章节和公式编号", forSegment: 1)
        styleControl.setAccessibilityLabel(styleItem.label)
        styleItem.view = styleControl
        insertItem.label = "插入"
        insertItem.toolTip = "插入表格、图表、公式或分页符"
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
        modes.addItem(.separator())
        modes.addItem(withTitle: "写作页界", action: #selector(toggleHints(_:)), keyEquivalent: "")
        modes.addItem(withTitle: "并排分页预览", action: #selector(toggleProof(_:)), keyEquivalent: "")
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

    static func makePDFStyleMenu() -> NSMenu {
        let styles = NSMenu(title: "PDF 样式")
        for style in PDFStyle.allCases {
            styles.addItem(withTitle: style.title, action: #selector(choosePDFStyle(_:)),
                           keyEquivalent: "").representedObject = style.rawValue
        }
        return styles
    }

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
        let previewing = editor.mode == .pdf
        styleControl.selectedSegment = PDFStyle.allCases.firstIndex(of: editor.pdfStyle) ?? 0
        styleControl.isEnabled = available
        if let toolbar = window?.toolbar, previewing != toolbar.items.contains(styleItem) {
            // Reuse the writing toolbar's space, including in narrow windows.
            if previewing {
                for item in [backItem, insertItem, paperItem] {
                    if let i = toolbar.items.firstIndex(of: item) { toolbar.removeItem(at: i) }
                }
                toolbar.insertItem(withItemIdentifier: styleItem.itemIdentifier, at: 2)
            } else if let i = toolbar.items.firstIndex(of: styleItem) {
                toolbar.removeItem(at: i)
                toolbar.insertItem(withItemIdentifier: backItem.itemIdentifier, at: 1)
                toolbar.insertItem(withItemIdentifier: insertItem.itemIdentifier, at: 3)
                toolbar.insertItem(withItemIdentifier: paperItem.itemIdentifier, at: 5)
            }
        }
        insertItem.isEnabled = editor.canEdit
        modeItem.isEnabled = available
        pdfItem.isEnabled = available && !editor.writingRange
        settingsItem.isEnabled = available && !editor.writingRange
        indexItem.isEnabled = available && (!previewing || editor.preview != nil)
        backItem.isEnabled = available && !previewing && editor.canGoBack
        paperItem.isEnabled = available && !previewing && editor.mode != .split
        paperItem.image = NSImage(systemSymbolName: editor.paper ? "doc.text" : "arrow.left.and.right",
                                  accessibilityDescription: "切换纸张宽度")
        let paper = "\(editor.pdfStyle.title) 正文宽度 \(editor.report.format.widthMM.formatted()) mm"
        paperItem.toolTip = editor.paper ? paper + " · 切换至自适应" : "切换至 " + paper
    }

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [indexItem.itemIdentifier,backItem.itemIdentifier,.flexibleSpace,
         insertItem.itemIdentifier,modeItem.itemIdentifier,paperItem.itemIdentifier,appearanceItem.itemIdentifier,settingsItem.itemIdentifier,pdfItem.itemIdentifier]
    }
    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar) + [styleItem.itemIdentifier]
    }
    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier,
                 willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        items.first { $0.itemIdentifier == id }
    }

    @objc func choose(_ sender: NSMenuItem) {
        guard WritingMode.allCases.indices.contains(sender.tag) else { return }
        editor.switchTo(WritingMode.allCases[sender.tag])
    }
    @objc func choosePDFStyle(_ sender: NSMenuItem) {
        if let value = sender.representedObject as? String, let style = PDFStyle(rawValue: value) {
            editor.setPDFStyle(style)
        }
    }
    @objc private func changeStyle(_ sender: NSSegmentedControl) {
        let i = sender.selectedSegment
        if PDFStyle.allCases.indices.contains(i) { editor.setPDFStyle(PDFStyle.allCases[i]) }
    }
    @objc func chooseFolder(_ sender: Any?) { editor.chooseProject() }
    @objc func toggleFolder(_ sender: Any?) {
        if editor.projectRoot == nil { editor.chooseProject() }
        else { editor.showFolder.toggle() }
    }
    @objc func showOutline(_ sender: Any?) {
        if indexItem.isEnabled { editor.showIndex.toggle() }
    }
    @objc func togglePaper(_ sender: Any?) {
        guard editor.mode != .pdf && editor.mode != .split else { return }
        editor.paper.toggle()
        editor.switchTo(editor.mode)
    }
    @objc func layoutOptions(_ sender: Any?) {
        guard let window, editor.ready, !editor.tableEditing else { return }
        if inspector?.isVisible != true {
            if let inspector { window.removeChildWindow(inspector) }
            inspector = LayoutPanel(editor: editor, owner: window)
        }
        inspector?.makeKeyAndOrderFront(self)
    }
    @objc func toggleHints(_ sender: Any?) {
        var report = editor.report
        report.hints.toggle()
        if report.hints {
            editor.paper = true
            if editor.mode == .read || editor.mode == .pdf { editor.switchTo(.live) }
        }
        editor.apply(report)
    }
    @objc func toggleProof(_ sender: Any?) {
        var report = editor.report
        report.facing = editor.mode != .split || !report.facing
        editor.apply(report)
        if editor.mode != .split { editor.switchTo(.split) }
    }
    @objc func goBack(_ sender: Any?) { if editor.mode != .pdf { editor.back() } }
    @objc func exportHTML(_ sender: Any?) { editor.exportHTML() }
    @objc func exportProject(_ sender: Any?) { editor.exportProject() }
    @objc func exportPDF(_ sender: Any?) { editor.exportPDF() }
    @objc func refreshCharts(_ sender: Any?) { editor.refreshResources() }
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
        case #selector(toggleFolder(_:)):
            item.state = editor.showFolder ? .on : .off
            return true
        case #selector(toggleHints(_:)):
            item.state = editor.report.hints && editor.paper ? .on : .off
            return true
        case #selector(toggleProof(_:)):
            item.state = editor.mode == .split && editor.report.facing ? .on : .off
            return true
        case #selector(choosePDFStyle(_:)):
            item.state = (item.representedObject as? String) == editor.pdfStyle.rawValue ? .on : .off
            return true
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
