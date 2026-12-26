import AppKit
import UniformTypeIdentifiers
import WebKit

struct WebSnapshot: Decodable, Sendable {
    let title, html: String
    let images: [String]
    let math: Bool

    // Only bundle assets referenced by this export. A self-contained file
    // contains neither the app bridge nor a script capable of loading data.
    func bytes(folder: URL?, assets: URL) throws -> Data {
        let base = assets.appendingPathComponent("Web/_astro", isDirectory: true)
        let files = try FileManager.default.contentsOfDirectory(at: base, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "css" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
        guard !files.isEmpty else { throw FileIssue("缺少网页样式，请重新构建应用。") }
        var css = try files.map { try String(contentsOf: $0, encoding: .utf8) }.joined(separator: "\n")
        let fontRule = #/@font-face\{[^{}]*?src:url\(["']?([^"')]+)["']?\)[^{}]*\}/#
        for match in css.matches(of: fontRule).reversed() {
            let replacement: String
            if math {
                let url = String(match.1)
                let embedded: String
                if url.hasPrefix("data:font/woff2;base64,") {
                    embedded = url
                } else {
                    let name = String(url.dropFirst("/_astro/".count))
                    guard url.hasPrefix("/_astro/"), name.hasSuffix(".woff2"), !name.contains("/") else {
                        throw FileIssue("无法嵌入公式字体。")
                    }
                    let data = try Data(contentsOf: base.appendingPathComponent(name))
                    embedded = "data:font/woff2;base64," + data.base64EncodedString()
                }
                let prefix = String(match.output.0).components(separatedBy: "src:")[0]
                replacement = prefix + "src:url(" + embedded + ") format(\"woff2\")}"
            } else {
                replacement = ""
            }
            css.replaceSubrange(match.range, with: replacement)
        }
        guard !css.contains("/_astro/") else { throw FileIssue("存在未嵌入的样式资源，请检查应用版本。") }
        var content = html
        guard images.count <= 1024 else { throw FileIssue("插图过多，请分篇导出。") }
        var total = 0
        for (index, path) in images.enumerated() {
            guard let folder else { throw FileIssue("请先保存文稿并检查图片位置。") }
            let file = try LocalResources.imageBytes(folder, path: path)
            total += file.data.count
            guard total <= 128 * 1024 * 1024 else { throw FileIssue("图片合计超过 128 MiB，建议改用文稿包。") }
            content = content.replacingOccurrences(
                of: "src=\"sp-image-\(index)\"",
                with: "src=\"data:\(file.mime);base64,\(file.data.base64EncodedString())\"")
        }
        let safe = title.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
        let noticeURL = assets.appendingPathComponent("ThirdPartyNotices.txt")
        let notices = (try? String(contentsOf: noticeURL, encoding: .utf8)) ?? ""
        // The build emits the font copyright and OFL after the dependency
        // list. Preserve both in exported documents containing math glyphs.
        let licenses = math ? Self.fontNotice(notices) : ""
        let output = """
            <!doctype html><html lang="zh-CN" data-mode="read"><head><meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'">
            <title>\(safe)</title><style>\(css)
            html,body,#reader{overflow:visible;height:auto;margin:0}
            #reader{display:block;max-width:calc(100% - 36px);margin:auto}
            #reader .prose{width:100%;max-width:740px;margin:auto;padding:44px 0 84px}
            #reader .prose table{max-width:100%} .sp-chart svg,.sp-diagram svg{max-width:100%;height:auto}
            @media print{#reader .prose{padding:0} pre,figure,tr{break-inside:avoid}thead{display:table-header-group}}
            </style></head><body><main id="reader">\(content)</main>\(licenses)</body></html>
            """
        return Data(output.utf8)
    }

    private static func fontNotice(_ text: String) -> String {
        guard !text.isEmpty else { return "" }
        let start =
            text.range(of: "KaTeX fonts", options: .caseInsensitive)?.lowerBound ?? text.range(
                of: "SIL OPEN FONT LICENSE", options: .caseInsensitive)?.lowerBound ?? text.startIndex
        let payload = String(text[start...]).components(separatedBy: String(repeating: "=", count: 72))[0]
            .replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        return "<template><pre>" + payload + "</pre></template>"
    }
}

extension EditorSession {
    func webResult<T: Decodable>(_ action: String, as type: T.Type) async throws -> T {
        guard ready, !tableEditing, !importingImages else { throw FileIssue("请先完成当前编辑或文件导入。") }
        do {
            let result = try await webView.callAsyncJavaScript(
                "return await window.sunpig.files(kind)",
                arguments: ["kind": action], in: nil, contentWorld: .page)
            guard let result else { throw FileIssue("无法获取文档内容。") }
            return try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: result))
        } catch {
            if let message = (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String {
                throw FileIssue(message)
            }
            throw error
        }
    }

    func exportHTML() {
        guard let window = webView.window, let assets = Bundle.main.resourceURL else { return }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.html]
        panel.directoryURL = ExportLocation.directory(for: document?.fileURL)
        panel.nameFieldStringValue =
            (document?.fileURL?.deletingPathExtension().lastPathComponent ?? "未命名") + ".html"
        panel.beginSheetModal(for: window) { [weak self] result in
            guard let self, result == .OK, let url = panel.url else { return }
            Task {
                do {
                    let snapshot = try await self.webResult("offline", as: WebSnapshot.self)
                    let base = self.document?.imageFolder
                    try await Task.detached(priority: .userInitiated) {
                        try snapshot.bytes(folder: base, assets: assets).write(to: url, options: .atomic)
                    }.value
                    ExportLocation.record(url)
                } catch { self.errorText = "网页导出失败。" + error.localizedDescription }
            }
        }
    }

    func exportProject() {
        guard let window = webView.window, let document else { return }
        Task {
            do {
                let text = document.contents
                let manifest = try await webResult("manifest", as: ProjectAssets.self)
                guard document.contents == text else { throw FileIssue("文稿已更新，请重新打包。") }
                let name = document.fileURL?.lastPathComponent ?? "未命名.md"
                let summary = "含正文、\(manifest.images.count) 张图片及 \(manifest.charts.count) 份完整图表源数据。"
                let panel = NSSavePanel()
                panel.directoryURL = ExportLocation.directory(for: document.fileURL)
                panel.message = summary + "分享前请检查数据中未展示的列。选择新的文件夹名称。"
                panel.nameFieldStringValue = (name as NSString).deletingPathExtension + " 文稿包"
                panel.prompt = "打包"
                let include = NSButton(
                    checkboxWithTitle: "一并复制 \(manifest.links.count) 个本地附件", target: nil, action: nil)
                include.sizeToFit()
                if !manifest.links.isEmpty { panel.accessoryView = include }
                let result = await panel.beginSheetModal(for: window)
                guard result == .OK, let url = panel.url else { return }
                guard document.contents == text else { throw FileIssue("文稿已更新，请重新打包。") }
                let bytes = try document.data(ofType: "Markdown")
                let folder = document.imageFolder
                let data = resources.snapshot
                let attachments = include.state == .on
                try await Task.detached(priority: .userInitiated) {
                    try manifest.package(
                        at: url, markdown: bytes, name: name, root: folder, snapshot: data,
                        attachments: attachments)
                }.value
                ExportLocation.record(url)
                NSWorkspace.shared.activateFileViewerSelecting([url])
            } catch { errorText = "打包失败。" + error.localizedDescription }
        }
    }
}
