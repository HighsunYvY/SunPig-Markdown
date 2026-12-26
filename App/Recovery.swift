import AppKit
import Darwin

/// Keep crash copies separate from the user's Markdown. A per-draft lease
/// also protects an open document from recovery in a second app instance.
final class DraftStorage: @unchecked Sendable {
    struct Record: Codable, Sendable {
        let bytes: Data
        let original: URL?
        let date: Date
        let settings: ReportSettings?
    }
    private static var base: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent(Bundle.main.bundleIdentifier ?? "app.sunpig.markdown", isDirectory: true)
            .appendingPathComponent("Recovery", isDirectory: true)
    }
    let folder: URL
    private var record: URL { folder.appendingPathComponent("Writing.plist") }
    private var lease: Int32 = -1
    private let serial = DispatchQueue(label: "app.sunpig.recovery", qos: .utility)
    private var closed = false
    init(folder: URL? = nil) {
        self.folder = folder ?? Self.base.appendingPathComponent(UUID().uuidString, isDirectory: true)
    }
    deinit { if lease >= 0 { Darwin.close(lease) } }
    private func acquire() throws {
        guard !closed else { throw CancellationError() }
        if lease >= 0 { return }
        try FileManager.default.createDirectory(
            at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let fd = Darwin.open(folder.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY)
        guard fd >= 0 else { throw CocoaError(.fileWriteNoPermission) }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            Darwin.close(fd)
            throw FileIssue("草稿正在使用。")
        }
        lease = fd
    }
    func prepare() throws -> URL {
        try serial.sync {
            try acquire()
            return folder
        }
    }
    func write(_ value: Record) async throws {
        try await withCheckedThrowingContinuation { continuation in
            serial.async {
                do {
                    try self.acquire()
                    let bytes = try PropertyListEncoder().encode(value)
                    try bytes.write(to: self.record, options: .atomic)
                    continuation.resume(returning: ())
                } catch { continuation.resume(throwing: error) }
            }
        }
    }
    func clear() {
        serial.async {
            if !self.closed && self.lease >= 0 { try? FileManager.default.removeItem(at: self.record) }
        }
    }
    func discard() {
        serial.sync {
            guard !closed else { return }
            closed = true
            if lease >= 0 {
                try? FileManager.default.removeItem(at: folder)
                Darwin.close(lease)
                lease = -1
            }
        }
    }
    static func pending() -> [DraftStorage] {
        let manager = FileManager.default
        let urls =
            (try? manager.contentsOfDirectory(
                at: base, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])) ?? []
        return urls.compactMap { url in
            guard UUID(uuidString: url.lastPathComponent) != nil else { return nil }
            let storage = DraftStorage(folder: url)
            guard manager.fileExists(atPath: storage.record.path), (try? storage.prepare()) != nil else {
                return nil
            }
            return storage
        }
    }
    func read() throws -> Record {
        try PropertyListDecoder().decode(Record.self, from: Data(contentsOf: record))
    }
    @MainActor static func offerRecovery() {
        for store in pending() {
            do {
                let item = try store.read()
                let alert = NSAlert()
                alert.messageText = "恢复未保存的文稿？"
                let name = item.original?.lastPathComponent ?? "未命名"
                alert.informativeText = "\(name) · \(item.date.formatted())\n恢复为独立副本，原文件保留。"
                alert.addButton(withTitle: "恢复副本")
                alert.addButton(withTitle: "稍后").keyEquivalent = "\u{1b}"
                alert.addButton(withTitle: "丢弃草稿…")
                switch alert.runModal() {
                case .alertFirstButtonReturn:
                    let copy = MarkdownDocument()
                    try copy.recover(item, storage: store)
                    NSDocumentController.shared.addDocument(copy)
                    copy.makeWindowControllers()
                    copy.showWindows()
                case .alertThirdButtonReturn:
                    let confirm = NSAlert()
                    confirm.messageText = "丢弃这份未保存的草稿与临时图片？"
                    confirm.addButton(withTitle: "保留")
                    confirm.addButton(withTitle: "丢弃")
                    if confirm.runModal() == .alertSecondButtonReturn { store.discard() }
                default: break
                }
            } catch { NSApp.presentError(error) }
        }
    }
}
