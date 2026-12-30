import AppKit
import SwiftUI

/// Shared by all document windows. Keep the original preference keys.
@MainActor
final class GeneralSettingsWindow: NSObject {
    static let shared = GeneralSettingsWindow()

    private lazy var window: NSPanel = {
        let panel = NSPanel(contentRect: .zero, styleMask: [.titled, .closable],
                            backing: .buffered, defer: false)
        panel.title = "设置"
        panel.isReleasedWhenClosed = false
        panel.isRestorable = false
        panel.isFloatingPanel = true
        let host = NSHostingController(rootView: GeneralSettingsView())
        host.sizingOptions = [.preferredContentSize]
        panel.contentViewController = host
        panel.center()
        return panel
    }()

    @objc func present(_ sender: Any?) {
        window.makeKeyAndOrderFront(sender)
    }
}

private struct GeneralSettingsView: View {
    @AppStorage("autosaveNamed") private var autosaveNamed = false
    @AppStorage("rememberExportFolder") private var rememberDirectory = false

    var body: some View {
        Form {
            Section {
                Toggle("停笔后自动保存已命名文稿", isOn: $autosaveNamed)
                Toggle("导出时记住上次使用的文件夹", isOn: $rememberDirectory)
            } header: {
                Text("保存与导出")
            } footer: {
                Text("这些设置适用于本机的所有文稿。")
            }
        }
        .formStyle(.grouped)
        .frame(width: 378, height: 164)
    }
}
