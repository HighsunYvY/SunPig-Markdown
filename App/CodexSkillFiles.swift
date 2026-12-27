import Darwin
import Foundation

/// All paths below the home and bundle roots are fixed, single-component
/// names. Keep the parent open during changes and never traverse links.
final class SkillFolder {
    private let fd: Int32
    private static let flags = O_RDONLY | O_NONBLOCK | O_CLOEXEC | O_DIRECTORY | O_NOFOLLOW_ANY
    private static var failed: SkillIssue {
        SkillIssue("无法访问技能目录。请检查文件权限、符号链接和磁盘可用空间。")
    }

    private init(_ handle: Int32) throws {
        guard handle >= 0 else { throw Self.failed }
        fd = handle
    }

    convenience init(root: URL) throws {
        guard root.isFileURL else { throw Self.failed }
        try self.init(Darwin.open(root.path, Self.flags))
    }

    deinit { Darwin.close(fd) }

    func lock() throws {
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            throw SkillIssue("技能目录正忙，请稍后重新检查。")
        }
    }

    func contains(_ name: String) throws -> Bool {
        var info = stat()
        if fstatat(fd, name, &info, AT_SYMLINK_NOFOLLOW) == 0 { return true }
        if errno == ENOENT { return false }
        throw Self.failed
    }

    func child(_ name: String) throws -> SkillFolder? {
        let handle = openat(fd, name, Self.flags)
        if handle < 0 && errno == ENOENT { return nil }
        return try SkillFolder(handle)
    }

    func require(_ name: String) throws -> SkillFolder {
        guard let folder = try child(name) else { throw Self.failed }
        return folder
    }

    func create(_ name: String, exclusive: Bool = false) throws -> SkillFolder {
        guard mkdirat(fd, name, 0o700) == 0 || (!exclusive && errno == EEXIST) else { throw Self.failed }
        return try require(name)
    }

    func matches(_ other: SkillFolder?) throws -> Bool {
        guard let other else { return false }
        var a = stat(), b = stat()
        guard fstat(fd, &a) == 0, fstat(other.fd, &b) == 0 else { throw Self.failed }
        return a.st_dev == b.st_dev && a.st_ino == b.st_ino
    }

    /// Reject additions as well as missing files. Even hidden local notes
    /// belong to the user and must survive an update or removal.
    func checkNames(_ expected: Set<String>) throws {
        let copy = openat(fd, ".", Self.flags)
        guard copy >= 0 else { throw Self.failed }
        guard let stream = fdopendir(copy) else { Darwin.close(copy); throw Self.failed }
        defer { closedir(stream) }
        var remaining = expected
        while true {
            errno = 0
            guard let entry = readdir(stream) else {
                guard errno == 0, remaining.isEmpty else { throw Self.failed }
                return
            }
            let count = Int(entry.pointee.d_namlen)
            let name = withUnsafeBytes(of: &entry.pointee.d_name) { String(decoding: $0.prefix(count), as: UTF8.self) }
            if name == "." || name == ".." { continue }
            guard remaining.remove(name) != nil else { throw Self.failed }
        }
    }

    func read(_ name: String, limit: Int = 1_048_576) throws -> Data {
        let handle = openat(fd, name, O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOFOLLOW_ANY)
        guard handle >= 0 else { throw Self.failed }
        let file = FileHandle(fileDescriptor: handle, closeOnDealloc: true)
        defer { try? file.close() }
        var info = stat()
        guard fstat(handle, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_nlink == 1, info.st_size > 0, info.st_size <= limit,
              let data = try file.read(upToCount: Int(info.st_size) + 1), data.count == info.st_size
        else { throw Self.failed }
        return data
    }

    func write(_ name: String, _ data: Data) throws {
        let handle = openat(fd, name, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW_ANY, 0o600)
        guard handle >= 0 else { throw Self.failed }
        let file = FileHandle(fileDescriptor: handle, closeOnDealloc: true)
        try file.write(contentsOf: data)
        try file.close()
    }

    /// Swap two intact directories, or move into an unoccupied slot.
    /// A concurrently created directory is never silently replaced.
    func move(_ name: String, to other: SkillFolder, exchange: Bool = false) throws {
        let flag = exchange ? RENAME_SWAP : RENAME_EXCL
        guard renameatx_np(fd, name, other.fd, name, UInt32(flag)) == 0 else { throw Self.failed }
    }

    // Only called in the private staging directory. Never recurse over an
    // unexpected tree and never erase unrecognized files.
    func discard(_ name: String, directory: Bool = false) throws {
        if unlinkat(fd, name, directory ? AT_REMOVEDIR : 0) < 0 && errno != ENOENT { throw Self.failed }
    }
}
