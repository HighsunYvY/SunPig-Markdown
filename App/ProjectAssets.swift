import Darwin
import Foundation

struct FileIssue: LocalizedError {
    var errorDescription: String?
    init(_ note: String) { errorDescription = note }
}

extension URL {
    // Foundation can shorten /private/var and /private/tmp back to their
    // macOS aliases. Expand only those prefixes before O_NOFOLLOW_ANY checks
    // every component of the document and asset paths.
    var assetPathForOpen: String {
        let value = path
        if value == "/var" || value.hasPrefix("/var/") || value == "/tmp" || value.hasPrefix("/tmp/") {
            return "/private" + value
        }
        return value
    }
}

/// A manifest comes from the same parsed Markdown as the reader. Never copy
/// an entire source directory. A package contains only explicitly listed files.
struct ProjectAssets: Codable, Sendable {
    var images: [String] = []
    var charts: [String] = []
    var links: [String] = []
    var problems: [String] = []
    var files: [String] { Array(Set(images + charts + links)).sorted() }
    var empty: Bool { images.isEmpty && charts.isEmpty && links.isEmpty && problems.isEmpty }

    static func safe(_ path: String) -> Bool {
        guard !path.isEmpty, path.utf8.count < Int(MAXPATHLEN), !path.contains(":"),
            !path.contains("\\"), !path.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
        else { return false }
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        return parts.count <= 64 && parts.allSatisfy { !$0.isEmpty && !$0.hasPrefix(".") }
    }

    static func url(_ path: String, under root: URL, directory: Bool = false) throws -> URL {
        guard safe(path), root.isFileURL else { throw FileIssue("仅支持文稿目录内的相对路径。") }
        let url = root.appendingPathComponent(path)
        let flags = O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOFOLLOW_ANY
        let fd = Darwin.open(url.assetPathForOpen, flags)
        guard fd >= 0 else { throw FileIssue("无法打开「\(path)」。请检查相对路径和访问权限。") }
        defer { Darwin.close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == (directory ? S_IFDIR : S_IFREG),
            info.st_flags & UInt32(UF_HIDDEN) == 0
        else { throw FileIssue("文件类型不受支持。") }
        return url
    }

    static func imageList(_ folder: String, root: URL) throws -> [String] {
        let path = folder.hasSuffix("/") ? String(folder.dropLast()) : folder
        let directory = path.isEmpty ? root : try url(path, under: root, directory: true)
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey, .isPackageKey]
        let items = try FileManager.default.contentsOfDirectory(
            at: directory, includingPropertiesForKeys: Array(keys),
            options: [.skipsHiddenFiles])
        var names = [String]()
        for item in items.prefix(3000) {
            guard let props = try? item.resourceValues(forKeys: keys), props.isSymbolicLink == false else {
                continue
            }
            if props.isDirectory == true && props.isPackage != true { names.append(item.lastPathComponent + "/") }
            if props.isRegularFile == true
                && ["png", "jpg", "jpeg", "gif", "heic", "webp", "avif"].contains(item.pathExtension.lowercased())
            {
                names.append(item.lastPathComponent)
            }
            if names.count >= 500 { break }
        }
        return names.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }

    // Save As may fail after copying one or more resources. Remove only
    // files we exclusively created, and leave any subsequent edits alone.
    struct Receipt {
        fileprivate var created: [(URL, stat)] = []

        func rollBack() {
            for (url, original) in created.reversed() {
                let fd = Darwin.open(
                    url.deletingLastPathComponent().assetPathForOpen,
                    O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC)
                guard fd >= 0 else { continue }
                defer { Darwin.close(fd) }
                var item = stat()
                let name = url.lastPathComponent
                guard fstatat(fd, name, &item, AT_SYMLINK_NOFOLLOW) == 0,
                    item.st_dev == original.st_dev, item.st_ino == original.st_ino,
                    item.st_size == original.st_size,
                    item.st_ctimespec.tv_sec == original.st_ctimespec.tv_sec,
                    item.st_ctimespec.tv_nsec == original.st_ctimespec.tv_nsec
                else { continue }
                unlinkat(fd, name, 0)
            }
        }
    }

    static func attachment(_ url: URL) throws -> Data {
        let fd = Darwin.open(url.assetPathForOpen, O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOFOLLOW_ANY)
        guard fd >= 0 else { throw FileIssue("无法打开「\(url.lastPathComponent)」。") }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
            info.st_size >= 0, info.st_size <= 128 * 1024 * 1024
        else {
            throw FileIssue("请选择 128 MiB 以内的普通文件。")
        }
        let data = try handle.read(upToCount: Int(info.st_size) + 1) ?? Data()
        guard data.count == info.st_size else { throw FileIssue("附件读取期间发生了变化，请重试。") }
        return data
    }

    // Use an exclusive descriptor for each destination component. Preserve a
    // matching existing file, but never overwrite unlike bytes or follow links.
    static func place(
        _ data: Data, at path: String, under root: URL,
        created: ((URL, stat) -> Void)? = nil
    ) throws -> Bool {
        guard safe(path) else { throw FileIssue("不支持的资源路径「\(path)」。") }
        let parts = path.components(separatedBy: "/")
        let flags = O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY
        var directory = Darwin.open(root.assetPathForOpen, flags)
        guard directory >= 0 else { throw FileIssue("无法写入文稿目录。") }
        defer { Darwin.close(directory) }
        for part in parts.dropLast() {
            guard mkdirat(directory, part, 0o755) == 0 || errno == EEXIST else {
                throw FileIssue("无法建立目录「\(part)」。")
            }
            let child = Darwin.openat(directory, part, flags)
            guard child >= 0 else { throw FileIssue("无法打开目录「\(part)」。") }
            Darwin.close(directory)
            directory = child
        }
        let name = parts.last!
        let fd = Darwin.openat(directory, name, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW_ANY, 0o644)
        if fd < 0 && errno == EEXIST {
            let other = Darwin.openat(directory, name, O_RDONLY | O_NONBLOCK | O_CLOEXEC | O_NOFOLLOW_ANY)
            if other >= 0 {
                let handle = FileHandle(fileDescriptor: other, closeOnDealloc: true)
                defer { try? handle.close() }
                var info = stat()
                if fstat(other, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_size == data.count,
                    (try handle.read(upToCount: data.count + 1) ?? Data()) == data
                {
                    return false
                }
            }
            throw FileIssue("「\(path)」已有不同内容。请选择空目录，或先将图表数据嵌入正文。")
        }
        guard fd >= 0 else { throw FileIssue("无法写入「\(path)」。") }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        do {
            try handle.write(contentsOf: data)
            var info = stat()
            guard fstat(fd, &info) == 0 else { throw CocoaError(.fileWriteUnknown) }
            try handle.close()
            created?(root.appendingPathComponent(path), info)
        } catch {
            try? handle.close()
            unlinkat(directory, name, 0)
            throw error
        }
        return true
    }

    @discardableResult
    func transfer(
        from folder: URL?, to destination: URL, snapshot: [String: Data],
        excluding document: URL? = nil, attachments: Bool = false
    ) throws -> Receipt {
        var failures = problems
        let dataPaths = Set(charts)
        let imagePaths = Set(images)
        let candidates = Set(charts + images + (attachments ? links : []))
        guard candidates.count <= 2048 else { throw FileIssue("引用文件太多，请拆分项目。") }
        // Report all missing references together. Validate source and name
        // conflicts before writing. Missing originals cannot be substituted
        // by unrelated same-name files in the new folder.
        for path in candidates.sorted() {
            guard Self.safe(path), let folder else {
                failures.append(path)
                continue
            }
            if let document,
                destination.appendingPathComponent(path).standardizedFileURL.path
                    .caseInsensitiveCompare(document.standardizedFileURL.path) == .orderedSame
            {
                failures.append(path + " 与目标文稿重名")
                continue
            }
            if dataPaths.contains(path), snapshot[path] != nil { continue }
            if (try? Self.url(path, under: folder)) == nil { failures.append(path) }
        }
        if !failures.isEmpty {
            throw FileIssue("有 \(failures.count) 项资源无法迁移，请检查\n" + failures.prefix(15).joined(separator: "\n"))
        }
        var receipt = Receipt()
        guard let folder else { return receipt }
        // Check existing targets before creating anything. place() still
        // verifies the destination atomically when a file appears later.
        func bytes(_ path: String) throws -> Data {
            if dataPaths.contains(path) {
                if let frozen = snapshot[path] { return frozen }
                return try LocalResources.chartBytes(folder, path: path)
            }
            if imagePaths.contains(path) { return try LocalResources.imageBytes(folder, path: path).data }
            return try Self.attachment(Self.url(path, under: folder))
        }
        var newFiles: [String] = []
        for path in candidates.sorted() {
            try Task.checkCancellation()
            let target = destination.appendingPathComponent(path)
            guard FileManager.default.fileExists(atPath: target.path) else {
                newFiles.append(path)
                continue
            }
            guard try Self.attachment(target) == bytes(path) else {
                throw FileIssue("「\(path)」已有不同内容。请选择空目录，或先将图表数据嵌入正文。")
            }
        }
        do {
            for path in newFiles {
                try Task.checkCancellation()
                _ = try Self.place(bytes(path), at: path, under: destination) {
                    receipt.created.append(($0, $1))
                }
            }
            return receipt
        } catch {
            receipt.rollBack()
            throw error
        }
    }

    func package(
        at destination: URL, markdown: Data, name: String, root: URL?, snapshot: [String: Data],
        attachments: Bool
    ) throws {
        let manager = FileManager.default
        guard !manager.fileExists(atPath: destination.path) else {
            throw FileIssue("目标已存在，请为项目选一个新名称。")
        }
        let stage = destination.deletingLastPathComponent().appendingPathComponent(".sunpig-" + UUID().uuidString)
        try manager.createDirectory(
            at: stage, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? manager.removeItem(at: stage) }
        let document = stage.appendingPathComponent(name)
        try transfer(from: root, to: stage, snapshot: snapshot, excluding: document, attachments: attachments)
        try markdown.write(to: document, options: .withoutOverwriting)
        try manager.moveItem(at: stage, to: destination)
    }
}
