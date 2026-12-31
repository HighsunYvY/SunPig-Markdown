import SwiftUI
import AppKit
import Combine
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

private enum SidebarMotion {
    static let opening = Animation.spring(duration: 0.24, bounce: 0.25)
    // Keep the reading position pinned through mounting and the first 140 ms
    // of movement. The spring's return never resizes the writing surface.
    static let openingTravel = 0.19
    static let closingTravel = 0.22
    static let closing = Animation.timingCurve(0.32, 0, 0.22, 1, duration: closingTravel)
}

private struct SidebarReveal<Grip: View>: ViewModifier, Animatable {
    var progress: CGFloat
    let visible: Bool
    let width: CGFloat
    let grip: Grip

    init(visible: Bool, width: CGFloat, @ViewBuilder grip: () -> Grip) {
        self.visible = visible
        self.width = width
        self.grip = grip()
        progress = visible ? 1 : 0
    }

    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    func body(content: Content) -> some View {
        // Ignore the spring's sub-pixel second swing.
        let amount = min(1, max(0, progress) / 0.999)
        let reserved = width * amount
        // The spring peaks near 1.021. A fixed reference keeps the overrun
        // near 7 pt at any sidebar width, inside the editor's left margin.
        let extra = min(8, max(0, progress - 1) * 320)
        Color(nsColor: .textBackgroundColor)
            .overlay(Color.primary.opacity(0.035))
            .frame(width: reserved + extra)
            .overlay(alignment: .trailing) {
                // Mount at zero before the first step, release after the last.
                if visible || amount > 0 {
                    content.frame(width: width)
                        .transition(.identity)
                }
            }
            .clipped()
            .contentShape(Rectangle())
            .opacity(min(1, amount * 1.8))
            .overlay(alignment: .trailing) { grip }
            .frame(width: reserved, alignment: .leading)
    }
}

private struct SidebarGrip: View {
    static let hitWidth: CGFloat = 12
    let width: CGFloat
    let dragging: Bool
    let reset: () -> Void
    let resize: (CGFloat) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var contrast
    @State private var hovering = false
    @FocusState private var focused: Bool

    var body: some View {
        let highlighted = hovering || focused || dragging
        ZStack {
            Rectangle()
                .fill(Color.accentColor.opacity(dragging ? 0.4 : 0))
                .frame(width: 1)
            Capsule()
                .fill(dragging || focused ? Color.accentColor : Color.secondary)
                .frame(width: 3, height: 30)
                .opacity(highlighted || contrast == .increased ? 0.85 : 0)
        }
        .frame(width: Self.hitWidth)
        .contentShape(Rectangle())
        .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: highlighted)
        .pointerStyle(.columnResize)
        .onHover { hovering = $0 }
        .onTapGesture(count: 2, perform: reset)
        .focusable()
        .focused($focused)
        .focusEffectDisabled()
        .onMoveCommand { direction in
            if direction == .left { resize(width - 12) }
            if direction == .right { resize(width + 12) }
        }
        .help("拖动调整导航栏宽度，双击还原")
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("导航栏宽度")
        .accessibilityValue("\(Int(width)) 点")
        .accessibilityAdjustableAction { resize(width + ($0 == .increment ? 12 : -12)) }
        .accessibilityAction(named: "还原默认宽度", reset)
    }
}

private struct Workspace: View {
    private static let minimumWritingWidth: CGFloat = 510
    @ObservedObject var editor: EditorSession
    @ObservedObject var navigation: PDFNavigation
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showImportProgress = false
    @State private var folders = WorkspaceSidebar.Folders()
    @AppStorage("workspace.sidebarWidth") private var sidebarWidth = WorkspaceSidebar.defaultWidth
    @GestureState private var dragOffset: CGFloat?

    var body: some View {
        GeometryReader { proxy in
            let available = proxy.size.width - Self.minimumWritingWidth
            let clamp: (CGFloat) -> CGFloat = { max(WorkspaceSidebar.minimumWidth, min(available, $0)) }
            let start = clamp(sidebarWidth)
            let width = clamp(start + (dragOffset ?? 0))
            HStack(spacing: 0) {
                WorkspaceSidebar(editor: editor, navigation: navigation, folders: $folders)
                    .allowsHitTesting(editor.sidebarVisible)
                    .accessibilityHidden(!editor.sidebarVisible)
                    .modifier(SidebarReveal(visible: editor.sidebarVisible, width: width) {
                        if editor.sidebarVisible && available > WorkspaceSidebar.minimumWidth {
                            SidebarGrip(width: width, dragging: dragOffset != nil,
                                        reset: { sidebarWidth = WorkspaceSidebar.defaultWidth },
                                        resize: { sidebarWidth = clamp($0) })
                                .gesture(DragGesture(minimumDistance: 2, coordinateSpace: .global)
                                    .updating($dragOffset) { value, offset, _ in offset = value.translation.width }
                                    .onEnded { sidebarWidth = clamp(start + $0.translation.width) })
                                .offset(x: SidebarGrip.hitWidth / 2)
                        }
                    })
                    .animation(reduceMotion ? nil : (editor.sidebarVisible ? SidebarMotion.opening : SidebarMotion.closing),
                               value: editor.sidebarVisible)
                    .zIndex(1)
                writingSurface
            }
        }
        // Opening the sidebar must leave the user's window frame unchanged.
        .frame(minWidth: Self.minimumWritingWidth, minHeight: 370)
    }

    private var writingSurface: some View {
        ZStack {
            WebSurface(web: editor.webView)
                .allowsHitTesting(editor.mode != .pdf)
                .onChange(of: editor.ready && editor.sidebarVisible, initial: true) { _, visible in
                    let travel = visible ? SidebarMotion.openingTravel : SidebarMotion.closingTravel
                    editor.call("window.sunpig.setSidebar(visible, duration)",
                                ["visible": visible, "duration": reduceMotion ? 0 : travel * 1000])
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
            ZStack {
                if !editor.sidebarVisible && !editor.blockEditing && !editor.missingPDFPreview {
                    WaveOutline(entries: editor.headings, currentLine: editor.mode == .pdf ? navigation.line : editor.currentLine,
                                overPaper: editor.mode == .pdf && navigation.outlineOverPaper,
                                showIndex: $editor.showIndex, bookmarks: $editor.outlineBookmarks, onJump: { editor.jump($0) })
                        .transition(.opacity)
                }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.1).delay(editor.sidebarVisible ? 0 : 0.12),
                       value: editor.sidebarVisible)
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
        .frame(minWidth: 0, maxWidth: .infinity, minHeight: 370)
    }
}

@MainActor
final class WriterWindow: NSWindowController, NSToolbarDelegate, NSMenuItemValidation, NSMenuDelegate {
    private let editor: EditorSession
    private var inspector: LayoutPanel?
    private var rangeObservation: AnyCancellable?

    private let sidebarItem = NSToolbarItem(itemIdentifier: .init("sidebar"))
    private let backItem = NSToolbarItem(itemIdentifier: .init("back"))
    private let insertItem = NSMenuToolbarItem(itemIdentifier: .init("insert"))
    private let previewItem = NSMenuToolbarItem(itemIdentifier: .init("preview"))
    private let layoutItem = NSMenuToolbarItem(itemIdentifier: .init("layout"))
    private let settingsItem = NSToolbarItem(itemIdentifier: .init("settings"))
    private let pdfItem = NSToolbarItem(itemIdentifier: .init("export"))
    private var flowItems: [NSMenuItem] = []
    private var items: [NSToolbarItem] {
        [sidebarItem, backItem, insertItem, previewItem, layoutItem, settingsItem, pdfItem]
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
        configure(backItem, "返回上一处", "chevron.left", #selector(goBack(_:)))
        backItem.toolTip = "返回上一处 (⌘[)"
        for item in [sidebarItem, backItem] {
            item.isNavigational = true
            item.visibilityPriority = .high
        }

        configure(insertItem, "插入", "plus")
        insertItem.toolTip = "插入表格、图表、公式或分页符"
        let insertMenu = NSMenu(title: "插入")
        EditingMenu.insert(insertMenu)
        bindInsertActions(in: insertMenu)
        insertItem.menu = toolbarMenu(insertMenu)
        insertItem.showsIndicator = false

        // An action and a menu on the same native item give the icon and arrow distinct hit areas.
        configure(previewItem, "视图与右侧预览", "sidebar.right", #selector(togglePreview(_:)))
        previewItem.menu = toolbarMenu(makeViewMenu())
        previewItem.showsIndicator = true
        previewItem.visibilityPriority = .high

        layoutItem.autovalidates = false
        layoutItem.label = "版式"
        layoutItem.menu = makeLayoutMenu()
        layoutItem.showsIndicator = true
        layoutItem.visibilityPriority = .low
        configure(settingsItem, "排版与导出", "slider.horizontal.3", #selector(layoutOptions(_:)))
        configure(pdfItem, "导出 PDF", "square.and.arrow.up", #selector(exportPDF(_:)))
        settingsItem.toolTip = "排版与导出 (⌘,)"
        pdfItem.toolTip = "导出 PDF (⇧⌘E)"
        pdfItem.visibilityPriority = .init(rawValue: 500)

        editor.toolbarChanged = { [weak self] in self?.sync() }
        // Range export can start and finish without a mode change. Read the settled @Published value.
        rangeObservation = editor.$writingRange.removeDuplicates().dropFirst()
            .receive(on: RunLoop.main).sink { [weak self] _ in self?.sync() }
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
        NotificationCenter.default.addObserver(self, selector: #selector(windowResized(_:)),
                                               name: NSWindow.didResizeNotification, object: window)
        updateLayoutLabel()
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
        if target != nil {
            workspace.image = NSImage(systemSymbolName: "rectangle.split.3x1", accessibilityDescription: workspace.title)
        }
    }

    private func makeViewMenu() -> NSMenu {
        let menu = NSMenu(title: "视图")
        Self.addModeItems(to: menu, target: self)
        menu.addItem(.separator())
        // The primary action remains reachable from the toolbar's overflow menu.
        func add(_ title: String, _ action: Selector, _ key: String = "",
                 _ modifiers: NSEvent.ModifierFlags = .command) {
            let item = menu.addItem(withTitle: title, action: action, keyEquivalent: key)
            item.keyEquivalentModifierMask = modifiers
            item.target = self
        }
        add("导航侧栏", #selector(toggleSidebar(_:)), "s", [.control, .command])
        add("右侧预览", #selector(togglePreview(_:)), "p", [.option, .command])
        add("章节索引", #selector(showOutline(_:)), "O")
        add("返回上一处", #selector(goBack(_:)), "[")
        menu.addItem(.separator())
        add("切换纸张宽度", #selector(togglePaper(_:)), "P")
        add("写作页界", #selector(toggleHints(_:)))
        add("并排分页预览", #selector(toggleProof(_:)))
        menu.addItem(.separator())
        menu.addItem(withTitle: "外观", action: nil, keyEquivalent: "").submenu = AppearanceSettings.shared.makeMenu()
        return menu
    }

    private func bindInsertActions(in menu: NSMenu) {
        for item in menu.items {
            if item.action == #selector(performEditorAction(_:)) { item.target = self }
            if let submenu = item.submenu { bindInsertActions(in: submenu) }
        }
    }

    static func makePDFStyleMenu() -> NSMenu {
        let menu = NSMenu(title: "PDF 样式")
        addStyleItems(to: menu, target: nil)
        return menu
    }

    private static func addStyleItems(to menu: NSMenu, target: WriterWindow?) {
        for style in PDFStyle.allCases {
            let item = menu.addItem(withTitle: style.title, action: #selector(choosePDFStyle(_:)), keyEquivalent: "")
            item.target = target
            item.representedObject = style.rawValue
            item.toolTip = style == .original ? "与阅读模式一致，保留原文标题与代码颜色" : "学术报告版式，自动处理章节和公式编号"
        }
    }

    private func makeLayoutMenu() -> NSMenu {
        let menu = NSMenu(title: "版式")
        // The toolbar item owns its title. AppKit can unhide a placeholder
        // when attaching this menu, making the title a selectable third row.
        menu.delegate = self
        // AppKit groups single selections by target and action. Style and flow are independent.
        menu.selectionMode = .selectOne
        menu.addItem(.sectionHeader(title: "PDF 样式"))
        Self.addStyleItems(to: menu, target: self)
        flowItems = [.separator(), .sectionHeader(title: "预览方式")]
        for facing in [false, true] {
            let item = NSMenuItem(title: facing ? "分页" : "连续", action: #selector(chooseFlow(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = facing
            item.toolTip = facing ? "按导出纸张分页。单击正文可编辑" : "连续显示，按栏宽换行。单击正文可编辑"
            flowItems.append(item)
        }
        for item in flowItems { menu.addItem(item) }
        return menu
    }

    private func toolbarMenu(_ menu: NSMenu) -> NSMenu {
        // Reserve the title slot for the insert and view icons.
        let title = NSMenuItem(title: menu.title, action: nil, keyEquivalent: "")
        title.isHidden = true
        menu.insertItem(title, at: 0)
        menu.delegate = self
        return menu
    }

    func confinementRect(for menu: NSMenu, on screen: NSScreen?) -> NSRect {
        guard let window, let screen = screen ?? window.screen, menu.supermenu == nil else { return .zero }
        // Match the native split button's clearance while keeping AppKit's
        // horizontal positioning and normal overflow / screen-edge behavior.
        let contentTop = window.convertToScreen(window.contentLayoutRect).maxY
        var region = screen.visibleFrame
        region.size.height = min(region.maxY, contentTop + 4) - region.minY
        return region.height >= menu.size.height ? region : .zero
    }

    private func configure(_ item: NSToolbarItem, _ label: String, _ icon: String, _ action: Selector? = nil) {
        item.label = label
        item.paletteLabel = label
        item.toolTip = label
        item.image = NSImage(systemSymbolName: icon, accessibilityDescription: label)
        item.autovalidates = false
        guard let action else { return }
        item.target = self
        item.action = action
        // Menu items already expose their full menu in overflow. Bind plain buttons to this document too.
        if !(item is NSMenuToolbarItem) {
            let command = NSMenuItem(title: label, action: action, keyEquivalent: "")
            command.target = self
            item.menuFormRepresentation = command
        }
    }

    private var available: Bool { editor.ready && !editor.blockEditing }
    private var canChangeLayout: Bool { available && !editor.writingRange }
    private var canGoBack: Bool { available && editor.mode != .pdf && editor.canGoBack }
    private var canShowOutline: Bool { available && !editor.missingPDFPreview }
    private var canTogglePaper: Bool { canChangeLayout && editor.mode != .pdf && editor.mode != .split }
    private var showsWritingHints: Bool { editor.mode.isEditable && editor.paper && editor.report.hints }

    private func sync() {
        let split = editor.mode == .split
        let pdf = editor.mode == .pdf
        sidebarItem.isEnabled = available
        sidebarItem.toolTip = (editor.sidebarVisible ? "收起" : "展开") + "导航侧栏 (⌃⌘S)"
        backItem.isEnabled = canGoBack
        if insertItem.isHidden != pdf { insertItem.isHidden = pdf }
        insertItem.isEnabled = editor.canEdit
        previewItem.isEnabled = canChangeLayout
        let mode = editor.inWorkspace ? "三栏工作区" : editor.mode.title
        previewItem.toolTip = (split ? "收起" : "展开") + "右侧预览 (⌥⌘P) · 视图 · " + mode
        layoutItem.isEnabled = canChangeLayout
        let hideLayout = !split && !pdf
        if layoutItem.isHidden != hideLayout { layoutItem.isHidden = hideLayout }
        let hideFlow = !split
        for item in flowItems where item.isHidden != hideFlow { item.isHidden = hideFlow }
        updateLayoutLabel()
        settingsItem.isEnabled = canChangeLayout
        pdfItem.isEnabled = canChangeLayout
    }

    // Reserve room for the system document title before AppKit starts overflowing actions.
    private var compactLayout: Bool { (window?.frame.width ?? .infinity) < 720 }

    @objc private func windowResized(_ notification: Notification) {
        guard !layoutItem.isHidden, compactLayout != (layoutItem.image != nil) else { return }
        updateLayoutLabel()
    }

    private func updateLayoutLabel() {
        guard !layoutItem.isHidden else { return }
        var summary = editor.pdfStyle.title
        if editor.mode == .split { summary += editor.report.facing ? " · 分页" : " · 连续" }
        let compact = compactLayout
        guard layoutItem.label != summary || compact != (layoutItem.image != nil) else { return }
        layoutItem.label = summary
        layoutItem.paletteLabel = "版式"
        layoutItem.toolTip = "版式 · " + summary
        layoutItem.title = compact ? "" : summary
        layoutItem.image = compact ? NSImage(systemSymbolName: "doc.richtext", accessibilityDescription: layoutItem.toolTip) : nil
    }

    // Toolbars share an identifier across documents. Keep the structure fixed and hide items per window.
    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [sidebarItem.itemIdentifier, backItem.itemIdentifier, .flexibleSpace,
         insertItem.itemIdentifier, previewItem.itemIdentifier, layoutItem.itemIdentifier,
         .space, settingsItem.itemIdentifier, pdfItem.itemIdentifier]
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar)
    }

    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier,
                 willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        items.first { $0.itemIdentifier == id }
    }

    @objc func choose(_ sender: NSMenuItem) {
        guard canChangeLayout, WritingMode.allCases.indices.contains(sender.tag) else { return }
        let mode = WritingMode.allCases[sender.tag]
        if mode == .split && editor.sidebarVisible { hideSidebar() }
        if mode != editor.mode { editor.switchTo(mode) }
    }
    @objc func showWorkspace(_ sender: Any?) {
        guard canChangeLayout else { return }
        if !editor.sidebarVisible { editor.sidebarVisible = true }
        if editor.mode != .split { editor.switchTo(.split) }
    }
    @objc func togglePreview(_ sender: Any?) {
        guard canChangeLayout else { return }
        editor.switchTo(editor.mode == .split ? .live : .split)
    }
    @objc func zoomPreview(_ sender: NSMenuItem) {
        editor.stepPreviewZoom(sender.tag)
    }
    @objc private func chooseFlow(_ sender: NSMenuItem) {
        guard canChangeLayout, editor.mode == .split, let facing = sender.representedObject as? Bool,
              facing != editor.report.facing else { return }
        var report = editor.report
        report.facing = facing
        editor.apply(report)
    }
    @objc func choosePDFStyle(_ sender: NSMenuItem) {
        guard canChangeLayout, let value = sender.representedObject as? String,
              let style = PDFStyle(rawValue: value), style != editor.pdfStyle else { return }
        editor.setPDFStyle(style)
    }
    @objc func chooseFolder(_ sender: Any?) { editor.chooseProject() }
    @objc func toggleSidebar(_ sender: Any?) {
        guard available else { return }
        if editor.sidebarVisible { hideSidebar() }
        else { editor.sidebarVisible = true }
    }
    private func hideSidebar() {
        // Return focus from the search field, the tree or the resize handle.
        // Preserve the web view's active responder, including IME composition.
        if editor.mode != .pdf, let window,
           (window.firstResponder as? NSView)?.isDescendant(of: editor.webView) != true {
            window.makeFirstResponder(editor.webView)
        }
        editor.sidebarVisible = false
    }
    @objc func showOutline(_ sender: Any?) {
        guard canShowOutline else { return }
        if editor.sidebarVisible {
            editor.sidebarTab = .outline
            editor.outlineFocus += 1
        } else { editor.showIndex.toggle() }
    }
    @objc func togglePaper(_ sender: Any?) {
        guard canTogglePaper else { return }
        editor.paper.toggle()
        editor.switchTo(editor.mode)
    }
    @objc func layoutOptions(_ sender: Any?) {
        guard let window, canChangeLayout else { return }
        if inspector?.isVisible != true {
            if let inspector { window.removeChildWindow(inspector) }
            inspector = LayoutPanel(editor: editor, owner: window)
        }
        inspector?.makeKeyAndOrderFront(self)
    }
    @objc func toggleHints(_ sender: Any?) {
        guard canChangeLayout else { return }
        var report = editor.report
        report.hints = !showsWritingHints
        if report.hints {
            editor.paper = true
            if !editor.mode.isEditable { editor.switchTo(.live) }
        }
        editor.apply(report)
    }
    @objc func toggleProof(_ sender: Any?) {
        guard canChangeLayout else { return }
        var report = editor.report
        report.facing = editor.mode != .split || !report.facing
        editor.apply(report, openSplit: true)
    }
    @objc func goBack(_ sender: Any?) { if canGoBack { editor.back() } }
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
        guard available else { return false }
        switch item.action {
        case #selector(choose(_:)):
            guard WritingMode.allCases.indices.contains(item.tag) else { return false }
            item.state = !editor.inWorkspace && WritingMode.allCases[item.tag] == editor.mode ? .on : .off
            return canChangeLayout
        case #selector(showWorkspace(_:)):
            item.state = editor.inWorkspace ? .on : .off
            return canChangeLayout
        case #selector(togglePreview(_:)):
            item.state = editor.mode == .split ? .on : .off
            return canChangeLayout
        case #selector(zoomPreview(_:)):
            return editor.nextPreviewZoom(item.tag) != nil
        case #selector(toggleSidebar(_:)):
            item.state = editor.sidebarVisible ? .on : .off
            return true
        case #selector(showOutline(_:)):
            item.state = !editor.sidebarVisible && editor.showIndex ? .on : .off
            item.toolTip = editor.sidebarVisible ? "聚焦侧栏大纲" : "显示或隐藏章节索引"
            return canShowOutline
        case #selector(togglePaper(_:)):
            item.state = editor.mode != .split && editor.mode != .pdf && editor.paper ? .on : .off
            let width = "\(editor.pdfStyle.title) 正文宽度 \(editor.report.format.widthMM.formatted()) mm"
            item.toolTip = editor.paper ? width + " · 切换至自适应" : "切换至 " + width
            return canTogglePaper
        case #selector(toggleHints(_:)):
            item.state = showsWritingHints ? .on : .off
            return canChangeLayout
        case #selector(toggleProof(_:)):
            item.state = editor.mode == .split && editor.report.facing ? .on : .off
            return canChangeLayout
        case #selector(choosePDFStyle(_:)):
            item.state = (item.representedObject as? String) == editor.pdfStyle.rawValue ? .on : .off
            return canChangeLayout
        case #selector(chooseFlow(_:)):
            item.state = (item.representedObject as? Bool) == editor.report.facing ? .on : .off
            return canChangeLayout && editor.mode == .split
        case #selector(layoutOptions(_:)), #selector(exportPDF(_:)): return canChangeLayout
        case #selector(performEditorAction(_:)):
            guard let action = item.representedObject as? String else { return false }
            return editor.canEdit || EditingMenu.searches.contains(action)
        case #selector(showStatistics(_:)): return editor.stats != nil && editor.mode != .pdf
        case #selector(goBack(_:)): return canGoBack
        default: return true
        }
    }
}
