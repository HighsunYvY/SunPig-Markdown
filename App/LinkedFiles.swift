import AppKit
import UniformTypeIdentifiers
import WebKit

extension EditorSession {
    func local(_ info: [String: String]) async throws -> Any {
        guard let root = document?.imageFolder, ready, let window = webView.window else {
            throw FileIssue("请先将文稿保存到本机文件夹。")
        }
        switch info["action"] {
        case "listImages":
            let folder = info["folder"] ?? ""
            return try await Task.detached(priority: .utility) {
                try ProjectAssets.imageList(folder, root: root)
            }.value
        case "open":
            let href = info["path"] ?? ""
            let raw = String(href.prefix { $0 != "?" && $0 != "#" })
            guard let path = raw.removingPercentEncoding, !path.hasPrefix("/") else {
                throw FileIssue("文件路径无效。")
            }
            let relative = path.components(separatedBy: "/").filter { $0 != "." }.joined(separator: "/")
            let url = try ProjectAssets.url(relative, under: root)
            if ["md", "markdown", "mdown"].contains(url.pathExtension.lowercased()) {
                NSDocumentController.shared.openDocument(withContentsOf: url, display: true) { _, _, error in
                    if let error { NSApp.presentError(error) }
                }
            } else {
                // A Markdown link may point to an executable or a script.
                // Only reveal arbitrary attachments. Never launch a program.
                NSWorkspace.shared.activateFileViewerSelecting([url])
            }
            return true
        case "locate":
            let panel = NSOpenPanel()
            panel.title = "重新定位图片"
            panel.message = "文稿目录中的图片会使用相对路径，其他图片会复制到 images。"
            panel.prompt = "使用图片"
            panel.directoryURL = root
            panel.allowedContentTypes = [.image]
            guard await panel.beginSheetModal(for: window) == .OK, let url = panel.url else { return "" }
            guard document?.imageFolder == root else { throw FileIssue("文件夹已改变，请重试。") }
            let path: String
            if let local = Self.subpath(url, in: root), (try? LocalResources.imageBytes(root, path: local)) != nil
            {
                path = local
            } else {
                let link = try await Task.detached(priority: .userInitiated) {
                    let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? Int.max
                    guard size <= LocalResources.maxImageBytes else { throw FileIssue("图片超过 24 MiB。") }
                    return try LocalResources.storeImage(Data(contentsOf: url), in: root)
                }.value
                document?.rememberImage(link, in: root)
                path = link
            }
            return path.addingPercentEncoding(
                withAllowedCharacters:
                    CharacterSet.urlPathAllowed.subtracting(CharacterSet(charactersIn: "()#?%"))) ?? path
        default: throw FileIssue("文件操作不受支持。")
        }
    }

    private static func subpath(_ url: URL, in folder: URL) -> String? {
        let parent = folder.standardizedFileURL.pathComponents
        let target = url.standardizedFileURL.pathComponents
        guard target.starts(with: parent) else { return nil }
        let result = target.dropFirst(parent.count).joined(separator: "/")
        return ProjectAssets.safe(result) ? result : nil
    }

    func chooseAttachments() {
        guard let window = webView.window else { return }
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.directoryURL = document?.imageFolder
        panel.prompt = "插入链接"
        panel.beginSheetModal(for: window) { [weak self] result in
            guard result == .OK else { return }
            Task { await self?.insertAttachments(panel.urls) }
        }
    }

    func insertAttachments(_ files: [URL], point: CGPoint? = nil) async {
        guard canEdit, let window = webView.window, let root = document?.fileURL?.deletingLastPathComponent()
        else {
            errorText = "请先保存文稿，再添加附件链接。"
            return
        }
        guard !files.isEmpty, files.count <= 50 else {
            errorText = "每次最多添加 50 个附件。"
            return
        }
        let choices = files.map { Self.subpath($0, in: root) }
        let external = choices.contains(nil)
        let confirm = NSAlert()
        confirm.messageText = "插入 \(files.count) 个文件链接"
        confirm.informativeText =
            external
            ? "包含文稿目录之外的文件。复制后使用 attachments 目录内的相对路径，原文件保留在原处。" : "可以直接引用现有文件。复制会在文稿旁的 attachments 目录保存副本。"
        if !external { confirm.addButton(withTitle: "仅插入相对链接") }
        confirm.addButton(withTitle: "复制并插入")
        confirm.addButton(withTitle: "取消").keyEquivalent = "\u{1b}"
        let reply = await confirm.beginSheetModal(for: window)
        guard reply == .alertFirstButtonReturn || (!external && reply == .alertSecondButtonReturn),
            canEdit, root == document?.fileURL?.deletingLastPathComponent()
        else { return }
        let copy = external || reply == .alertSecondButtonReturn
        let before = document?.contents
        do {
            let links = try await Task.detached(priority: .userInitiated) { () throws -> [[String: String]] in
                var result = [[String: String]]()
                for (i, url) in files.enumerated() {
                    let name = url.lastPathComponent
                    var path = choices[i] ?? ""
                    if copy {
                        path = "attachments/" + name
                        _ = try ProjectAssets.place(ProjectAssets.attachment(url), at: path, under: root)
                    } else {
                        _ = try ProjectAssets.url(path, under: root)
                    }
                    result.append(["name": name, "path": path])
                }
                return result
            }.value
            guard canEdit, document?.contents == before, root == document?.fileURL?.deletingLastPathComponent()
            else {
                throw FileIssue("文稿已更改，请在新位置重新插入链接。")
            }
            var args: [String: Any] = ["links": links, "x": NSNull(), "y": NSNull()]
            if let point {
                args["x"] = point.x
                args["y"] = point.y
            }
            call("return await window.sunpig.addLinks(links,x,y)", args)
        } catch { errorText = error.localizedDescription }
    }
}
