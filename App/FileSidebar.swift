import AppKit
import SwiftUI

struct WorkspaceSidebar: View {
    static let minimumWidth: CGFloat = 200
    static let defaultWidth = 236.0
    @ObservedObject var editor: EditorSession
    @ObservedObject var navigation: PDFNavigation
    @State private var expanded = Set<String>()

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Picker("导航", selection: $editor.sidebarTab) {
                    Text("文件").tag(SidebarTab.files)
                    Text("大纲").tag(SidebarTab.outline)
                }
                .labelsHidden()
                .pickerStyle(.segmented)
                Button { editor.sidebarVisible = false } label: {
                    Image(systemName: "sidebar.left")
                        .frame(width: 24, height: 24)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(.secondary)
                .help("收起侧栏")
                .accessibilityLabel("收起侧栏")
            }
            .padding(10)

            switch editor.sidebarTab {
            case .files:
                if let root = editor.projectRoot {
                    ManuscriptFolder(root: root, current: editor.document?.fileURL, expanded: $expanded,
                                     choose: editor.chooseProject, openFile: { open($0, in: root) })
                        .id(root)
                } else {
                    VStack(spacing: 14) {
                        Image(systemName: "folder").font(.system(size: 30)).foregroundStyle(.secondary)
                        Button("打开文件夹…", action: editor.chooseProject).buttonStyle(.glass)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            case .outline:
                WorkspaceOutline(entries: editor.headings,
                                 currentLine: editor.mode == .pdf ? navigation.line : editor.currentLine,
                                 bookmarks: $editor.outlineBookmarks, focusRequest: $editor.outlineFocus,
                                 onFocusChange: { editor.toolbarChanged?() },
                                 onJump: { line in editor.jump(line) })
                    .disabled(editor.blockEditing || editor.missingPDFPreview)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .padding(6)
        .frame(minWidth: Self.minimumWidth, idealWidth: Self.defaultWidth)
        .onChange(of: editor.sidebarTab, initial: true) {
            if editor.sidebarTab == .files, editor.projectRoot == nil {
                editor.projectRoot = editor.document?.fileURL?.deletingLastPathComponent()
            }
        }
        .onChange(of: editor.projectRoot, initial: true) {
            expanded.removeAll()
            revealDocument()
        }
        .onChange(of: editor.document?.fileURL) { revealDocument() }
    }

    private func revealDocument() {
        guard let root = editor.projectRoot?.standardizedFileURL,
              var parent = editor.document?.fileURL?.deletingLastPathComponent().standardizedFileURL,
              parent.pathComponents.starts(with: root.pathComponents) else { return }
        while parent.pathComponents.count > root.pathComponents.count {
            expanded.insert(parent.path)
            parent.deleteLastPathComponent()
        }
    }

    private func open(_ url: URL, in root: URL) {
        NSDocumentController.shared.openDocument(withContentsOf: url, display: true) { document, alreadyOpen, error in
            if let error { NSApp.presentError(error); return }
            if !alreadyOpen { (document as? MarkdownDocument)?.showProject(root, from: editor) }
        }
    }
}

private struct ManuscriptFolder: View {
    let root: URL
    let current: URL?
    @Binding var expanded: Set<String>
    let choose: () -> Void
    let openFile: (URL) -> Void
    @State private var refresh = 0

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 10) {
                Button(action: choose) {
                    Label(root.lastPathComponent, systemImage: "folder")
                        .lineLimit(1).truncationMode(.middle)
                }
                .help("打开其他文件夹")
                Spacer(minLength: 0)
                Button {
                    refresh += 1
                } label: {
                    Image(systemName: "arrow.clockwise").frame(width: 24, height: 24)
                        .contentShape(Rectangle())
                }.help("刷新").accessibilityLabel("刷新文件夹")
            }
            .font(.system(size: 12, weight: .medium))
            .buttonStyle(.plain)
            .padding(.horizontal, 10)
            Divider()
            ScrollView {
                FolderContents(folder: root, current: current, refresh: refresh, expanded: $expanded, openFile: openFile)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 7).padding(.bottom, 12)
            }
        }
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
    let folder: URL
    let current: URL?
    let refresh: Int
    @State private var entries: [FolderEntry]?
    @Binding var expanded: Set<String>
    let openFile: (URL) -> Void
    @State private var error = false

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 2) {
            if let entries {
                if entries.isEmpty {
                    Text(error ? "无法读取文件夹" : "没有 Markdown 文稿").font(.caption).foregroundStyle(.secondary)
                }
                ForEach(entries) { item in
                    if item.directory {
                        let path = item.url.standardizedFileURL.path
                        let open = expanded.contains(path)
                        Button {
                            if open { expanded.remove(path) } else { expanded.insert(path) }
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: open ? "chevron.down" : "chevron.right").font(.caption2).frame(
                                    width: 10)
                                Image(systemName: open ? "folder.fill" : "folder").foregroundStyle(.secondary)
                                Text(item.url.lastPathComponent).lineLimit(1)
                            }.padding(5).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                        }.help(item.url.path)
                        if open {
                            FolderContents(folder: item.url, current: current, refresh: refresh,
                                           expanded: $expanded, openFile: openFile)
                                .padding(.leading, 13)
                        }
                    } else {
                        let active = current?.standardizedFileURL == item.url.standardizedFileURL
                        Button {
                            openFile(item.url)
                        } label: {
                            Label(item.url.lastPathComponent, systemImage: "doc.text")
                                .lineLimit(1).truncationMode(.middle)
                                .padding(.vertical, 6).padding(.leading, 17).padding(.trailing, 4)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(
                                    Color.accentColor.opacity(active ? 0.16 : 0), in: RoundedRectangle(cornerRadius: 7)
                                )
                                .contentShape(Rectangle())
                        }
                        .accessibilityAddTraits(active ? .isSelected : [])
                        .help(item.url.path)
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
    func showProject(_ folder: URL) {
        projectRoot = folder
        sidebarTab = .files
        sidebarVisible = true
    }

    func chooseProject() {
        guard let window = webView.window else { return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.directoryURL = projectRoot ?? document?.imageFolder
        panel.prompt = "打开文件夹"
        panel.beginSheetModal(for: window) { [weak self] result in
            guard result == .OK, let folder = panel.url else { return }
            self?.showProject(folder)
        }
    }
}
