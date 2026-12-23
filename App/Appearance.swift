import AppKit

/// One app-wide preference. Each menu gets its own items, while AppKit propagates
/// the effective appearance to existing and newly opened document windows.
@MainActor
final class AppearanceSettings: NSObject {
    static let shared = AppearanceSettings()
    private static let key = "SunPigAppearance"

    private enum Choice: String, CaseIterable {
        case system, light, dark

        var title: String {
            switch self {
            case .system: "跟随系统"
            case .light: "始终浅色"
            case .dark: "始终深色"
            }
        }

        var symbol: String {
            switch self {
            case .system: "circle.lefthalf.filled"
            case .light: "sun.max"
            case .dark: "moon"
            }
        }

        var appearance: NSAppearance? {
            switch self {
            case .system: nil
            case .light: NSAppearance(named: .aqua)
            case .dark: NSAppearance(named: .darkAqua)
            }
        }
    }

    private var selection = Choice(rawValue: UserDefaults.standard.string(forKey: key) ?? "") ?? .system
    // Windows own their toolbar menus. Closing a document should release its items.
    private let items = NSHashTable<NSMenuItem>.weakObjects()

    func apply() {
        NSApp.appearance = selection.appearance
        for item in items.allObjects {
            item.state = (item.representedObject as? String) == selection.rawValue ? .on : .off
        }
    }

    func makeMenu() -> NSMenu {
        let menu = NSMenu(title: "外观")
        for choice in Choice.allCases {
            let item = menu.addItem(withTitle: choice.title, action: #selector(choose(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = choice.rawValue
            item.image = NSImage(systemSymbolName: choice.symbol, accessibilityDescription: nil)
            item.state = choice == selection ? .on : .off
            items.add(item)
        }
        return menu
    }

    @objc private func choose(_ item: NSMenuItem) {
        guard let value = item.representedObject as? String,
              let choice = Choice(rawValue: value), choice != selection else { return }
        selection = choice
        UserDefaults.standard.set(value, forKey: Self.key)
        apply()
    }
}
