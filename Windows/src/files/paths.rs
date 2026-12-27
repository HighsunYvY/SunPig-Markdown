use super::{Path, PathBuf, Result};
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{Read, Write};
use tempfile::NamedTempFile;

pub(super) fn name(path: &Path) -> String {
    path.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

pub(super) fn ext(path: &Path) -> String {
    path.extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase()
}

pub(super) fn same(a: &Path, b: &Path) -> bool {
    a == b || a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
}

pub(super) fn component(part: &str) -> bool {
    if part.is_empty() || part.starts_with('.') || part.ends_with(['.', ' '])
        || part.contains(['/', '\\', ':', '?', '*', '"', '<', '>', '|'])
        || part.chars().any(char::is_control)
    {
        return false;
    }
    let device = part.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
    let port = device.strip_prefix("COM").or_else(|| device.strip_prefix("LPT"));
    !matches!(device.as_str(), "CON" | "PRN" | "NUL" | "AUX" | "CONIN$" | "CONOUT$")
        && !port.is_some_and(|s| s.chars().count() == 1 && "0123456789¹²³".contains(s))
}

pub(super) fn relative(raw: &str) -> Result<String> {
    let parts: Vec<_> = raw.split('/').filter(|p| *p != ".").collect();
    if raw.len() > 4096 || parts.is_empty() || parts.len() > 64
        || !parts.iter().all(|p| component(p))
    {
        return Err("请使用文稿目录内的相对路径。".into());
    }
    Ok(parts.join("/"))
}

pub(super) fn decode(raw: &str) -> Result<String> {
    let value = percent_encoding::percent_decode_str(raw).decode_utf8()
        .map_err(|_| "文件路径编码无效。")?;
    relative(&value)
}

#[cfg(windows)]
pub(crate) fn local(path: &Path) -> Result<()> {
    use std::path::{Component, Prefix};
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    if let Some(Component::Prefix(prefix)) = path.components().next() {
        if let Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) = prefix.kind() {
            let drive = [letter as u16, b':' as u16, b'\\' as u16, 0];
            // Accept only removable, fixed or RAM drives. Reject mapped network drives too.
            if path.is_absolute() && matches!(unsafe { GetDriveTypeW(drive.as_ptr()) }, 2 | 3 | 6) {
                return Ok(());
            }
        }
    }
    Err("请选择本机磁盘上的文件。".into())
}

#[cfg(not(windows))]
pub(crate) fn local(path: &Path) -> Result<()> {
    if path.is_absolute() { Ok(()) } else { Err("文件路径无效。".into()) }
}

pub(super) fn visible(info: &Metadata) -> bool {
    allowed(info, false)
}

fn allowed(info: &Metadata, allow_hidden: bool) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SYSTEM,
        };
        let hidden = if allow_hidden { 0 } else { FILE_ATTRIBUTE_HIDDEN };
        info.file_attributes() & (hidden | FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_SYSTEM) == 0
    }
    #[cfg(not(windows))]
    { let _ = allow_hidden; !info.is_symlink() }
}

pub(super) fn checked(path: &Path, directory: bool) -> Result<File> {
    inspect(path, directory, false)
}

// The skill installer owns fixed, sometimes hidden .agents and .codex paths.
// Document and resource access continues to require visible files.
pub(crate) fn checked_skill(path: &Path, directory: bool) -> Result<File> {
    inspect(path, directory, true)
}

// Open the entry itself, then inspect its handle. Denying delete sharing on
// directories keeps a junction swap from redirecting a subsequent child open.
fn inspect(path: &Path, directory: bool, allow_hidden: bool) -> Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        };
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
        if directory {
            options.access_mode(FILE_READ_ATTRIBUTES).share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
        } else {
            options.share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE);
        }
    }
    #[cfg(not(windows))]
    if fs::symlink_metadata(path).is_ok_and(|m| m.is_symlink()) {
        return Err("不支持符号链接。".into());
    }
    let file = options.open(path).map_err(|err| format!("无法打开「{}」\n{err}", name(path)))?;
    let info = file.metadata().map_err(|e| e.to_string())?;
    if !allowed(&info, allow_hidden) || !(if directory { info.is_dir() } else { info.is_file() }) {
        return Err("请使用可见的普通文件或文件夹，避开符号链接和重解析点。".into());
    }
    Ok(file)
}

// The root comes from a native picker, a launch argument or private draft
// storage. Every component supplied by a document is checked separately.
pub(super) struct Directory {
    pub path: PathBuf,
    _handles: Vec<File>,
}

impl Directory {
    pub fn open(root: &Path, folder: &str, create: bool) -> Result<Self> {
        local(root)?;
        let mut path = root.to_owned();
        let mut handles = vec![checked(root, true)?];
        let folder = folder.strip_suffix('/').unwrap_or(folder);
        if !folder.is_empty() && folder != "." {
            for part in relative(folder)?.split('/') {
                path.push(part);
                if create {
                    if let Err(error) = fs::create_dir(&path) {
                        if error.kind() != std::io::ErrorKind::AlreadyExists {
                            return Err(format!("无法建立目录「{part}」\n{error}"));
                        }
                    }
                }
                handles.push(checked(&path, true)?);
            }
        }
        Ok(Self { path, _handles: handles })
    }

    pub fn target(root: &Path, path: &str, create: bool) -> Result<(Self, PathBuf)> {
        let path = relative(path)?;
        let (folder, file) = path.rsplit_once('/').unwrap_or(("", &path));
        let dir = Self::open(root, folder, create)?;
        let target = dir.path.join(file);
        Ok((dir, target))
    }
}

pub(super) fn read(path: &Path, limit: usize) -> Result<Vec<u8>> {
    local(path)?;
    if !component(&name(path)) {
        return Err("文件名无效。".into());
    }
    let file = checked(path, false)?;
    let size = file.metadata().map_err(|err| err.to_string())?.len();
    if size > limit as u64 {
        return Err(format!("「{}」超过 {} MiB。", name(path), limit / 1024 / 1024));
    }
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(size + 1).read_to_end(&mut bytes).map_err(|err| err.to_string())?;
    if bytes.len() as u64 != size {
        return Err("文件在读取期间发生变化，请重试。".into());
    }
    Ok(bytes)
}

// Check bytes immediately before replacing the file, then release the read
// handle so a Windows rename can replace the existing directory entry.
pub(super) fn unchanged(path: &Path, expected: &[u8]) -> Result<()> {
    let conflict = "原文件已被其他程序修改或移走。请另存到新文件，或重新打开原文件。";
    let mut file = checked(path, false)?;
    if file.metadata().map_err(|_| conflict)?.len() != expected.len() as u64 {
        return Err(conflict.into());
    }
    let mut buffer = [0; 64 * 1024];
    for block in expected.chunks(buffer.len()) {
        let bytes = &mut buffer[..block.len()];
        if file.read_exact(bytes).is_err() || bytes != block {
            return Err(conflict.into());
        }
    }
    Ok(())
}

pub(super) fn read_relative(root: &Path, path: &str, limit: usize) -> Result<Vec<u8>> {
    let (_dir, target) = Directory::target(root, path, false)?;
    read(&target, limit)
}

pub(super) fn stage(path: &Path, bytes: &[u8]) -> Result<NamedTempFile> {
    let mut tmp = NamedTempFile::new_in(path.parent().ok_or("目标目录无效。")?)
        .map_err(|err| format!("无法创建临时文件。\n{err}"))?;
    tmp.write_all(bytes).and_then(|()| tmp.as_file().sync_all())
        .map_err(|err| format!("无法写入文件。\n{err}"))?;
    Ok(tmp)
}

pub(super) fn publish(tmp: NamedTempFile, path: &Path, overwrite: bool) -> Result<()> {
    let written = if overwrite { tmp.persist(path) } else { tmp.persist_noclobber(path) };
    written.map(|_| ()).map_err(|err| format!("无法保存「{}」\n{}", name(path), err.error))
}

// A document package must never replace a pre-existing directory, including
// one created by a different process while resources were being copied.
pub(super) fn publish_folder(tmp: tempfile::TempDir, path: &Path) -> Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::MoveFileW;
        let from: Vec<u16> = tmp.path().as_os_str().encode_wide().chain([0]).collect();
        let to: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } == 0 {
            return Err(format!("无法生成文稿包。请使用新的文件夹名称。\n{}", std::io::Error::last_os_error()));
        }
    }
    #[cfg(not(windows))]
    {
        if path.try_exists().map_err(|e| e.to_string())? {
            return Err("目标已存在，请为文稿包选择一个新名称。".into());
        }
        fs::rename(tmp.path(), path).map_err(|e| e.to_string())?;
    }
    let _ = tmp.keep();
    Ok(())
}

pub(super) fn exists(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(info) if visible(&info) && info.is_file() => Ok(true),
        Ok(_) => Err(format!("请将「{}」保存为普通文件。", name(path))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}
