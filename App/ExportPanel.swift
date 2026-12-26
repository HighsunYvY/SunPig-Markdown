import AppKit
import UniformTypeIdentifiers

enum ExportLocation {
    private static let last = "lastExportFolder"
    static var remember: Bool {
        get { UserDefaults.standard.bool(forKey: "rememberExportFolder") }
        set { UserDefaults.standard.set(newValue, forKey: "rememberExportFolder") }
    }
    static func directory(for file: URL?) -> URL? {
        if remember, let saved = UserDefaults.standard.url(forKey: last),
            (try? saved.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
        {
            return saved
        }
        return file?.deletingLastPathComponent()
    }
    static func record(_ file: URL) {
        if remember { UserDefaults.standard.set(file.deletingLastPathComponent(), forKey: last) }
    }
}

@MainActor
final class PageRangeControl: NSObject, NSOpenSavePanelDelegate {
    let view: NSStackView
    private let first = NSTextField(string: "1")
    private let last: NSTextField
    private let count: Int
    private let select = NSButton(checkboxWithTitle: "导出指定页", target: nil, action: nil)

    init(_ count: Int) {
        self.count = count
        last = NSTextField(string: String(count))
        view = NSStackView(views: [
            select, first, NSTextField(labelWithString: "至"), last,
            NSTextField(labelWithString: "页，共 \(count) 页"),
        ])
        super.init()
        view.orientation = .horizontal
        view.spacing = 8
        view.edgeInsets = .init(top: 8, left: 14, bottom: 12, right: 14)
        select.target = self
        select.action = #selector(toggle)
        first.setAccessibilityLabel("起始页")
        last.setAccessibilityLabel("终止页")
        for field in [first, last] {
            field.widthAnchor.constraint(equalToConstant: 52).isActive = true
            field.alignment = .center
        }
        view.frame.size = view.fittingSize
        toggle()
    }
    @objc private func toggle() {
        first.isEnabled = select.state == .on
        last.isEnabled = first.isEnabled
    }

    var range: Range<Int>? {
        guard select.state == .on else { return 0..<count }
        guard let lower = Int(first.stringValue), let upper = Int(last.stringValue),
            lower >= 1, lower <= upper, upper <= count
        else { return nil }
        return (lower - 1)..<upper
    }

    func panel(_ sender: Any, validate url: URL) throws {
        guard range != nil else {
            throw NSError(
                domain: "SunPig.Pages", code: 1,
                userInfo: [
                    NSLocalizedDescriptionKey: "请填写 1 到 \(count) 之间的连续页码，起始页应小于或等于终止页。"
                ])
        }
    }
}
