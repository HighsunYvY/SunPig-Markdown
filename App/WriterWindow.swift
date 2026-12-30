import SwiftUI
import AppKit
import PDFKit
import WebKit

private struct WebSurface: NSViewRepresentable {
    let web: WKWebView
    func makeNSView(context: Context) -> WKWebView { web }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}

private struct PreviewZoomControls: View {
    @ObservedObject var editor: EditorSession

    var body: some View {
        let percentage = "\(Int((editor.previewZoom * 100).rounded()))%"
        HStack(spacing: 0) {
            Button { editor.stepPreviewZoom(-1) } label: {
                Image(systemName: "minus").frame(width: 28, height: 28).contentShape(Rectangle())
            }
            .disabled(editor.nextPreviewZoom(-1) == nil)
            .help("缩小右栏预览 (⌘−)").accessibilityLabel("缩小右栏预览")
            Button { editor.stepPreviewZoom(0) } label: {
                Text(percentage)
                    .monospacedDigit().frame(width: 48, height: 28).contentShape(Rectangle())
            }
            .help(editor.report.facing ? "恢复适合栏宽 (⌘0)" : "恢复预览原始大小 (⌘0)")
            .accessibilityLabel("恢复右栏预览缩放")
            .accessibilityValue(percentage)
            Button { editor.stepPreviewZoom(1) } label: {
                Image(systemName: "plus").frame(width: 28, height: 28).contentShape(Rectangle())
            }
            .disabled(editor.nextPreviewZoom(1) == nil)
            .help("放大右栏预览 (⌘+)").accessibilityLabel("放大右栏预览")
        }
        .buttonStyle(.plain)
        .font(.callout.weight(.medium))
        .padding(.horizontal, 4)
        .glassEffect(.regular, in: Capsule())
    }
}

private struct Workspace: View {
    private static let minimumWritingWidth: CGFloat = 510
    private static let dividerWidth: CGFloat = 8
    @ObservedObject var editor: EditorSession
    @ObservedObject var navigation: PDFNavigation
    @State private var showImportProgress = false
    @AppStorage("workspace.sidebarWidth") private var sidebarWidth = WorkspaceSidebar.defaultWidth
    @GestureState private var dragOffset: CGFloat = 0

    var body: some View {
        GeometryReader { proxy in
            let available = proxy.size.width - Self.minimumWritingWidth - Self.dividerWidth
            let clamp: (CGFloat) -> CGFloat = { max(WorkspaceSidebar.minimumWidth, min(available, $0)) }
            let width = clamp(sidebarWidth)
            HStack(spacing: 0) {
                if editor.sidebarVisible {
                    WorkspaceSidebar(editor: editor, navigation: navigation)
                        .frame(width: clamp(width + dragOffset))
                    Divider().frame(width: Self.dividerWidth).contentShape(Rectangle())
                        .pointerStyle(.columnResize)
                        .gesture(DragGesture(minimumDistance: 2, coordinateSpace: .global)
                            .updating($dragOffset) { value, offset, _ in offset = value.translation.width }
                            .onEnded { sidebarWidth = clamp(width + $0.translation.width) })
                        .onTapGesture(count: 2) { sidebarWidth = WorkspaceSidebar.defaultWidth }
                        .help("拖动调整导航栏宽度，双击还原")
                        .accessibilityLabel("导航栏宽度")
                        .accessibilityValue("\(Int(width)) 点")
                        .accessibilityAdjustableAction {
                            sidebarWidth = clamp(width + ($0 == .increment ? 12 : -12))
                        }
                }
                writingSurface
            }
        }
        .frame(minWidth: Self.minimumWritingWidth + (editor.sidebarVisible ? WorkspaceSidebar.minimumWidth + Self.dividerWidth : 0),
               minHeight: 370)
    }

    private var writingSurface: some View {
        ZStack {
            WebSurface(web: editor.webView)
                .allowsHitTesting(editor.mode != .pdf)
                .onChange(of: editor.ready && editor.sidebarVisible, initial: true) { _, visible in
                    editor.call("document.body.classList.toggle('sp-sidebar', visible)", ["visible": visible])
                }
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
            if !editor.sidebarVisible && !editor.blockEditing && !editor.missingPDFPreview {
                WaveOutline(entries: editor.headings, currentLine: editor.mode == .pdf ? navigation.line : editor.currentLine,
                            overPaper: editor.mode == .pdf && navigation.outlineOverPaper,
                            showIndex: $editor.showIndex, bookmarks: $editor.outlineBookmarks, onJump: { editor.jump($0) })
            }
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
                            if editor.missingPDFPreview { editor.cancelPrint() }
                        }
                        if !editor.ready || editor.missingPDFPreview {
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
                PDFControls(navigation: navigation, count: pdf.pageCount, issues: editor.pdfIssues, quality: editor.pdfQuality,
                            tail: editor.pdfTail, compact: editor.toggleCompactTail, edit: editor.editFromPDF)
                    .padding(.trailing, 16).padding(.bottom, 14)
            } else if editor.mode != .pdf, !editor.blockEditing {
                HStack(spacing: 8) {
                    if let stats = editor.stats { StatisticsButton(editor: editor, total: stats) }
                    if editor.mode == .split { PreviewZoomControls(editor: editor) }
                }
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
        .frame(minWidth: Self.minimumWritingWidth, minHeight: 370)
    }
}

@MainActor
final class WriterWindow: NSWindowController, NSToolbarDelegate, NSMenuItemValidation {
    private let editor: EditorSession
    private let insertItem = NSMenuToolbarItem(itemIdentifier: .init("insert"))
    private let modeItem = NSMenuToolbarItem(itemIdentifier: .init("mode"))
    private let sidebarItem = NSToolbarItem(itemIdentifier: .init("sidebar"))
    private let workspaceItem = NSToolbarItem(itemIdentifier: .init("workspace"))
    private let previewItem = NSToolbarItem(itemIdentifier: .init("preview"))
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
    private let flowItem = NSToolbarItem(itemIdentifier: .init("previewFlow"))
    private lazy var flowControl = NSSegmentedControl(labels: ["连续", "分页"],
        trackingMode: .selectOne, target: self, action: #selector(changeFlow(_:)))
    private var items: [NSToolbarItem] {
        [sidebarItem, workspaceItem, previewItem, indexItem, backItem, insertItem, modeItem,
         paperItem, appearanceItem, settingsItem, pdfItem, styleItem, flowItem]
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
        configure(sidebarItem, "导航侧栏", "sidebar.left", #selector(toggleSidebar(_:)))
        configure(workspaceItem, "三栏工作区", "rectangle.split.3x1", #selector(showWorkspace(_:)))
        workspaceItem.toolTip = "三栏工作区 (⌘6)"
        configure(previewItem, "右侧预览", "sidebar.right", #selector(togglePreview(_:)))
        sidebarItem.visibilityPriority = .high
        workspaceItem.visibilityPriority = .high
        previewItem.visibilityPriority = .high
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
        styleItem.visibilityPriority = .high
        let styleMenu = NSMenuItem(title: styleItem.label, action: nil, keyEquivalent: "")
        styleMenu.submenu = Self.makePDFStyleMenu()
        styleItem.menuFormRepresentation = styleMenu
        styleControl.setToolTip("与阅读模式一致，保留原文标题与代码颜色", forSegment: 0)
        styleControl.setToolTip("学术报告版式，自动处理章节和公式编号", forSegment: 1)
        styleControl.setAccessibilityLabel(styleItem.label)
        styleItem.view = styleControl
        flowItem.label = "预览方式"
        flowItem.autovalidates = false
        flowItem.visibilityPriority = .high
        flowControl.setToolTip("连续显示，按栏宽换行。单击正文可编辑", forSegment: 0)
        flowControl.setToolTip("按导出纸张分页。单击正文可编辑", forSegment: 1)
        flowItem.menuFormRepresentation = NSMenuItem(title: "分页预览", action: #selector(toggleProof(_:)), keyEquivalent: "")
        flowControl.setAccessibilityLabel(flowItem.label)
        flowItem.view = flowControl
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
        Self.addModeItems(to: modes, target: self)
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

    // The main menu uses the responder chain. The toolbar targets its own window.
    static func addModeItems(to menu: NSMenu, target: WriterWindow? = nil) {
        for (i, mode) in WritingMode.allCases.enumerated() {
            let item = menu.addItem(withTitle: mode.title, action: #selector(WriterWindow.choose(_:)),
                                    keyEquivalent: String(i + 1))
            item.tag = i
            item.target = target
            if target != nil { item.image = NSImage(systemSymbolName: mode.symbol, accessibilityDescription: mode.title) }
        }
        let workspace = menu.addItem(withTitle: "三栏工作区", action: #selector(WriterWindow.showWorkspace(_:)), keyEquivalent: "6")
        workspace.target = target
        workspace.image = target?.workspaceItem.image
    }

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
        modeItem.label = editor.inWorkspace ? workspaceItem.label : editor.mode.title
        modeItem.toolTip = modeItem.label
        modeItem.image = editor.inWorkspace ? workspaceItem.image :
            NSImage(systemSymbolName: editor.mode.symbol, accessibilityDescription: editor.mode.title)
        let available = editor.ready && !editor.blockEditing
        let canChangeLayout = available && !editor.writingRange
        let previewing = editor.mode == .pdf
        sidebarItem.isEnabled = available
        indexItem.visibilityPriority = editor.sidebarVisible ? .low : .standard
        sidebarItem.toolTip = (editor.sidebarVisible ? "收起" : "展开") + "导航侧栏 (⌃⌘S)"
        workspaceItem.isEnabled = canChangeLayout
        previewItem.isEnabled = canChangeLayout
        previewItem.toolTip = (editor.mode == .split ? "收起" : "展开") + "右侧预览 (⌥⌘P)"
        styleControl.selectedSegment = PDFStyle.allCases.firstIndex(of: editor.pdfStyle) ?? 0
        styleControl.isEnabled = canChangeLayout
        flowControl.selectedSegment = editor.report.facing ? 1 : 0
        flowControl.isEnabled = canChangeLayout
        if let toolbar = window?.toolbar {
            let order = toolbarDefaultItemIdentifiers(toolbar)
            for i in toolbar.items.indices.reversed() where !order.contains(toolbar.items[i].itemIdentifier) {
                toolbar.removeItem(at: i)
            }
            for (i, id) in order.enumerated() {
                if i >= toolbar.items.count || toolbar.items[i].itemIdentifier != id {
                    toolbar.insertItem(withItemIdentifier: id, at: i)
                }
            }
        }
        insertItem.isEnabled = editor.canEdit
        modeItem.isEnabled = available
        pdfItem.isEnabled = canChangeLayout
        settingsItem.isEnabled = canChangeLayout
        indexItem.isEnabled = available && !editor.missingPDFPreview
        backItem.isEnabled = available && !previewing && editor.canGoBack
        paperItem.isEnabled = available && !previewing && editor.mode != .split
        paperItem.image = NSImage(systemSymbolName: editor.paper ? "doc.text" : "arrow.left.and.right",
                                  accessibilityDescription: "切换纸张宽度")
        let paper = "\(editor.pdfStyle.title) 正文宽度 \(editor.report.format.widthMM.formatted()) mm"
        paperItem.toolTip = editor.paper ? paper + " · 切换至自适应" : "切换至 " + paper
    }

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        var order = [sidebarItem.itemIdentifier, indexItem.itemIdentifier]
        if editor.mode != .pdf { order.append(backItem.itemIdentifier) }
        order.append(.flexibleSpace)
        if editor.mode != .pdf { order.append(insertItem.itemIdentifier) }
        order.append(modeItem.itemIdentifier)
        switch editor.mode {
        case .pdf: order.append(styleItem.itemIdentifier)
        case .split: order += [styleItem.itemIdentifier, flowItem.itemIdentifier]
        default: order.append(paperItem.itemIdentifier)
        }
        order.append(editor.sidebarVisible || editor.mode == .split ? previewItem.itemIdentifier : workspaceItem.itemIdentifier)
        return order + [appearanceItem.itemIdentifier, settingsItem.itemIdentifier, pdfItem.itemIdentifier]
    }
    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        items.map(\.itemIdentifier) + [.flexibleSpace]
    }
    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier,
                 willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        items.first { $0.itemIdentifier == id }
    }

    @objc func choose(_ sender: NSMenuItem) {
        guard WritingMode.allCases.indices.contains(sender.tag) else { return }
        let mode = WritingMode.allCases[sender.tag]
        if mode == .split { editor.sidebarVisible = false }
        if mode != editor.mode { editor.switchTo(mode) }
    }
    @objc func showWorkspace(_ sender: Any?) {
        editor.sidebarVisible = true
        if editor.mode != .split { editor.switchTo(.split) }
    }
    @objc func togglePreview(_ sender: Any?) {
        editor.switchTo(editor.mode == .split ? .live : .split)
    }
    @objc func zoomPreview(_ sender: NSMenuItem) {
        editor.stepPreviewZoom(sender.tag)
    }
    @objc private func changeFlow(_ sender: NSSegmentedControl) {
        var report = editor.report
        report.facing = sender.selectedSegment == 1
        if report != editor.report { editor.apply(report) }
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
    @objc func toggleSidebar(_ sender: Any?) {
        editor.sidebarVisible.toggle()
    }
    @objc func showOutline(_ sender: Any?) {
        guard indexItem.isEnabled else { return }
        if editor.sidebarVisible {
            editor.sidebarTab = .outline
            editor.outlineFocus += 1
        } else { editor.showIndex.toggle() }
    }
    @objc func togglePaper(_ sender: Any?) {
        guard editor.mode != .pdf && editor.mode != .split else { return }
        editor.paper.toggle()
        editor.switchTo(editor.mode)
    }
    @objc func layoutOptions(_ sender: Any?) {
        guard let window, editor.ready, !editor.blockEditing else { return }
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
            if !editor.mode.isEditable { editor.switchTo(.live) }
        }
        editor.apply(report)
    }
    @objc func toggleProof(_ sender: Any?) {
        var report = editor.report
        report.facing = editor.mode != .split || !report.facing
        editor.apply(report, openSplit: true)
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
        if editor.previewEditing && window?.firstResponder === editor.webView {
            editor.call("window.sunpig.command(action)", ["action": action])
        } else if editor.canEdit && window?.firstResponder === editor.webView {
            editor.command(action)
        } else {
            NSApp.sendAction(NSSelectorFromString(action + ":"), to: nil, from: sender)
        }
    }
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(performHistory(_:)) {
            return editor.ready && editor.mode.isEditable
        }
        guard editor.ready, !editor.blockEditing else { return false }
        switch item.action {
        case #selector(choose(_:)):
            item.state = !editor.inWorkspace && WritingMode.allCases[item.tag] == editor.mode ? .on : .off
            return !editor.writingRange
        case #selector(showWorkspace(_:)):
            item.state = editor.inWorkspace ? .on : .off
            return workspaceItem.isEnabled
        case #selector(togglePreview(_:)):
            item.state = editor.mode == .split ? .on : .off
            return previewItem.isEnabled
        case #selector(zoomPreview(_:)):
            return editor.nextPreviewZoom(item.tag) != nil
        case #selector(toggleSidebar(_:)):
            item.state = editor.sidebarVisible ? .on : .off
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
