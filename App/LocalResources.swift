import Darwin
import Foundation
import ImageIO
import UniformTypeIdentifiers
import WebKit

/// One handler per document. The WebKit page never receives a file URL.
@MainActor
final class LocalResources: NSObject, WKURLSchemeHandler {
    var documentFolder: URL? {
        didSet { if oldValue != documentFolder { resetData() } }
    }
    private(set) var snapshot = [String: Data]()
    private var frozenSize = 0
    private var revision = 0

    func resetData() {
        revision += 1
        snapshot.removeAll()
        frozenSize = 0
    }
    nonisolated static let maxImageBytes = 24 * 1024 * 1024
    private nonisolated static let maxChartBytes = 4 * 1024 * 1024
    private static let editorOrigin = "sunpig://app"
    static let editorURL = URL(string: editorOrigin + "/index.html")!
    private nonisolated static let imageExtensions = ["png", "jpg", "gif", "webp", "heic", "avif"]

    private enum ImageError: String, LocalizedError {
        case invalid = "图片已损坏或格式不受支持。"
        case size = "单张图片不能超过 24 MiB。"
        case pixels = "图片首帧不能超过 4800 万像素。"
        case conversion = "无法将 TIFF 图片转换为 PNG。"
        case directory = "无法打开文档旁的 images 文件夹，请检查路径和权限。"
        case read = "无法读取原图片，请检查图片路径和权限。"
        case conflict = "目标文件夹中存在同名图片，无法确认内容一致。"
        case write = "无法保存图片，请检查文件夹写入权限和磁盘空间。"

        var errorDescription: String? { rawValue }
    }

    private struct Resource: Sendable {
        let data: Data
        let contentType: String
    }
    private var pending: [ObjectIdentifier: Task<Resource, Error>] = [:]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, task.request.httpMethod == "GET",
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            task.didFailWithError(URLError(.unsupportedURL))
            return
        }
        let chartData = parts.scheme == "sunpig-asset" && parts.host == "data"
        if chartData {
            guard webView.url?.absoluteString == Self.editorURL.absoluteString,
                  task.request.value(forHTTPHeaderField: "Origin") == Self.editorOrigin else {
                task.didFailWithError(URLError(.noPermissionsToReadFile))
                return
            }
        }
        let root = documentFolder
        let generation = revision
        let relative = chartData ? String(parts.path.dropFirst()).precomposedStringWithCanonicalMapping : ""
        let key = ObjectIdentifier(task)
        let loader = Task.detached(priority: .userInitiated) {
            try Self.read(parts, documentFolder: root)
        }
        pending[key] = loader
        Task { @MainActor [weak self] in
            let result = await loader.result
            guard let self, pending[key] != nil, !loader.isCancelled else { return }
            defer { pending[key] = nil }
            do {
                let resource = try result.get()
                guard url.scheme != "sunpig-asset" || root == documentFolder else {
                    throw URLError(.cancelled)
                }
                if chartData {
                    guard generation == revision else { throw URLError(.cancelled) }
                    if snapshot[relative] == nil {
                        guard snapshot.count < 128, frozenSize+resource.data.count <= 64*1024*1024 else {
                            throw URLError(.dataLengthExceedsMaximum)
                        }
                        snapshot[relative] = resource.data
                        frozenSize += resource.data.count
                    }
                }
                let headers = [
                    "Content-Type": resource.contentType,
                    "Content-Length": String(resource.data.count),
                    "X-Content-Type-Options": "nosniff",
                    "Access-Control-Allow-Origin": chartData ? Self.editorOrigin : "*",
                    "Cache-Control": "no-store"
                ]
                guard let response = HTTPURLResponse(url: url, statusCode: 200,
                                                      httpVersion: "HTTP/1.1", headerFields: headers)
                else { throw URLError(.badServerResponse) }
                // WebKit may synchronously stop the task during a callback.
                task.didReceive(response)
                if !loader.isCancelled { task.didReceive(resource.data) }
                if !loader.isCancelled { task.didFinish() }
            } catch {
                if !loader.isCancelled { task.didFailWithError(error) }
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        pending.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }

    private nonisolated static func read(_ parts: URLComponents, documentFolder: URL?) throws -> Resource {
        try Task.checkCancellation()
        guard parts.user == nil, parts.password == nil, parts.port == nil,
              parts.percentEncodedPath.hasPrefix("/"),
              let path = String(parts.percentEncodedPath.dropFirst()).removingPercentEncoding,
              !path.isEmpty, path.utf8.first != 0x2F, !path.contains("\\"),
              !path.contains(":"), !path.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              !path.utf8.split(separator: 0x2F).contains(where: { $0.elementsEqual("..".utf8) }) else {
            throw URLError(.badURL)
        }

        let ext = (path as NSString).pathExtension.lowercased()
        switch (parts.scheme, parts.host) {
        case ("sunpig", "app"):
            let types = [
                "html": "text/html; charset=utf-8", "css": "text/css; charset=utf-8",
                "js": "text/javascript; charset=utf-8", "mjs": "text/javascript; charset=utf-8",
                "woff2": "font/woff2", "woff": "font/woff", "ttf": "font/ttf"
            ]
            guard path == "index.html" || path.hasPrefix("_astro/"),
                  let type = types[ext], let root = Bundle.main.resourceURL else {
                throw URLError(.fileDoesNotExist)
            }
            let bytes = try readFile(root.appendingPathComponent("Web", isDirectory: true), path: path)
            return Resource(data: bytes, contentType: type)

        case ("sunpig-asset", "data"):
            guard let root = documentFolder, root.isFileURL, (root.host ?? "").isEmpty,
                  parts.query == nil, parts.fragment == nil, path.utf8.count < Int(MAXPATHLEN),
                  ["csv", "tsv", "json", "jsonl"].contains(ext) else {
                throw URLError(.noPermissionsToReadFile)
            }
            let bytes = try readChartData(root, path: path)
            guard !bytes.contains(0), String(data: bytes, encoding: .utf8) != nil else {
                throw URLError(.cannotDecodeContentData)
            }
            return Resource(data: bytes, contentType: "text/plain; charset=utf-8")

        case ("sunpig-asset", "local"):
            guard let root = documentFolder, root.isFileURL, ext == "jpeg" || imageExtensions.contains(ext),
                  let expected = UTType(filenameExtension: ext), let mime = expected.preferredMIMEType else {
                throw URLError(.noPermissionsToReadFile)
            }
            var width: Int?
            if let query = parts.queryItems {
                guard query.count == 1, query.first?.name == "printWidth",
                      let value = Int(query.first?.value ?? ""), (1...16384).contains(value) else {
                    throw URLError(.badURL)
                }
                width = value
            }
            return try image(root, path: path, type: expected, mime: mime, width: width)
        default:
            throw URLError(.unsupportedURL)
        }
    }

    // Cache only validated metadata for large bitmaps. ImageIO thumbnails are
    // generated off the main actor, with strict per-entry and total byte caps.
    // Device, inode and both timestamps identify an exact open file version.
    private final class CachedImage: NSObject {
        let dimensions: CGSize
        let bytes: Data?
        let type: String
        init(_ dimensions: CGSize, _ resource: Resource) {
            self.dimensions = dimensions
            bytes = resource.data.count <= 2*1024*1024 ? resource.data : nil
            type = resource.contentType
        }
    }
    private nonisolated(unsafe) static let images: NSCache<NSString, CachedImage> = {
        let cache = NSCache<NSString, CachedImage>()
        cache.countLimit = 160
        cache.totalCostLimit = 18*1024*1024
        return cache
    }()

    private nonisolated static func image(_ root: URL, path: String, type: UTType, mime: String, width: Int?) throws -> Resource {
        let dir = Darwin.open(root.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard dir >= 0 else { throw ImageError.directory }
        defer { Darwin.close(dir) }
        let file = Darwin.openat(dir, path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW_ANY | O_NONBLOCK)
        guard file >= 0 else { throw ImageError.read }
        let handle = FileHandle(fileDescriptor: file, closeOnDealloc: true)
        defer { try? handle.close() }
        var info = stat()
        guard fstat(file,&info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_size > 0,
              info.st_size <= maxImageBytes else { throw ImageError.size }
        let key = "\(info.st_dev):\(info.st_ino):\(info.st_size):\(info.st_mtimespec.tv_sec):\(info.st_mtimespec.tv_nsec):\(info.st_ctimespec.tv_sec):\(info.st_ctimespec.tv_nsec):\(type.identifier):\(width ?? 0)" as NSString
        let cached = images.object(forKey: key)
        if let cached, let bytes = cached.bytes { return Resource(data: bytes, contentType: cached.type) }
        let bytes = try readBytes(handle, count: Int(info.st_size))
        try Task.checkCancellation()
        let original = Resource(data: bytes, contentType: mime)
        if let cached, width == nil, cached.dimensions.width > 0 { return original }
        let (source, _) = try checkedImage(bytes, expected: type)
        let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        let w = props?[kCGImagePropertyPixelWidth] as? Int ?? 1
        let h = props?[kCGImagePropertyPixelHeight] as? Int ?? 1
        let orientation = props?[kCGImagePropertyOrientation] as? Int ?? 1
        let size = orientation >= 5 ? CGSize(width: h, height: w) : CGSize(width: w, height: h)
        var result = original
        if let width, size.width > CGFloat(width) * 1.25 {
            let maxSide = Int(ceil(max(size.width,size.height)*CGFloat(width)/size.width))
            let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: maxSide,
                kCGImageSourceShouldCacheImmediately: true]
            if let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) {
                let alpha = thumbnail.alphaInfo
                let opaque = alpha == .none || alpha == .noneSkipFirst || alpha == .noneSkipLast
                // Keep screenshot text and flat fills lossless on both platforms.
                let output: UTType = opaque && type != .png ? .jpeg : .png
                let encoded = NSMutableData()
                if let destination = CGImageDestinationCreateWithData(encoded, output.identifier as CFString, 1, nil) {
                    CGImageDestinationAddImage(destination, thumbnail,
                                              [kCGImageDestinationLossyCompressionQuality: 0.88] as CFDictionary)
                    if CGImageDestinationFinalize(destination), encoded.length < bytes.count {
                        result = Resource(data: encoded as Data, contentType: output.preferredMIMEType!)
                    }
                }
            }
        }
        let entry = CachedImage(size, result)
        images.setObject(entry, forKey: key, cost: entry.bytes?.count ?? 128)
        return result
    }

    nonisolated static func imageBytes(_ root: URL, path: String) throws -> (data: Data, mime: String) {
        let ext = (path as NSString).pathExtension.lowercased()
        guard ProjectAssets.safe(path), ext == "jpeg" || imageExtensions.contains(ext),
              let type = UTType(filenameExtension: ext), let mime = type.preferredMIMEType else { throw ImageError.invalid }
        let resource = try image(root, path: path, type: type, mime: mime, width: nil)
        return (resource.data, resource.contentType)
    }

    nonisolated static func chartBytes(_ root: URL, path: String) throws -> Data {
        guard ProjectAssets.safe(path), ["csv","tsv","json","jsonl"].contains((path as NSString).pathExtension.lowercased()) else {
            throw URLError(.badURL)
        }
        let bytes = try readChartData(root, path: path)
        guard !bytes.contains(0), String(data: bytes, encoding: .utf8) != nil else { throw URLError(.badURL) }
        return bytes
    }

    private nonisolated static func checkedImage(_ data: Data, expected: UTType? = nil) throws
        -> (source: CGImageSource, ext: String) {
        guard data.count <= maxImageBytes else { throw ImageError.size }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let id = CGImageSourceGetType(source) as String?,
              expected == nil || expected?.identifier == id,
              let ext = (imageExtensions + ["tiff"]).first(where: { UTType(filenameExtension: $0)?.identifier == id }),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = props[kCGImagePropertyPixelWidth] as? Int, w > 0,
              let h = props[kCGImagePropertyPixelHeight] as? Int, h > 0 else { throw ImageError.invalid }
        guard w <= 48_000_000 / h else { throw ImageError.pixels }
        return (source, ext)
    }

    nonisolated static func storeImage(_ data: Data, in folder: URL) throws -> String {
        try Task.checkCancellation()
        let (source, ext) = try checkedImage(data)
        // Decode once on import. Previews and later copies only inspect metadata.
        let options = [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
        guard CGImageSourceCreateImageAtIndex(source, 0, options) != nil,
              CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else { throw ImageError.invalid }
        var bytes = data
        if ext == "tiff" {
            let png = NSMutableData()
            guard let output = CGImageDestinationCreateWithData(png as CFMutableData, UTType.png.identifier as CFString, 1, nil)
            else { throw ImageError.conversion }
            CGImageDestinationAddImageFromSource(output, source, 0, nil)
            guard CGImageDestinationFinalize(output) else { throw ImageError.conversion }
            guard png.length <= maxImageBytes else { throw ImageError.size }
            bytes = png as Data
        }

        let name = UUID().uuidString.lowercased() + "." + (ext == "tiff" ? "png" : ext)
        try writeImage(bytes, named: name, in: folder)
        return "images/" + name
    }

    nonisolated static func copyImage(_ relativePath: String, from folder: URL, to destination: URL) throws {
        let ext = (relativePath as NSString).pathExtension
        let name = String(relativePath.dropFirst("images/".count))
        guard folder.isFileURL, relativePath == "images/" + name,
              let id = UUID(uuidString: String(name.prefix(36))),
              name == id.uuidString.lowercased() + "." + ext,
              imageExtensions.contains(ext), let type = UTType(filenameExtension: ext) else { throw ImageError.read }
        let bytes: Data
        do { bytes = try readFile(folder, path: relativePath) }
        catch { throw ImageError.read }
        _ = try checkedImage(bytes, expected: type)
        try writeImage(bytes, named: name, in: destination, allowIdentical: true)
    }

    private nonisolated static func writeImage(_ bytes: Data, named name: String, in folder: URL,
                                                allowIdentical: Bool = false) throws {
        try Task.checkCancellation()
        guard folder.isFileURL else { throw ImageError.directory }
        let flags = O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY
        let root = Darwin.open(folder.assetPathForOpen, flags)
        guard root >= 0 else { throw ImageError.directory }
        defer { Darwin.close(root) }
        let created = mkdirat(root, "images", 0o755) == 0
        guard created || errno == EEXIST else { throw ImageError.directory }
        var saved = false
        defer { if created && !saved { unlinkat(root, "images", AT_REMOVEDIR) } }
        let directory = Darwin.openat(root, "images", flags)
        guard directory >= 0 else { throw ImageError.directory }
        defer { Darwin.close(directory) }

        let fd = Darwin.openat(directory, name, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW_ANY, 0o644)
        if fd < 0 && errno == EEXIST && allowIdentical {
            guard (try? readFile(in: directory, path: name)) == bytes else { throw ImageError.conflict }
            return
        }
        guard fd >= 0 else { throw ImageError.write }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { if !saved { unlinkat(directory, name, 0) } }
        do {
            try file.write(contentsOf: bytes)
            try file.close()
        } catch {
            try? file.close()
            throw ImageError.write
        }
        try Task.checkCancellation()
        saved = true
    }

    private nonisolated static func readFile(_ folder: URL, path: String) throws -> Data {
        // Check and read the same descriptor. O_NOFOLLOW_ANY also rejects
        // symlinks in intermediate directories, including after a rename.
        let directory = Darwin.open(folder.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard directory >= 0 else { throw URLError(.noPermissionsToReadFile) }
        defer { Darwin.close(directory) }
        return try readFile(in: directory, path: path)
    }

    // Inspect directory descriptors as well as the file. A relative path can
    // otherwise enter a hidden directory or cross a network mount.
    private nonisolated static func checkChartEntry(_ fd: Int32) throws {
        var info = stat()
        var volume = statfs()
        guard fstat(fd, &info) == 0, info.st_flags & UInt32(UF_HIDDEN) == 0,
              fstatfs(fd, &volume) == 0, volume.f_flags & UInt32(MNT_LOCAL) != 0 else {
            throw URLError(.noPermissionsToReadFile)
        }
    }

    private nonisolated static func readChartData(_ folder: URL, path: String) throws -> Data {
        let parts = path.utf8.split(separator: 0x2F, omittingEmptySubsequences: false)
        guard let name = parts.last, parts.allSatisfy({ !$0.isEmpty && ($0.first != 0x2E || $0.count == 1) }) else {
            throw URLError(.badURL)
        }
        let flags = O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW_ANY
        var directory = Darwin.open(folder.assetPathForOpen, flags)
        guard directory >= 0 else { throw URLError(.noPermissionsToReadFile) }
        defer { Darwin.close(directory) }
        try checkChartEntry(directory)
        for part in parts.dropLast() where !part.elementsEqual(".".utf8) {
            try Task.checkCancellation()
            let child = Darwin.openat(directory, String(decoding: part, as: UTF8.self), flags)
            guard child >= 0 else { throw URLError(.noPermissionsToReadFile) }
            Darwin.close(directory)
            directory = child
            try checkChartEntry(directory)
        }
        return try readFile(in: directory, path: String(decoding: name, as: UTF8.self), chartData: true)
    }

    private nonisolated static func readFile(in directory: Int32, path: String, chartData: Bool = false) throws -> Data {
        let fd = Darwin.openat(directory, path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW_ANY | O_NONBLOCK)
        guard fd >= 0 else { throw URLError(.fileDoesNotExist) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
              info.st_size > 0, info.st_size <= (chartData ? maxChartBytes : maxImageBytes) else {
            throw URLError(.cannotOpenFile)
        }
        if chartData { try checkChartEntry(fd) }
        return try readBytes(handle, count: Int(info.st_size))
    }

    private nonisolated static func readBytes(_ handle: FileHandle, count size: Int) throws -> Data {
        var data = Data(capacity: size)
        while data.count < size {
            try Task.checkCancellation()
            guard let chunk = try handle.read(upToCount: min(256 * 1024, size - data.count)),
                  !chunk.isEmpty else { throw URLError(.cannotOpenFile) }
            data.append(chunk)
        }
        return data
    }
}
