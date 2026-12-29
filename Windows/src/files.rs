mod assets;
mod history;
mod paths;
mod presets;
mod recovery;

pub use assets::*;
pub use history::*;
pub(crate) use paths::{checked_skill, local};
pub use presets::*;
pub use recovery::*;

use paths::{component, decode, exists, ext, name, publish, read, relative, stage, Directory};
use rfd::FileDialog;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{AppHandle, State};

type Result<T> = std::result::Result<T, String>;
const MARKDOWN: &[&str] = &["md", "markdown", "mdown"];
const MAX_DOCUMENT: usize = 64 * 1024 * 1024;
const BOM: &[u8] = b"\xef\xbb\xbf";

#[derive(Default, Clone)]
pub struct Files(Arc<Mutex<Session>>);

#[derive(Default)]
struct Session {
    revision: u64,
    project: Option<PathBuf>,
    path: Option<PathBuf>,
    recovered_from: Option<PathBuf>,
    disk: Vec<u8>,
    format: Format,
    draft: Option<recovery::Draft>,
    resources: u64,
    charts: BTreeMap<String, Vec<u8>>,
    imported: BTreeMap<String, PathBuf>,
}

#[derive(Serialize)]
pub struct Document {
    text: String,
    path: Option<PathBuf>,
    #[serde(rename = "projectRoot", skip_serializing_if = "Option::is_none")]
    project_root: Option<PathBuf>,
    name: String,
    recovered: bool,
    #[serde(rename = "privateDraft")]
    private_draft: bool,
    #[serde(rename = "pendingImages")]
    pending_images: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    settings: Option<serde_json::Value>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct Format {
    bom: bool,
    #[serde(default)]
    separator: String,
}

impl Format {
    fn from_disk(bytes: &[u8]) -> Result<(Self, String)> {
        let source = std::str::from_utf8(bytes.strip_prefix(BOM).unwrap_or(bytes))
            .map_err(|_| "请选择 UTF-8 编码的 Markdown 文件。")?;
        if source.contains('\0') {
            return Err("文件含有二进制数据，请检查编码。".into());
        }
        let separator = if source.contains("\r\n") { "\r\n" }
            else if source.contains('\r') { "\r" } else { "\n" };
        Ok((Self { bom: bytes.starts_with(BOM), separator: separator.to_owned() },
            source.replace("\r\n", "\n").replace('\r', "\n")))
    }

    fn encode(&self, text: &str, disk: &[u8]) -> Result<Vec<u8>> {
        if text.len() > MAX_DOCUMENT || text.contains('\0') {
            return Err("请选择 64 MiB 以内的 UTF-8 纯文本文稿。".into());
        }
        // A Save As of untouched mixed line endings must preserve every byte.
        if !disk.is_empty() && Self::from_disk(disk)?.1 == text {
            return Ok(disk.to_vec());
        }
        let mut bytes = if self.bom { BOM.to_vec() } else { vec![] };
        match self.separator.as_str() {
            "\r\n" | "\r" => bytes.extend(text.replace('\n', &self.separator).as_bytes()),
            _ => bytes.extend_from_slice(text.as_bytes()),
        }
        if bytes.len() > MAX_DOCUMENT {
            return Err("编码后的文稿超过 64 MiB。".into());
        }
        Ok(bytes)
    }
}

fn document_name(path: Option<&Path>) -> String {
    path.map(name).unwrap_or_else(|| "未命名.md".into())
}

impl Session {
    // A recovery copy keeps the original name and resource location, but
    // only self.path can be reused as the destination of a normal Save.
    fn source_path(&self) -> Option<&Path> {
        self.path.as_deref().or(self.recovered_from.as_deref())
    }

    fn root(&self) -> Option<&Path> {
        self.source_path().and_then(Path::parent)
            .or_else(|| self.draft.as_ref().map(|lease| lease.assets.as_path()))
    }

    fn project_root(&self) -> Option<&Path> {
        self.project.as_deref().or_else(|| self.path.as_ref()?.parent())
    }

    fn check_location(&self, path: &Path) -> Result<()> {
        if self.draft.as_ref().is_some_and(|draft| draft.contains(path)) {
            return Err("这是临时草稿目录。请先将文稿保存到其他目录。".into());
        }
        Ok(())
    }

    fn document(&self, text: String, recovered: bool) -> Document {
        let name = document_name(self.source_path());
        let pending_images = self.root().is_some_and(|root|
            self.imported.values().any(|origin| !paths::same(origin, root)));
        Document {
            text, path: self.path.clone(), name, recovered, private_draft: self.source_path().is_none(),
            pending_images, settings: None, project_root: None,
        }
    }

    fn replace(&mut self, next: Session) {
        if let Some(draft) = self.draft.take() {
            draft.discard();
        }
        *self = Session {
            revision: self.revision + 1, resources: self.resources + 1,
            project: self.project.take(), ..next
        };
    }
}

impl Files {
    pub(crate) fn check_reopen(&self, path: Option<&Path>) -> Result<()> {
        if let Some(path) = path {
            if self.session()?.path.as_deref() != Some(path) || !path.is_absolute() || !path.is_file() {
                return Err("当前文稿路径已更改，请重新保存后更新。".into());
            }
        }
        Ok(())
    }

    fn session(&self) -> Result<MutexGuard<'_, Session>> {
        self.0.lock().map_err(|_| "文稿状态不可用。".into())
    }

    fn check(&self, revision: u64) -> Result<MutexGuard<'_, Session>> {
        let session = self.session()?;
        if session.revision != revision {
            return Err("文稿已经切换，请在当前文稿中重试。".into());
        }
        Ok(session)
    }
}

// Native dialogs and disk operations run off the event loop. No state lock is
// held while the user is interacting with a picker.
async fn work<T: Send + 'static>(
    files: State<'_, Files>, job: impl FnOnce(&Files) -> Result<T> + Send + 'static,
) -> Result<T> {
    let handle = files.inner().clone();
    tauri::async_runtime::spawn_blocking(move || job(&handle))
        .await.map_err(|err| err.to_string())?
}

fn markdown_dialog() -> FileDialog {
    FileDialog::new().add_filter("Markdown", MARKDOWN)
}

fn linked_path(href: &str) -> Result<String> {
    decode(href.split(['?', '#']).next().unwrap_or_default())
}

#[tauri::command]
pub async fn new_document(files: State<'_, Files>) -> Result<Document> {
    work(files, |files| {
        let mut session = files.session()?;
        session.replace(Session::default());
        Ok(session.document(String::new(), false))
    }).await
}

const PROJECT_WINDOW: &str = "--sunpig-project";

#[tauri::command]
pub async fn open_project_window(files: State<'_, Files>, path: String) -> Result<()> {
    work(files, move |files| {
        let session = files.session()?;
        let root = session.project_root().ok_or("请先打开文件夹。")?;
        let relative = relative(&path)?;
        let (_dir, target) = Directory::target(root, &relative, false)?;
        if !MARKDOWN.contains(&ext(&target).as_str()) {
            return Err("请选择 Markdown 文稿。".into());
        }
        session.check_location(&target)?;
        let _file = paths::checked(&target, false)?;
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        std::process::Command::new(exe)
            .arg(PROJECT_WINDOW).arg(root).arg(relative)
            .spawn().map(|_| ()).map_err(|e| format!("无法在新窗口打开文稿。{e}"))
    }).await
}

#[tauri::command]
pub async fn open_document(
    app: AppHandle, files: State<'_, Files>, path: Option<String>, source: Option<String>,
) -> Result<Option<Document>> {
    work(files, move |files| {
        let revision = files.session()?.revision;
        let mut _dir = None;
        let mut startup_project = None;
        let selected = match source.as_deref() {
            Some("startup") => {
                let mut args = std::env::args_os().skip(1);
                let first = args.next();
                if first.as_deref() == Some(std::ffi::OsStr::new(PROJECT_WINDOW)) {
                    // Recheck both paths in the child before exposing the project.
                    let root = PathBuf::from(args.next().ok_or("项目目录缺失。")?);
                    let path = args.next().ok_or("文稿路径缺失。")?;
                    let (dir, target) = Directory::target(&root, path.to_str().ok_or("文稿路径无效。")?, false)?;
                    _dir = Some(dir);
                    startup_project = Some(root);
                    Some(target)
                } else {
                    first.and_then(crate::updates::startup_path)
                        .filter(|p| p.is_absolute() && MARKDOWN.contains(&ext(p).as_str()))
                }
            }
            Some("recent") => {
                let target = history::resolve(&app, path.as_deref().ok_or("请选择最近文稿。")?)?;
                _dir = Some(Directory::open(target.parent().ok_or("文稿目录无效。")?, "", false)?);
                Some(target)
            }
            Some(kind @ ("link" | "project")) => {
                let session = files.check(revision)?;
                let path = path.as_deref().ok_or("请选择文稿。")?;
                let (root, path) = if kind == "link" {
                    (session.root(), linked_path(path)?)
                } else {
                    (session.project_root(), path.to_owned())
                };
                let (dir, target) = Directory::target(root.ok_or("请先打开文件夹。")?, &path, false)?;
                _dir = Some(dir);
                Some(target)
            }
            None if path.is_none() => markdown_dialog().set_title("打开 Markdown 文稿").pick_file(),
            _ => return Err("请选择要打开的文稿。".into()),
        };
        let Some(selected) = selected else { return Ok(None) };
        if !MARKDOWN.contains(&ext(&selected).as_str()) {
            return Err("请选择 .md、.markdown 或 .mdown 文件。".into());
        }
        let disk = read(&selected, MAX_DOCUMENT)?;
        let (format, text) = Format::from_disk(&disk)?;
        let mut session = files.check(revision)?;
        session.check_location(&selected)?;
        session.replace(Session { path: Some(selected.clone()), disk, format, ..Session::default() });
        let mut doc = session.document(text, false);
        if let Some(root) = startup_project {
            session.project = Some(root.clone());
            doc.project_root = Some(root);
        }
        drop(session);
        history::record(&app, &selected);
        Ok(Some(doc))
    }).await
}

pub(crate) fn destination(mut path: PathBuf, allowed: &[&str]) -> Result<PathBuf> {
    paths::local(&path)?;
    if !component(&name(&path)) {
        return Err("请使用有效的文件名。".into());
    }
    if path.extension().is_none() {
        path.set_extension(allowed[0]);
        if exists(&path)? {
            return Err(format!("「{}」已存在，请在保存窗口中选择完整文件名。", name(&path)));
        }
    } else if !allowed.contains(&ext(&path).as_str()) {
        return Err(format!("请选择 .{} 文件。", allowed.join("、.")));
    }
    Ok(path)
}

#[tauri::command]
pub async fn save_document(
    app: AppHandle, files: State<'_, Files>, text: String, save_as: bool,
    manifest: Option<Manifest>, attachments: Option<bool>,
) -> Result<Option<Document>> {
    work(files, move |files| {
        let (revision, previous, suggested) = {
            let session = files.session()?;
            (session.revision, session.path.clone(), document_name(session.source_path()))
        };
        let target = match &previous {
            Some(previous) if !save_as => previous.clone(),
            _ => {
                let mut dialog = markdown_dialog().set_title("保存 Markdown 文稿").set_file_name(&suggested);
                if let Some(dir) = previous.as_ref().and_then(|path| path.parent()) {
                    dialog = dialog.set_directory(dir);
                }
                let Some(path) = dialog.save_file() else { return Ok(None) };
                destination(path, MARKDOWN)?
            }
        };
        let mut session = files.check(revision)?;
        session.check_location(&target)?;
        let directory = target.parent().ok_or("目标目录无效。")?;
        let _dir = Directory::open(directory, "", false)?;
        let same = previous.as_ref().is_some_and(|p| paths::same(p, &target));
        let overwrite = exists(&target)?;
        let bytes = session.format.encode(&text, &session.disk)?;
        let tmp = stage(&target, &bytes)?;
        let mut copies = assets::Copies::default();
        if session.root().is_some_and(|root| !paths::same(root, directory)) {
            let refs = manifest.as_ref().ok_or("保存前请先检查文稿引用的文件。")?;
            copies.transfer(refs, &session, &target, assets::Transfer::Save(attachments))?;
        } else if let Some(refs) = manifest.as_ref() {
            copies.restore_images(refs, &session, directory)?;
        }
        if same { paths::unchanged(&target, &session.disk)?; }
        publish(tmp, &target, overwrite)?;
        copies.commit();
        // The undo stack survives Save As. Keep the origins of imported images
        // not referenced at save time until the editor leaves this document.
        if let Some(refs) = manifest.as_ref() {
            session.remember_copies(refs, directory);
        }
        if let Some(draft) = session.draft.take() {
            if session.imported.values().any(|origin| origin == &draft.assets) {
                draft.clear_record();
                session.draft = Some(draft);
            } else {
                draft.discard();
            }
        }
        session.revision += 1;
        session.disk = bytes;
        session.path = Some(target.clone());
        session.recovered_from = None;
        if !same {
            session.resources += 1;
            session.charts.clear();
        }
        let doc = session.document(text, false);
        drop(session);
        if !same || save_as { history::record(&app, &target); }
        Ok(Some(doc))
    }).await
}

// Keep the chosen directory open across the asynchronous print operation.
// An initially unused name stays no-clobber even if another window wins.
pub(crate) struct ExportTarget {
    _directory: Directory,
    path: PathBuf,
    original: Option<(u64, std::time::SystemTime, Option<std::time::SystemTime>)>,
}

impl ExportTarget {
    fn stamp(path: &Path) -> Result<Option<(u64, std::time::SystemTime, Option<std::time::SystemTime>)>> {
        if !exists(path)? { return Ok(None); }
        let info = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
        Ok(Some((info.len(), info.modified().map_err(|e| e.to_string())?, info.created().ok())))
    }

    pub(crate) fn prepare(files: &Files, path: PathBuf) -> Result<Self> {
        files.session()?.check_location(&path)?;
        let directory = Directory::open(path.parent().ok_or("导出目录无效。")?, "", false)?;
        Ok(Self { _directory: directory, original: Self::stamp(&path)?, path })
    }

    pub(crate) fn publish(self, bytes: &[u8]) -> Result<PathBuf> {
        if ext(&self.path) == "pdf" && !bytes.starts_with(b"%PDF-") {
            return Err("无法导出有效的 PDF 文件。".into());
        }
        let tmp = stage(&self.path, bytes)?;
        if Self::stamp(&self.path)? != self.original {
            return Err("导出期间同名文件发生变化，请重新选择保存位置。".into());
        }
        publish(tmp, &self.path, self.original.is_some())?;
        Ok(self.path)
    }
}

pub(crate) fn export_stem(document: &str) -> &str {
    Path::new(document).file_stem().and_then(|s| s.to_str())
        .filter(|s| component(s)).unwrap_or("未命名")
}

#[tauri::command]
pub async fn export_html(
    app: AppHandle, files: State<'_, Files>, html: String, name: String, remember: Option<bool>,
) -> Result<bool> {
    work(files, move |files| {
        let stem = export_stem(&name);
        let remember = remember.unwrap_or(false);
        let mut dialog = FileDialog::new().set_title("导出离线 HTML")
            .add_filter("HTML", &["html"]).set_file_name(format!("{stem}.html"));
        if let Some(dir) = export_folder(&app, files, remember) {
            dialog = dialog.set_directory(dir);
        }
        let Some(path) = dialog.save_file() else { return Ok(false) };
        let target = ExportTarget::prepare(files, destination(path, &["html"])?)?.publish(html.as_bytes())?;
        remember_export(&app, &target, remember);
        Ok(true)
    }).await
}

#[tauri::command]
pub async fn export_project(
    app: AppHandle, files: State<'_, Files>, text: String, manifest: Manifest,
    attachments: bool, remember: bool,
) -> Result<bool> {
    work(files, move |files| {
        let (revision, document) = {
            let session = files.session()?;
            (session.revision, document_name(session.source_path()))
        };
        let stem = export_stem(&document);
        let mut dialog = FileDialog::new().set_title("打包文稿 · 输入新文件夹名称")
            .set_file_name(format!("{stem} 文稿包"));
        if let Some(dir) = export_folder(&app, files, remember) {
            dialog = dialog.set_directory(dir);
        }
        let Some(folder) = dialog.save_file() else { return Ok(false) };
        let session = files.check(revision)?;
        session.check_location(&folder)?;
        let parent = folder.parent().ok_or("文稿包目录无效。")?;
        let _dir = Directory::open(parent, "", false)?;
        if !component(&name(&folder)) || !component(&document) {
            return Err("请使用有效的文稿和文件夹名称。".into());
        }
        if folder.try_exists().map_err(|e| e.to_string())? {
            return Err("目标已存在，请为文稿包选择一个新名称。".into());
        }
        let bytes = session.format.encode(&text, &session.disk)?;
        let temp = tempfile::Builder::new().prefix("SunPig-").tempdir_in(parent)
            .map_err(|e| format!("无法建立临时文稿包。\n{e}"))?;
        let target = temp.path().join(document);
        let mut copies = assets::Copies::default();
        copies.transfer(&manifest, &session, &target, assets::Transfer::Package(attachments))?;
        publish(stage(&target, &bytes)?, &target, false)?;
        paths::publish_folder(temp, &folder)?;
        copies.commit();
        drop(session);
        remember_export(&app, &folder, remember);
        let _ = std::process::Command::new("explorer.exe").arg("/select,").arg(folder).spawn();
        Ok(true)
    }).await
}

#[derive(Serialize)]
pub struct ProjectEntry {
    name: String,
    path: String,
    directory: bool,
}

#[tauri::command]
pub async fn open_project(files: State<'_, Files>) -> Result<Option<String>> {
    work(files, |files| {
        let Some(root) = FileDialog::new().set_title("打开项目文件夹").pick_folder()
            else { return Ok(None) };
        Directory::open(&root, "", false)?;
        let title = root.to_string_lossy().into_owned();
        files.session()?.project = Some(root);
        Ok(Some(title))
    }).await
}

fn entries(root: &Path, folder: &str, allowed: &[&str]) -> Result<Vec<ProjectEntry>> {
    let dir = Directory::open(root, folder, false)?;
    let mut entries = Vec::new();
    for item in fs::read_dir(&dir.path).map_err(|err| err.to_string())?.flatten() {
        let path = item.path();
        let name = name(&path);
        if !component(&name) { continue; }
        let Ok(meta) = fs::symlink_metadata(&path) else { continue };
        if !paths::visible(&meta)
            || !(meta.is_dir() || (meta.is_file() && allowed.contains(&ext(&path).as_str()))) {
            continue;
        }
        let path = path.strip_prefix(root).map_err(|_| "项目路径无效。")?
            .to_string_lossy().replace('\\', "/");
        entries.push(ProjectEntry { name, path, directory: meta.is_dir() });
    }
    entries.sort_by_cached_key(|entry| (!entry.directory, entry.name.to_lowercase()));
    Ok(entries)
}

#[tauri::command]
pub async fn list_project(
    files: State<'_, Files>, folder: Option<String>,
) -> Result<Vec<ProjectEntry>> {
    work(files, move |files| {
        let root = {
            let mut session = files.session()?;
            // Keep the first displayed folder while navigating its subfolders.
            if session.project.is_none() {
                session.project = session.project_root().map(Path::to_owned);
            }
            session.project.clone()
        };
        match root {
            Some(root) => entries(&root, folder.as_deref().unwrap_or_default(), MARKDOWN),
            None => Ok(Vec::new()),
        }
    }).await
}
