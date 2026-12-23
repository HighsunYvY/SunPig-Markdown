import Darwin
import Foundation
import ImageIO
import UniformTypeIdentifiers
import WebKit

/// One handler per document. The WebKit page never receives a file URL.
@MainActor
final class LocalResources: NSObject, WKURLSchemeHandler {
    var documentFolder: URL?

    private struct Resource: Sendable {
        let data: Data
        let contentType: String
    }
    private var pending: [ObjectIdentifier: Task<Resource, Error>] = [:]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, task.request.httpMethod == "GET" else {
            task.didFailWithError(URLError(.unsupportedURL))
            return
        }
        let root = documentFolder
        let key = ObjectIdentifier(task)
        let loader = Task.detached(priority: .userInitiated) {
            try Self.read(url, documentFolder: root)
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
                let headers = [
                    "Content-Type": resource.contentType,
                    "Content-Length": String(resource.data.count),
                    "X-Content-Type-Options": "nosniff",
                    "Access-Control-Allow-Origin": "*",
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

    private nonisolated static func read(_ url: URL, documentFolder: URL?) throws -> Resource {
        try Task.checkCancellation()
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.user == nil, parts.password == nil, parts.port == nil,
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

        case ("sunpig-asset", "local"):
            guard let root = documentFolder, root.isFileURL,
                  ["png", "jpg", "jpeg", "gif", "webp", "heic", "avif"].contains(ext),
                  let expected = UTType(filenameExtension: ext), let mime = expected.preferredMIMEType else {
                throw URLError(.noPermissionsToReadFile)
            }
            let bytes = try readFile(root, path: path)
            try Task.checkCancellation()
            guard let image = CGImageSourceCreateWithData(bytes as CFData, nil),
                  CGImageSourceGetType(image) as String? == expected.identifier,
                  let props = CGImageSourceCopyPropertiesAtIndex(image, 0, nil) as? [CFString: Any],
                  let w = props[kCGImagePropertyPixelWidth] as? Int, w > 0,
                  let h = props[kCGImagePropertyPixelHeight] as? Int, h > 0,
                  w <= 48_000_000 / h else {
                throw URLError(.cannotDecodeContentData)
            }
            return Resource(data: bytes, contentType: mime)
        default:
            throw URLError(.unsupportedURL)
        }
    }

    private nonisolated static func readFile(_ folder: URL, path: String) throws -> Data {
        // Check and read the same descriptor. O_NOFOLLOW_ANY also rejects
        // symlinks in intermediate directories, including after a rename.
        let directory = Darwin.open(folder.path, O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard directory >= 0 else { throw URLError(.noPermissionsToReadFile) }
        defer { Darwin.close(directory) }

        let fd = Darwin.openat(directory, path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW_ANY | O_NONBLOCK)
        guard fd >= 0 else { throw URLError(.fileDoesNotExist) }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? handle.close() }
        var info = stat()
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
              info.st_size > 0, info.st_size <= 24 * 1024 * 1024 else {
            throw URLError(.cannotOpenFile)
        }
        let size = Int(info.st_size)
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
