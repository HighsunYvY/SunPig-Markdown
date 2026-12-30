import AppKit
#if canImport(Sparkle)
import Sparkle
#endif

/// Local builds can read the public release number, but never install a download.
/// Six-character release codes are labels. Only the integer build orders releases.
struct MacRelease: Decodable {
    let bundleIdentifier: String
    let architecture: String
    let code: String
    let build: Int

    static let releases = URL(string: "https://github.com/HighsunYvY/SunPig-Markdown/releases")!
    static let channel = URL(string: "https://raw.githubusercontent.com/HighsunYvY/SunPig-Markdown/updates/macos")!
    #if arch(arm64)
    static let arch = "arm64"
    #else
    static let arch = "x86_64"
    #endif

    static func parse(_ data: Data) throws -> Self {
        let release = try JSONDecoder().decode(Self.self, from: data)
        guard release.bundleIdentifier == "app.sunpig.markdown", release.architecture == arch,
              release.build > 0, release.code.wholeMatch(of: #/[0-9]{2}[A-Z][0-9A-F]{3}/#) != nil
        else { throw URLError(.cannotParseResponse) }
        return release
    }

    static func latest() async throws -> Self? {
        let url = channel.appendingPathComponent("SunPig-macOS-\(arch).json")
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpShouldSetCookies = false
        configuration.timeoutIntervalForResource = 30
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let (bytes, response) = try await session.bytes(for: URLRequest(url: url, timeoutInterval: 15))
        guard let http = response as? HTTPURLResponse, http.url?.scheme == "https" else {
            throw URLError(.badServerResponse)
        }
        if http.statusCode == 404 { return nil }
        guard http.statusCode == 200 else { throw URLError(.badServerResponse) }
        var data = Data()
        for try await byte in bytes {
            guard data.count < 4096 else { throw URLError(.dataLengthExceedsMaximum) }
            data.append(byte)
        }
        return try parse(data)
    }
}

@MainActor
final class SoftwareUpdates: NSObject, NSMenuItemValidation {
    private let installingSkills: () -> Bool
    nonisolated private let code = Bundle.main.infoDictionary?["SunPigReleaseCode"] as? String ?? "本地构建"
    private var checking = false
    private var startupError: String?
    #if canImport(Sparkle)
    private var updater: SPUUpdater?
    #endif

    init(installingSkills: @escaping () -> Bool) {
        self.installingSkills = installingSkills
    }

    func addMenuItems(to menu: NSMenu) {
        menu.addItem(withTitle: "检查更新…", action: #selector(check(_:)), keyEquivalent: "").target = self
        #if canImport(Sparkle)
        if Self.installed {
            menu.addItem(withTitle: "自动检查更新", action: #selector(toggleAutomatic(_:)), keyEquivalent: "").target = self
        }
        #endif
    }

    // A development copy or a read-only disk image is never an install target.
    static var installed: Bool {
        let bundle = Bundle.main
        guard bundle.bundleIdentifier == "app.sunpig.markdown" else { return false }
        let directory = bundle.bundleURL.deletingLastPathComponent().resolvingSymlinksInPath()
        return FileManager.default.urls(for: .applicationDirectory, in: [.localDomainMask, .userDomainMask])
            .contains { $0.resolvingSymlinksInPath().path == directory.path }
    }

    func start() {
        #if canImport(Sparkle)
        guard Self.installed, updater == nil else { return }
        let driver = SPUStandardUserDriver(hostBundle: .main, delegate: self)
        let service = SPUUpdater(hostBundle: .main, applicationBundle: .main, userDriver: driver, delegate: self)
        do {
            try service.start()
            updater = service
        } catch {
            startupError = error.localizedDescription
        }
        #endif
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        #if canImport(Sparkle)
        if item.action == #selector(toggleAutomatic(_:)) {
            item.state = updater?.automaticallyChecksForUpdates == true ? .on : .off
            return updater != nil
        }
        if let updater { return updater.canCheckForUpdates }
        #endif
        return !checking
    }

    @objc private func check(_ sender: NSMenuItem) {
        #if canImport(Sparkle)
        if let updater { updater.checkForUpdates(); return }
        #endif
        if let startupError {
            inform("无法启动更新器", message: startupError)
            return
        }
        guard !checking else { return }
        checking = true
        sender.title = "正在检查更新…"
        Task {
            defer { checking = false; sender.title = "检查更新…" }
            do {
                guard let release = try await MacRelease.latest() else {
                    inform("尚未找到适合这台 Mac 的发行包", message: "当前版本 \(code)。可在 GitHub 查看已发布的版本。")
                    return
                }
                let build = Int(Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "") ?? 0
                if release.build > build {
                    inform("可更新至 \(release.code)", message: "当前版本 \(code)。请从 GitHub 下载 \(MacRelease.arch) 安装镜像，保存文稿并退出后再替换应用。", release: release)
                } else {
                    inform("没有发现更高的构建版本", message: "本机 \(code) · GitHub \(release.code)。")
                }
            } catch {
                inform("暂时无法检查更新", message: "当前版本 \(code)。请检查网络连接，或稍后重试。")
            }
        }
    }

    private func inform(_ title: String, message: String, release: MacRelease? = nil) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message + "\n当前副本仅支持手动更新。"
        alert.addButton(withTitle: "好")
        alert.addButton(withTitle: "查看 GitHub 发行版")
        if alert.runModal() == .alertSecondButtonReturn {
            let url = release.map { MacRelease.releases.appendingPathComponent("tag").appendingPathComponent($0.code) }
            NSWorkspace.shared.open(url ?? MacRelease.releases)
        }
    }
}

#if canImport(Sparkle)
extension SoftwareUpdates: SPUUpdaterDelegate, SPUStandardUserDriverDelegate, SUVersionDisplay {
    @objc private func toggleAutomatic(_ sender: NSMenuItem) {
        updater?.automaticallyChecksForUpdates.toggle()
    }

    nonisolated func standardUserDriverRequestsVersionDisplayer() -> SUVersionDisplay? { self }

    nonisolated func formatUpdateVersion(fromUpdate update: SUAppcastItem,
                                         andBundleDisplayVersion display: AutoreleasingUnsafeMutablePointer<NSString>,
                                         withBundleVersion version: String) -> String {
        display.pointee = code as NSString
        return update.displayVersionString
    }

    nonisolated func formatBundleDisplayVersion(_ display: String, withBundleVersion version: String,
                                               matchingUpdate update: SUAppcastItem?) -> String { code }

    func updaterShouldRelaunchApplication(_ updater: SPUUpdater) -> Bool {
        let documents = NSDocumentController.shared.documents
        guard installingSkills() || documents.contains(where: { $0.isDocumentEdited ||
            ($0 as? MarkdownDocument)?.busyForUpdate == true }) else { return true }
        let alert = NSAlert()
        alert.messageText = "请先完成当前操作"
        alert.informativeText = "保存文稿、结束区块编辑或等待导入和技能安装完成后，再选择「检查更新…」。"
        alert.runModal()
        return false
    }
}
#endif
