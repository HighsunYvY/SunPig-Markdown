import AppKit

@main
@MainActor
final class Application: NSObject, NSApplicationDelegate, NSMenuDelegate {
    static func main() {
        let app = NSApplication.shared
        let delegate = Application()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        AppearanceSettings.shared.apply()
        delegate.installMenus()
        _ = NSDocumentController.shared
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.activate(ignoringOtherApps: true)
        DispatchQueue.main.async {
            DraftStorage.offerRecovery()
            self.updates.start()
            self.suggestSkillUpdate()
        }
    }

    private var codexWindow: CodexIntegrationWindow?
    private var pendingSkillUpdate: CodexSkills.Status?
    private let checkedSkillsKey = "checkedBundledCodexVersion"
    private let skillWindowEvents = [NSApplication.didBecomeActiveNotification,
                                     NSWindow.didBecomeKeyNotification, NSWindow.didEndSheetNotification]
    private lazy var updates = SoftwareUpdates { [weak self] in
        self?.codexWindow?.changingFiles == true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard codexWindow?.changingFiles == true else { return .terminateNow }
        let alert = NSAlert()
        alert.messageText = "正在更改 Codex 技能"
        alert.informativeText = "请等技能处理完成后再退出 SunPig。"
        alert.runModal()
        return .terminateCancel
    }

    private func suggestSkillUpdate() {
        let defaults = UserDefaults.standard
        guard SoftwareUpdates.installed,
              let version = Bundle.main.infoDictionary?["SunPigCodexVersion"] as? String,
              defaults.string(forKey: checkedSkillsKey) != version else { return }
        let store = CodexSkills.current
        Task {
            do {
                let suggestion = try await Task.detached(priority: .utility) {
                    try store.pendingUpdate()
                }.value
                guard let suggestion, codexWindow == nil else {
                    defaults.set(version, forKey: checkedSkillsKey)
                    return
                }
                guard suggestion.version == version else { return }
                pendingSkillUpdate = suggestion
                // The installer may relaunch us in the background. Wait for the
                // app to be active and any launch or recovery sheet to finish.
                for event in skillWindowEvents {
                    NotificationCenter.default.addObserver(self, selector: #selector(retrySkillSuggestion),
                                                           name: event, object: nil)
                }
                showPendingSkillUpdate()
            } catch {
                // Defer inaccessible folders to the explicit manager. Retry at next launch.
            }
        }
    }

    @objc private func retrySkillSuggestion(_ notification: Notification) {
        DispatchQueue.main.async { self.showPendingSkillUpdate() }
    }

    private func showPendingSkillUpdate() {
        guard let suggestion = pendingSkillUpdate, NSApp.isActive, NSApp.modalWindow == nil,
              NSApp.keyWindow?.attachedSheet == nil, NSApp.keyWindow?.sheetParent == nil else { return }
        clearSkillSuggestion()
        codexWindow = CodexIntegrationWindow()
        codexWindow?.present(suggestion: suggestion)
    }

    private func clearSkillSuggestion() {
        guard let suggestion = pendingSkillUpdate else { return }
        pendingSkillUpdate = nil
        for event in skillWindowEvents {
            NotificationCenter.default.removeObserver(self, name: event, object: nil)
        }
        UserDefaults.standard.set(suggestion.version, forKey: checkedSkillsKey)
    }

    @objc private func showAbout(_ sender: Any?) {
        // AppKit prefixes digit-leading application versions with "Version".
        // Use its attributed text area to show just the public release code.
        let code = Bundle.main.infoDictionary?["SunPigReleaseCode"] as? String ?? ""
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .center
        let label = NSAttributedString(string: code, attributes: [
            .font: NSFont.monospacedSystemFont(ofSize: 13, weight: .medium),
            .foregroundColor: NSColor.secondaryLabelColor,
            .paragraphStyle: paragraph,
            .kern: 1
        ])
        NSApp.orderFrontStandardAboutPanel(options: [
            .applicationVersion: "", .version: "", .credits: label
        ])
    }

    @objc private func showCodexIntegration(_ sender: Any?) {
        clearSkillSuggestion()
        if codexWindow == nil { codexWindow = CodexIntegrationWindow() }
        codexWindow?.present()
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let urls = NSDocumentController.shared.recentDocumentURLs
        for file in urls.prefix(20) {
            let same = urls.filter { $0.lastPathComponent == file.lastPathComponent }.count > 1
            let label = file.lastPathComponent + (same ? " – " + file.deletingLastPathComponent().lastPathComponent : "")
            let item = menu.addItem(withTitle:label, action:#selector(openRecent(_:)), keyEquivalent:"")
            item.representedObject = file
            item.toolTip = file.path
            item.target = self
        }
        if !urls.isEmpty { menu.addItem(.separator()) }
        let clear = menu.addItem(withTitle:"清除菜单", action:#selector(NSDocumentController.clearRecentDocuments(_:)),
                                 keyEquivalent:"")
        clear.target = NSDocumentController.shared
        clear.isEnabled = !urls.isEmpty
    }

    @objc private func openRecent(_ item: NSMenuItem) {
        guard let file = item.representedObject as? URL else { return }
        NSDocumentController.shared.openDocument(withContentsOf:file,display:true) { _,_,error in
            if let error { NSApp.presentError(error) }
        }
    }

    private func installMenus() {
        let root = NSMenu()
        NSApp.mainMenu = root
        func menu(_ name: String) -> NSMenu {
            let item = root.addItem(withTitle: name, action: nil, keyEquivalent: "")
            let submenu = NSMenu(title: name)
            item.submenu = submenu
            return submenu
        }
        let app = menu("SunPig Markdown")
        app.addItem(withTitle: "关于 SunPig Markdown", action: #selector(showAbout(_:)), keyEquivalent: "").target = self
        updates.addMenuItems(to: app)
        app.addItem(.separator())
        app.addItem(withTitle: "设置…", action: #selector(GeneralSettingsWindow.present(_:)), keyEquivalent: "")
            .target = GeneralSettingsWindow.shared
        app.addItem(withTitle: "Codex 集成…", action: #selector(showCodexIntegration(_:)), keyEquivalent: "").target = self
        app.addItem(.separator())
        app.addItem(withTitle: "隐藏 SunPig Markdown", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "退出 SunPig Markdown", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let file = menu("文件")
        file.addItem(withTitle: "新建", action: #selector(NSDocumentController.newDocument(_:)), keyEquivalent: "n")
        file.addItem(withTitle: "打开…", action: #selector(NSDocumentController.openDocument(_:)), keyEquivalent: "o")
        file.addItem(.separator())
        file.addItem(withTitle:"打开文件夹…", action:#selector(WriterWindow.chooseFolder(_:)),keyEquivalent:"o")
            .keyEquivalentModifierMask = [.option,.command]
        let recent = NSMenu(title:"打开最近使用")
        recent.delegate = self
        file.addItem(withTitle:recent.title,action:nil,keyEquivalent:"").submenu = recent
        file.addItem(withTitle: "关闭", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        file.addItem(withTitle: "保存", action: #selector(NSDocument.save(_:)), keyEquivalent: "s")
        file.addItem(withTitle: "另存为…", action: #selector(NSDocument.saveAs(_:)), keyEquivalent: "S")
        file.addItem(.separator())
        let styles = WriterWindow.makePDFStyleMenu()
        file.addItem(withTitle: styles.title, action: nil, keyEquivalent: "").submenu = styles
        file.addItem(withTitle: "排版与导出…", action: #selector(WriterWindow.layoutOptions(_:)), keyEquivalent: ",")
        file.addItem(withTitle: "导出 PDF…", action: #selector(WriterWindow.exportPDF(_:)), keyEquivalent: "E")
        file.addItem(withTitle: "导出离线网页…", action: #selector(WriterWindow.exportHTML(_:)), keyEquivalent: "")
        file.addItem(withTitle: "导出文稿包…", action: #selector(WriterWindow.exportProject(_:)), keyEquivalent: "")
        let edit = menu("编辑")
        for (label, command, key) in [("撤销", "undo", "z"), ("重做", "redo", "Z")] {
            let item = edit.addItem(withTitle: label, action: #selector(WriterWindow.performHistory(_:)), keyEquivalent: key)
            item.representedObject = command
        }
        for (label, command, key) in [
            ("剪切", "cut:", "x"),
            ("拷贝", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")
        ] {
            edit.addItem(withTitle: label, action: NSSelectorFromString(command), keyEquivalent: key)
        }
        edit.addItem(.separator())
        EditingMenu.search(edit)
        EditingMenu.insert(menu("插入"))
        EditingMenu.format(menu("格式"))
        let view = menu("显示")
        WriterWindow.addModeItems(to: view)
        view.addItem(.separator())
        view.addItem(withTitle:"导航侧栏",action:#selector(WriterWindow.toggleSidebar(_:)),keyEquivalent:"s")
            .keyEquivalentModifierMask = [.control,.command]
        view.addItem(withTitle: "右侧预览", action: #selector(WriterWindow.togglePreview(_:)), keyEquivalent: "p")
            .keyEquivalentModifierMask = [.option, .command]
        for (title, key, step) in [("放大右栏预览", "+", 1), ("缩小右栏预览", "-", -1), ("恢复右栏预览缩放", "0", 0)] {
            view.addItem(withTitle: title, action: #selector(WriterWindow.zoomPreview(_:)), keyEquivalent: key).tag = step
        }
        let zoomIn = view.addItem(withTitle: "放大右栏预览", action: #selector(WriterWindow.zoomPreview(_:)), keyEquivalent: "=")
        zoomIn.tag = 1
        zoomIn.isHidden = true
        zoomIn.allowsKeyEquivalentWhenHidden = true
        view.addItem(withTitle: "章节索引", action: #selector(WriterWindow.showOutline(_:)), keyEquivalent: "O")
        view.addItem(withTitle: "返回上一处", action: #selector(WriterWindow.goBack(_:)), keyEquivalent: "[")
        view.addItem(withTitle: "字数统计", action: #selector(WriterWindow.showStatistics(_:)), keyEquivalent: "I")
        view.addItem(withTitle: "切换纸张宽度", action: #selector(WriterWindow.togglePaper(_:)), keyEquivalent: "P")
        view.addItem(withTitle: "写作页界", action: #selector(WriterWindow.toggleHints(_:)), keyEquivalent: "")
        view.addItem(withTitle: "并排分页预览", action: #selector(WriterWindow.toggleProof(_:)), keyEquivalent: "")
        view.addItem(withTitle: "重新载入图表数据", action: #selector(WriterWindow.refreshCharts(_:)), keyEquivalent: "")
        view.addItem(withTitle: "外观", action: nil, keyEquivalent: "").submenu = AppearanceSettings.shared.makeMenu()
        view.addItem(.separator())
        view.addItem(withTitle: "进入全屏幕", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
            .keyEquivalentModifierMask = [.command, .control]
        let windows = menu("窗口")
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windows
    }
}
