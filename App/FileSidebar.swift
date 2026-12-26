import AppKit
import SwiftUI

struct ManuscriptFolder: View {
    let root: URL
    let current: URL?
    let close: () -> Void
    let choose: () -> Void
    @State private var refresh = 0

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 10) {
                Button(action: choose) { Label(root.lastPathComponent, systemImage: "folder").lineLimit(1) }
                    .help("打开其他文件夹")
                Spacer()
                Button {
                    refresh += 1
                } label: {
                    Image(systemName: "arrow.clockwise")
                }.help("刷新")
                Button(action: close) { Image(systemName: "sidebar.left") }.help("收起文件夹")
            }
            .font(.system(size: 12, weight: .medium))
            .buttonStyle(.plain)
            .padding(.horizontal, 10)
            .padding(.top, 12)
            Divider()
            ScrollView {
                FolderContents(folder: root, root: root, current: current, refresh: refresh)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 7).padding(.bottom, 12)
            }
        }
        .frame(minWidth: 158, idealWidth: 215, maxWidth: 344)
        .background(.regularMaterial)
    }
}

private struct FolderEntry: Identifiable {
    let url: URL
    let directory: Bool
    var id: URL { url }

    static func contents(_ folder: URL) throws -> [FolderEntry] {
        let keys: Set<URLResourceKey> = [
            .isDirectoryKey, .isRegularFileKey, .isPackageKey, .isSymbolicLinkKey, .isAliasFileKey,
        ]
        let children = try FileManager.default.contentsOfDirectory(
            at: folder, includingPropertiesForKeys: Array(keys),
            options: [.skipsHiddenFiles])
        var result: [FolderEntry] = []
        for url in children {
            try Task.checkCancellation()
            guard let resource = try? url.resourceValues(forKeys: keys), resource.isSymbolicLink == false,
                resource.isAliasFile != true, resource.isPackage != true
            else { continue }
            let directory = resource.isDirectory == true
            if directory
                || (resource.isRegularFile == true
                    && ["md", "markdown", "mdown"].contains(url.pathExtension.lowercased()))
            {
                result.append(FolderEntry(url: url, directory: directory))
            }
        }
        return result.sorted { a, b in
            a.directory == b.directory
                ? a.url.lastPathComponent.localizedStandardCompare(b.url.lastPathComponent) == .orderedAscending
                : a.directory
        }
    }
}

private struct FolderContents: View {
    let folder, root: URL
    let current: URL?
    let refresh: Int
    @State private var entries: [FolderEntry]?
    @State private var expanded = Set<URL>()
    @State private var error = false

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 2) {
            if let entries {
                if entries.isEmpty {
                    Text(error ? "无法读取文件夹" : "没有 Markdown 文稿").font(.caption).foregroundStyle(.secondary)
                }
                ForEach(entries) { item in
                    if item.directory {
                        let open = expanded.contains(item.url)
                        Button {
                            if open { expanded.remove(item.url) } else { expanded.insert(item.url) }
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: open ? "chevron.down" : "chevron.right").font(.caption2).frame(
                                    width: 10)
                                Image(systemName: open ? "folder.fill" : "folder").foregroundStyle(.secondary)
                                Text(item.url.lastPathComponent).lineLimit(1)
                            }.padding(5).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                        }.help(item.url.path)
                        if open {
                            FolderContents(folder: item.url, root: root, current: current, refresh: refresh)
                                .padding(.leading, 13)
                        }
                    } else {
                        let active = current?.standardizedFileURL == item.url.standardizedFileURL
                        Button {
                            NSDocumentController.shared.openDocument(withContentsOf: item.url, display: true) {
                                document, _, error in
                                if let error { NSApp.presentError(error) }
                                (document as? MarkdownDocument)?.showFolder(root)
                            }
                        } label: {
                            Label(item.url.lastPathComponent, systemImage: "doc.text")
                                .lineLimit(1).truncationMode(.middle)
                                .padding(.vertical, 6).padding(.leading, 17).padding(.trailing, 4)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(
                                    Color.primary.opacity(active ? 0.08 : 0), in: RoundedRectangle(cornerRadius: 6)
                                )
                                .contentShape(Rectangle())
                        }.help(item.url.path)
                    }
                }
            } else {
                ProgressView().controlSize(.small)
            }
        }
        .font(.system(size: 13)).buttonStyle(.plain)
        .task(id: refresh) {
            let load = Task.detached(priority: .utility) { try FolderEntry.contents(folder) }
            let result = await withTaskCancellationHandler(
                operation: { await load.result }, onCancel: { load.cancel() })
            guard !Task.isCancelled else { return }
            do {
                entries = try result.get()
                error = false
            } catch {
                entries = []
                self.error = true
            }
        }
    }
}

extension EditorSession {
    func chooseProject() {
        guard let window = webView.window else { return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.directoryURL = projectRoot ?? document?.imageFolder
        panel.prompt = "打开文件夹"
        panel.beginSheetModal(for: window) { [weak self] result in
            guard result == .OK, let folder = panel.url else { return }
            self?.projectRoot = folder
            self?.showFolder = true
        }
    }
}
