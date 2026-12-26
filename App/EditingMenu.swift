import AppKit
import WebKit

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
        add(menu, "一级标题", "heading1", "1.circle")
        add(menu, "二级标题", "heading2", "2.circle")
        add(menu, "三级标题", "heading3", "3.circle")
        menu.addItem(.separator())
        add(menu, "引用", "quote", "text.quote")
        add(menu, "无序列表", "bullet", "list.bullet")
        add(menu, "有序列表", "number", "list.number")
        add(menu, "任务列表", "task", "checklist")
    }

    static func insert(_ menu: NSMenu) {
        add(menu, "表格…", "table", "tablecells").toolTip = "插入表格，或编辑光标所在的表格"
        menu.addItem(.separator())
        add(menu, "行内公式", "formula", "function")
        add(menu, "独立公式", "displayFormula", "sum")
        menu.addItem(.separator())
        add(menu, "PDF 分页符", "pageBreak", "rectangle.split.1x2")
            .toolTip = "让当前段落、标题或整个区块从新页开始"
    }
}

// Keep WebKit's native editing, dictionary and service commands.
@MainActor
final class WritingWebView: WKWebView {
    weak var editor: EditorSession?
    var editorContext = false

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
