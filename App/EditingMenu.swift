import AppKit
import WebKit
import UniformTypeIdentifiers

@MainActor
enum EditingMenu {
    static let searches = ["find", "replace", "next", "previous"]

    @discardableResult
    private static func add(_ menu: NSMenu, _ title: String, _ action: String,
                            _ symbol: String, key: String = "") -> NSMenuItem {
        let item = menu.addItem(withTitle: title, action: #selector(WriterWindow.performEditorAction(_:)),
                                keyEquivalent: key)
        item.representedObject = action
        item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: title)
        return item
    }

    static func search(_ menu: NSMenu) {
        add(menu, "查找…", "find", "magnifyingglass", key: "f")
        add(menu, "查找与替换…", "replace", "arrow.triangle.2.circlepath", key: "f")
            .keyEquivalentModifierMask = [.option, .command]
        add(menu, "查找下一个", "next", "chevron.down", key: "g")
        add(menu, "查找上一个", "previous", "chevron.up", key: "G")
    }

    static func format(_ menu: NSMenu) {
        add(menu, "粗体", "bold", "bold", key: "b")
        add(menu, "斜体", "italic", "italic", key: "i")
        add(menu, "删除线", "strike", "strikethrough")
        add(menu, "行内代码", "code", "chevron.left.forwardslash.chevron.right")
        add(menu, "链接", "link", "link", key: "k")
        menu.addItem(.separator())
        for (index, title) in ["一级标题", "二级标题", "三级标题"].enumerated() {
            let n = String(index + 1)
            add(menu, title, "heading" + n, n + ".circle", key: n)
                .keyEquivalentModifierMask = [.option, .command]
        }
        menu.addItem(.separator())
        for (title, action, icon, key) in [
            ("引用", "quote", "text.quote", "q"), ("无序列表", "bullet", "list.bullet", "8"),
            ("有序列表", "number", "list.number", "7"), ("任务列表", "task", "checklist", "9")
        ] {
            add(menu, title, action, icon, key: key).keyEquivalentModifierMask = [.option, .command]
        }
        menu.addItem(.separator())
        add(menu, "折叠或展开当前标题", "fold", "chevron.up.chevron.down", key: "l")
            .keyEquivalentModifierMask = [.option, .command]
        add(menu, "显示补全", "complete", "text.append", key: ".")
            .keyEquivalentModifierMask = [.option, .command]
    }

    private static let chartTypes = [
        ("折线图", "line", "chart.xyaxis.line"), ("柱状图", "column", "chart.bar"),
        ("条形图", "bar", "chart.bar.xaxis"), ("散点图", "scatter", "chart.dots.scatter"),
        ("饼图", "pie", "chart.pie"), ("环形图", "donut", "circle.circle"),
        ("数据表", "table", "tablecells"),
        ("点区间图", "interval", "chart.bar.xaxis"), ("面积图", "area", "chart.line.uptrend.xyaxis"),
        ("热力图", "heatmap", "square.grid.3x3.fill"), ("混淆矩阵", "confusion", "square.grid.3x3"),
        ("直方图", "histogram", "chart.bar.fill"), ("箱线图", "box", "chart.bar.doc.horizontal"),
        ("配对比较", "paired", "arrow.left.and.right"), ("时间线", "timeline", "timeline.selection")
    ]

    static func insert(_ menu: NSMenu) {
        add(menu, "表格…", "table", "tablecells").toolTip = "插入表格，或编辑光标所在的表格"
        let charts = NSMenu(title: "图表")
        let item = menu.addItem(withTitle: charts.title, action: nil, keyEquivalent: "")
        item.image = NSImage(systemSymbolName: "chart.xyaxis.line", accessibilityDescription: charts.title)
        item.submenu = charts
        add(charts, "引用数据文件…", "chartFile", "doc.badge.plus")
        add(charts, "将所选图表的数据嵌入正文", "chartFreeze", "doc.on.doc")
            .toolTip = "用当前已读取的行和列替换本地引用，嵌入上限 512 KiB，可撤销"
        charts.addItem(.separator())
        for (title, kind, icon) in chartTypes {
            add(charts, title, "chart." + kind, icon).toolTip = "转换选中的数据或当前表格，在空白处插入可编辑的示例"
        }
        menu.addItem(.separator())
        add(menu, "文件链接…", "attachments", "paperclip")
        add(menu, "脚注", "footnote", "text.badge.plus", key: "n")
            .keyEquivalentModifierMask = [.option, .command]
        add(menu, "围栏代码块", "fenced", "curlybraces", key: "c")
            .keyEquivalentModifierMask = [.option, .command]
        add(menu, "Mermaid 图解", "mermaid", "flowchart")
        menu.addItem(.separator())
        add(menu, "行内公式", "formula", "function")
        add(menu, "独立公式", "displayFormula", "sum")
        menu.addItem(.separator())
        add(menu, "PDF 分页符", "pageBreak", "rectangle.split.1x2")
            .toolTip = "让当前段落、标题或整个区块从新页开始"
        let placement = NSMenu(title: "PDF 图片位置")
        let picture = menu.addItem(withTitle: placement.title, action: nil, keyEquivalent: "")
        picture.image = NSImage(systemSymbolName: "photo", accessibilityDescription: placement.title)
        picture.submenu = placement
        for (title, value, icon) in [
            ("自动", "auto", "wand.and.stars"), ("原位", "here", "pin"),
            ("页顶", "top", "arrow.up.to.line"), ("页底", "bottom", "arrow.down.to.line")
        ] {
            add(placement, title, "layout.figure." + value, icon)
                .toolTip = "设置当前或选中的独立图片、图表或图解的位置。同页限制优先。"
        }
        add(menu, "所选内容尽量同页", "layout.keep", "text.badge.plus")
            .toolTip = "尽量将选中段落排在同一页，保留手动分页"
        add(menu, "解除同页限制", "layout.unkeep", "text.badge.minus")
            .toolTip = "解除光标所在或选中段落的同页限制"
    }

    static func chooseChartFile(_ editor: EditorSession) {
        guard let window = editor.webView.window else { return }
        guard let document = editor.document?.fileURL else {
            editor.errorText = "请先保存 Markdown 文档，再引用文档目录内的数据文件。"
            return
        }
        let root = document.deletingLastPathComponent().standardizedFileURL
        let panel = NSOpenPanel()
        panel.directoryURL = root
        panel.prompt = "插入"
        panel.message = "选择文档目录或子目录内的 UTF-8 数据文件（最大 4 MiB）。"
        panel.resolvesAliases = false
        panel.allowedContentTypes = ["csv", "tsv", "json", "jsonl"].compactMap { UTType(filenameExtension: $0) }
        let choice = NSPopUpButton(frame: .zero, pullsDown: false)
        choice.addItems(withTitles: chartTypes.map { $0.0 })
        choice.sizeToFit()
        choice.setAccessibilityLabel("图表类型")
        panel.accessoryView = choice
        panel.isAccessoryViewDisclosed = true
        panel.beginSheetModal(for: window) { response in
            guard response == .OK, let url = panel.url, editor.canEdit, document == editor.document?.fileURL else { return }
            let base = root.pathComponents
            let parts = url.standardizedFileURL.pathComponents
            let relative = parts.dropFirst(base.count)
            guard parts.starts(with: base), !relative.isEmpty, !relative.contains(where: { $0.hasPrefix(".") }) else {
                editor.errorText = "请选择文档所在目录或其子目录内的普通数据文件。"
                return
            }
            let kind = chartTypes[choice.indexOfSelectedItem].1
            editor.call("window.sunpig.command(action, path)",
                        ["action": "chart." + kind, "path": relative.joined(separator: "/")])
        }
    }
}

// Keep WebKit's native editing, dictionary and service commands.
@MainActor
final class WritingWebView: WKWebView {
    weak var editor: EditorSession?
    var editorContext = false

    // WebKit handles bitmap drops itself. Finder gives AppKit file URLs for
    // ordinary attachments, so a relative link does not need any file bytes.
    private func attachments(_ sender: NSDraggingInfo) -> [URL]? {
        guard editor?.canEdit == true,
              let files = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self],
                options: [.urlReadingFileURLsOnly: true]) as? [URL],
              files.contains(where: { !["png","jpg","jpeg","webp","heic","avif","gif","tif","tiff"]
                    .contains($0.pathExtension.lowercased()) }) else { return nil }
        return files
    }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        attachments(sender) != nil ? .copy : super.draggingEntered(sender)
    }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        attachments(sender) != nil ? .copy : super.draggingUpdated(sender)
    }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        attachments(sender) != nil || super.prepareForDragOperation(sender)
    }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard let files = attachments(sender), let editor else { return super.performDragOperation(sender) }
        let point = convert(sender.draggingLocation, from: nil)
        let origin = CGPoint(x: point.x, y: isFlipped ? point.y : bounds.height-point.y)
        Task { await editor.insertAttachments(files, point: origin) }
        return true
    }

    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        super.willOpenMenu(menu, with: event)
        guard editorContext, editor?.canEdit == true else { return }
        let format = NSMenu(title: "格式")
        let insert = NSMenu(title: "插入")
        EditingMenu.format(format)
        EditingMenu.insert(insert)
        menu.insertItem(.separator(), at: 0)
        for group in [insert, format] {
            menu.insertItem(withTitle: group.title, action: nil, keyEquivalent: "", at: 0).submenu = group
        }
    }
}
