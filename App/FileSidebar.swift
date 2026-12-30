import AppKit
import SwiftUI

struct WorkspaceSidebar: View {
    static let minimumWidth: CGFloat = 200
    static let defaultWidth = 236.0
    static let inset: CGFloat = 14
    struct Folders {
        var root: URL?
        var expanded = Set<String>()
    }

    @ObservedObject var editor: EditorSession
    @ObservedObject var navigation: PDFNavigation
    @Binding var folders: Folders

    var body: some View {
        VStack(spacing: 12) {
            SidebarTabs(selection: $editor.sidebarTab)
                .padding(.horizontal, Self.inset)
                .padding(.top, 18)

            switch editor.sidebarTab {
            case .files:
                if let root = editor.projectRoot {
                    ManuscriptFolder(root: root, current: editor.document?.fileURL, expanded: $folders.expanded,
                                     choose: editor.chooseProject, openFile: { open($0, in: root) })
                        .id(root)
                } else {
                    Button(action: editor.chooseProject) {
                        Label("打开文件夹…", systemImage: "folder.badge.plus")
                            .frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .padding(.horizontal, Self.inset + 7)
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
        .accessibilityElement(children: .contain)
        .accessibilityLabel("导航侧栏")
        .onChange(of: editor.sidebarTab, initial: true) {
            if editor.sidebarTab == .files, editor.projectRoot == nil {
                editor.projectRoot = editor.document?.fileURL?.deletingLastPathComponent()
            }
        }
        .onChange(of: editor.projectRoot, initial: true) {
            guard folders.root != editor.projectRoot else { return }
            folders = Folders(root: editor.projectRoot)
            revealDocument()
        }
        .onChange(of: editor.document?.fileURL) { revealDocument() }
    }

    private func revealDocument() {
        guard let root = editor.projectRoot?.standardizedFileURL,
              var parent = editor.document?.fileURL?.deletingLastPathComponent().standardizedFileURL,
              parent.pathComponents.starts(with: root.pathComponents) else { return }
        while parent.pathComponents.count > root.pathComponents.count {
            folders.expanded.insert(parent.path)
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

private struct SidebarTabs: View {
    @Binding var selection: SidebarTab
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focus: SidebarTab?
    @Namespace private var tabs

    var body: some View {
        HStack(spacing: 0) {
            tab("文件", .files)
            tab("大纲", .outline)
        }
        .buttonStyle(.plain)
        .padding(2)
        .background(Color.primary.opacity(0.055), in: RoundedRectangle(cornerRadius: 8))
        .animation(reduceMotion ? nil : .smooth(duration: 0.18), value: selection)
        .onMoveCommand { direction in
            guard direction == .left || direction == .right else { return }
            selection = direction == .left ? .files : .outline
            focus = selection
        }
    }

    private func tab(_ title: String, _ tab: SidebarTab) -> some View {
        let selected = selection == tab
        return Button { selection = tab } label: {
            Text(title)
                .font(.system(size: 13, weight: selected ? .medium : .regular))
                .foregroundStyle(selected ? Color.primary : .secondary)
                .frame(maxWidth: .infinity, minHeight: 24)
                .contentShape(Rectangle())
                .background {
                    if selected {
                        RoundedRectangle(cornerRadius: 6)
                            .fill(Color.white.opacity(scheme == .dark ? 0.15 : 1))
                            .shadow(color: .black.opacity(0.09), radius: 1, y: 0.5)
                            .matchedGeometryEffect(id: "selection", in: tabs)
                    }
                }
        }
        .focused($focus, equals: tab)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

// Keep hover state in each visible row so crossing a long outline never
// invalidates the heading index or the entire file tree.
struct SidebarRow<Content: View>: View {
    var selected = false
    @ViewBuilder let content: (Bool) -> Content
    @State private var hovering = false

    var body: some View {
        content(hovering)
            .background(selected ? Color.accentColor.opacity(0.14) : Color.primary.opacity(hovering ? 0.055 : 0),
                        in: RoundedRectangle(cornerRadius: 7))
            .contentShape(Rectangle())
            .onHover { hovering = $0 }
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
        VStack(spacing: 10) {
            HStack(spacing: 6) {
                Button(action: choose) {
                    Label(root.lastPathComponent, systemImage: "folder")
                        .lineLimit(1).truncationMode(.middle)
                        .frame(maxWidth: .infinity, minHeight: 28, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .help("打开其他文件夹")
                Button {
                    refresh += 1
                } label: {
                    Image(systemName: "arrow.clockwise").frame(width: 24, height: 24)
                        .contentShape(Rectangle())
                }
                .foregroundStyle(.secondary)
                .help("刷新").accessibilityLabel("刷新文件夹")
            }
            .font(.system(size: 13, weight: .medium))
            .buttonStyle(.plain)
            .frame(height: 30)
            .padding(.leading, 8).padding(.trailing, 4)
            .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
            .padding(.horizontal, WorkspaceSidebar.inset)
            ScrollView {
                FolderContents(folder: root, current: current, refresh: refresh, expanded: $expanded, openFile: openFile)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.bottom, 12)
            }
            .padding(.horizontal, WorkspaceSidebar.inset)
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
                    Text(error ? "无法读取文件夹" : "没有 Markdown 文稿")
                        .font(.callout).foregroundStyle(.secondary).padding(7)
                }
                ForEach(entries) { item in
                    if item.directory {
                        let path = item.url.standardizedFileURL.path
                        let open = expanded.contains(path)
                        SidebarRow { _ in
                            Button {
                                if open { expanded.remove(path) } else { expanded.insert(path) }
                            } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: open ? "chevron.down" : "chevron.right")
                                        .font(.caption2).frame(width: 10).foregroundStyle(.secondary)
                                    Image(systemName: open ? "folder.fill" : "folder").foregroundStyle(.secondary)
                                    Text(item.url.lastPathComponent).lineLimit(1).truncationMode(.middle)
                                }
                                .padding(.horizontal, 6)
                                .frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                            .accessibilityValue(open ? "已展开" : "已折叠")
                            .help(item.url.path)
                        }
                        if open {
                            FolderContents(folder: item.url, current: current, refresh: refresh,
                                           expanded: $expanded, openFile: openFile)
                                .padding(.leading, 13)
                        }
                    } else {
                        let active = current?.standardizedFileURL == item.url.standardizedFileURL
                        SidebarRow(selected: active) { _ in
                            Button {
                                openFile(item.url)
                            } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: "doc.text").foregroundStyle(.secondary).frame(width: 16)
                                    Text(item.url.lastPathComponent).lineLimit(1).truncationMode(.middle)
                                }
                                .padding(.leading, 22).padding(.trailing, 6)
                                .frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                            .accessibilityAddTraits(active ? .isSelected : [])
                            .help(item.url.path)
                        }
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
