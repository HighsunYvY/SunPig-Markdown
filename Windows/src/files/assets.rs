use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use imagesize::{Compression, ImageType};
use paths::read_relative;
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use rfd::{MessageButtons, MessageDialog, MessageDialogResult};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use uuid::Uuid;

const IMAGES: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "avif", "heic"];
const CHARTS: &[&str] = &["csv", "tsv", "json", "jsonl"];
const MAX_IMAGE: usize = 24 * 1024 * 1024;
const MAX_CHART: usize = 4 * 1024 * 1024;
const MAX_ATTACHMENT: usize = 128 * 1024 * 1024;
const PATH_ESCAPE: &AsciiSet = &NON_ALPHANUMERIC.remove(b'/').remove(b'.').remove(b'-').remove(b'_');

fn image_type(data: &[u8]) -> Result<&'static str> {
    let image = imagesize::image_type(data).map_err(|_| "无法识别图片格式。")?;
    let kind = match &image {
        ImageType::Png => "png",
        ImageType::Jpeg => "jpg",
        ImageType::Gif => "gif",
        ImageType::Webp => "webp",
        ImageType::Heif(Compression::Av1) => "avif",
        ImageType::Heif(Compression::Hevc) => "heic",
        _ => return Err("请选择 PNG、JPEG、GIF、WebP、AVIF、HEIC 或 TIFF 图片。".into()),
    };
    let size = image.reader_size(&mut std::io::Cursor::new(data)).map_err(|_| "无法读取图片尺寸。")?;
    if size.width == 0 || size.height == 0 || size.width > 48_000_000 / size.height {
        return Err("图片尺寸无效或超过 4800 万像素。".into());
    }
    Ok(kind)
}

fn image_mime(path: &str, data: &[u8]) -> Result<String> {
    let suffix = ext(Path::new(path));
    let kind = image_type(data)?;
    if suffix != kind && !(suffix == "jpeg" && kind == "jpg") {
        return Err(format!("「{path}」的扩展名和图片格式不一致。"));
    }
    Ok(if kind == "jpg" { "image/jpeg".into() } else { format!("image/{kind}") })
}

fn validate_data(path: &str, data: &[u8]) -> Result<()> {
    if !CHARTS.contains(&ext(Path::new(path)).as_str()) || data.is_empty()
        || data.contains(&0) || std::str::from_utf8(data).is_err() {
        return Err("请选择非空、UTF-8 编码的 CSV、TSV、JSON 或 JSONL 文件。".into());
    }
    Ok(())
}

pub fn asset(files: &Files, uri_path: &str) -> Result<(String, Vec<u8>)> {
    let (kind, value) = uri_path.strip_prefix('/').and_then(|p| p.split_once('/'))
        .ok_or("资源路径无效。")?;
    let path = decode(value)?;
    let (root, generation, origin) = {
        let session = files.session()?;
        if kind == "data" {
            if let Some(data) = session.charts.get(&path) {
                return Ok(("text/plain; charset=utf-8".into(), data.clone()));
            }
        }
        let root = session.root().ok_or("文稿目录不可用。")?;
        let origin = session.imported.get(&path).filter(|dir| !paths::same(dir, root)).cloned();
        (root.to_owned(), session.resources, origin)
    };
    let suffix = ext(Path::new(&path));
    match kind {
        "local" if IMAGES.contains(&suffix.as_str()) => {
            let bytes = read_relative(origin.as_deref().unwrap_or(&root), &path, MAX_IMAGE)?;
            let mime = image_mime(&path, &bytes)?;
            let mut session = files.session()?;
            if session.resources != generation {
                return Err("文稿资源已更新。".into());
            }
            if origin.is_some() {
                // Only internally generated imports can reach a previous root.
                // Undo can bring one back before the next explicit Save.
                let mut copies = Copies::default();
                copies.place(&root, &path, &bytes)?;
                copies.commit();
                session.imported.insert(path, root);
            }
            Ok((mime, bytes))
        }
        "data" if CHARTS.contains(&suffix.as_str()) => {
            let bytes = read_relative(&root, &path, MAX_CHART)?;
            validate_data(&path, &bytes)?;
            // The preview, Save As and package export must use the same
            // version even if another program updates the CSV on disk.
            let mut session = files.session()?;
            if session.resources != generation {
                return Err("图表资源已更新。".into());
            }
            if !session.charts.contains_key(&path)
                && (session.charts.len() >= 128 ||
                    session.charts.values().map(Vec::len).sum::<usize>() + bytes.len() > 64 * 1024 * 1024)
            {
                return Err("每篇文稿最多加载 128 份图表数据，总计 64 MiB。".into());
            }
            let data = session.charts.entry(path).or_insert(bytes);
            Ok(("text/plain; charset=utf-8".into(), data.clone()))
        }
        _ => Err("资源类型不受支持。".into()),
    }
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Manifest {
    images: BTreeSet<String>,
    charts: BTreeSet<String>,
    links: BTreeSet<String>,
    problems: Vec<String>,
}

impl Session {
    pub(super) fn remember_copies(&mut self, refs: &Manifest, destination: &Path) {
        for path in refs.images.iter().filter_map(|path| relative(path).ok()) {
            if let Some(origin) = self.imported.get_mut(&path) {
                *origin = destination.to_owned();
            }
        }
    }
}

#[derive(Clone, Copy)]
pub(super) enum Transfer {
    Save(Option<bool>),
    Package(bool),
}

// Only remove files this transaction created, and only if their metadata is
// unchanged. Pre-existing files are never replaced or rolled back.
#[derive(Default)]
pub(super) struct Copies(Vec<(PathBuf, fs::Metadata)>);

impl Copies {
    fn place(&mut self, root: &Path, path: &str, bytes: &[u8]) -> Result<()> {
        let (_dir, target) = Directory::target(root, path, true)?;
        if exists(&target)? {
            if read(&target, MAX_ATTACHMENT)? == bytes {
                return Ok(());
            }
            return Err(format!("「{path}」已有不同内容，请更换文件名或选择其他目录。"));
        }
        publish(stage(&target, bytes)?, &target, false)?;
        let info = fs::symlink_metadata(&target).map_err(|e| e.to_string())?;
        self.0.push((target, info));
        Ok(())
    }

    pub(super) fn restore_images(
        &mut self, refs: &Manifest, session: &Session, destination: &Path,
    ) -> Result<()> {
        for path in refs.images.iter().filter_map(|path| relative(path).ok()) {
            let Some(origin) = session.imported.get(&path) else { continue };
            if paths::same(origin, destination) { continue; }
            let data = read_relative(origin, &path, MAX_IMAGE)?;
            image_mime(&path, &data)?;
            self.place(destination, &path, &data)?;
        }
        Ok(())
    }

    pub(super) fn transfer(
        &mut self, manifest: &Manifest, session: &Session, target: &Path, mode: Transfer,
    ) -> Result<()> {
        let destination = target.parent().ok_or("保存目录无效。")?;
        let untitled = matches!(mode, Transfer::Save(_)) && session.source_path().is_none();
        // Imported attachments in a private draft have no other copy in the
        // workspace. Other local links require an explicit user opt-in.
        let paths: BTreeSet<_> = manifest.images.iter().chain(&manifest.charts)
            .chain(manifest.links.iter().filter(|path| match mode {
                Transfer::Package(include) => include,
                Transfer::Save(include) => include == Some(true)
                    || ((session.path.is_none() || include.is_none()) && path.starts_with("attachments/")),
            })).collect();
        if paths.len() > 2048 { return Err("引用文件超过 2048 项，请拆分项目。".into()); }
        let mut failures = if untitled { vec![] } else { manifest.problems.clone() };
        let mut ready = Vec::new();
        let document = name(target).to_lowercase();
        for path in paths {
            let Ok(normalized) = relative(path) else {
                failures.push(path.clone());
                continue;
            };
            if normalized.split('/').next().unwrap_or_default().to_lowercase() == document {
                failures.push(format!("「{path}」与目标文稿重名。"));
                continue;
            }
            let frozen = manifest.charts.contains(path) && session.charts.contains_key(&normalized);
            let imported = session.imported.get(&normalized).filter(|_| manifest.images.contains(path));
            let source = imported.map(PathBuf::as_path).or_else(|| session.root());
            if !frozen && !source.is_some_and(|root| {
                Directory::target(root, &normalized, false)
                    .is_ok_and(|(_dir, file)| exists(&file).unwrap_or(false))
            }) {
                // Unsaved Markdown can already reference files in the chosen
                // destination, outside its private draft directory.
                if untitled && imported.is_none() {
                    if let Some(root) = source {
                        if !root.join(&normalized).try_exists().map_err(|err| err.to_string())? {
                            continue;
                        }
                    }
                }
                failures.push(path.clone());
                continue;
            }
            ready.push((path, normalized, source));
        }
        if !failures.is_empty() {
            return Err(format!("有 {} 项资源无法迁移，请检查\n{}", failures.len(),
                failures[..failures.len().min(15)].join("\n")));
        }
        for (path, normalized, source) in ready {
            if manifest.charts.contains(path) {
                if let Some(data) = session.charts.get(&normalized) {
                    self.place(destination, &normalized, data)?;
                    continue;
                }
            }
            let source = source.ok_or("文稿目录不可用。")?;
            let bytes = if manifest.images.contains(path) {
                let data = read_relative(source, path, MAX_IMAGE)?;
                image_mime(path, &data)?;
                data
            } else if manifest.charts.contains(path) {
                let data = read_relative(source, path, MAX_CHART)?;
                validate_data(path, &data)?;
                data
            } else {
                read_relative(source, path, MAX_ATTACHMENT)?
            };
            self.place(destination, &normalized, &bytes)?;
        }
        Ok(())
    }

    pub(super) fn commit(&mut self) {
        self.0.clear();
    }
}

impl Drop for Copies {
    fn drop(&mut self) {
        for (path, old) in self.0.drain(..).rev() {
            let Ok(now) = fs::symlink_metadata(&path) else { continue };
            if now.is_file() && now.len() == old.len() && now.created().is_ok()
                && now.created().ok() == old.created().ok() && now.modified().ok() == old.modified().ok() {
                let _ = fs::remove_file(path);
            }
        }
    }
}

#[derive(Serialize)]
pub struct Link {
    name: String,
    path: String,
}

fn store_image(copies: &mut Copies, root: &Path, bytes: &[u8]) -> Result<String> {
    let png;
    let bytes = if matches!(imagesize::image_type(bytes), Ok(ImageType::Tiff)) {
        png = crate::media::tiff_png(bytes)?;
        if png.len() > MAX_IMAGE { return Err("TIFF 转换后的 PNG 超过 24 MiB。".into()); }
        if !matches!(imagesize::image_type(&png), Ok(ImageType::Png)) {
            return Err("无法将 TIFF 转换成 PNG。".into());
        }
        png.as_slice()
    } else {
        bytes
    };
    let suffix = image_type(bytes)?;
    let path = format!("images/{}.{suffix}", Uuid::new_v4());
    copies.place(root, &path, bytes)?;
    Ok(path)
}

#[tauri::command]
pub async fn import_image(app: AppHandle, files: State<'_, Files>, encoded: String) -> Result<String> {
    work(files, move |files| {
        let revision = files.session()?.revision;
        if encoded.len() > MAX_IMAGE / 3 * 4 {
            return Err("单张图片最多 24 MiB。".into());
        }
        let bytes = STANDARD.decode(encoded).map_err(|_| "无效的图片数据。")?;
        let mut session = files.check(revision)?;
        let root = session.import_root(&app)?;
        let mut copies = Copies::default();
        let path = store_image(&mut copies, &root, &bytes)?;
        copies.commit();
        session.imported.insert(path.clone(), root);
        Ok(path)
    }).await
}

#[tauri::command]
pub async fn import_attachment(
    app: AppHandle, files: State<'_, Files>, name: String, encoded: String,
) -> Result<Link> {
    work(files, move |files| {
        let revision = files.session()?.revision;
        if !component(&name) { return Err("附件文件名无效。".into()); }
        if encoded.len() > MAX_ATTACHMENT.div_ceil(3) * 4 {
            return Err("单个附件最多 128 MiB。".into());
        }
        let bytes = STANDARD.decode(encoded).map_err(|_| "无法读取附件内容。")?;
        if bytes.len() > MAX_ATTACHMENT { return Err("单个附件最多 128 MiB。".into()); }
        let mut session = files.check(revision)?;
        let root = session.import_root(&app)?;
        let mut copies = Copies::default();
        let path = format!("attachments/{name}");
        copies.place(&root, &path, &bytes)?;
        copies.commit();
        Ok(Link { name, path })
    }).await
}

#[derive(Clone, Copy)]
enum Picker { Attachments, Images, Locate, Data }

fn subpath(file: &Path, root: &Path) -> Option<String> {
    let local = file.strip_prefix(root).ok()?;
    relative(&local.to_string_lossy().replace('\\', "/")).ok()
}

fn attachment_choice(selected: &[PathBuf], root: Option<&Path>) -> Option<bool> {
    let dialog = MessageDialog::new().set_title(format!("插入 {} 个文件链接", selected.len()));
    let local = root.is_some_and(|root| selected.iter().all(|file| subpath(file, root).is_some()));
    if local {
        let result = dialog.set_description("直接引用文稿目录中的文件吗？\n选择“是”插入相对链接，选择“否”先将文件复制到 attachments 文件夹。")
            .set_buttons(MessageButtons::YesNoCancel).show();
        match result {
            MessageDialogResult::Yes => Some(false),
            MessageDialogResult::No => Some(true),
            _ => None,
        }
    } else {
        let result = dialog.set_description("所选文件将复制到文稿的 attachments 文件夹并插入相对链接。原文件会保留在原处。")
            .set_buttons(MessageButtons::OkCancel).show();
        matches!(result, MessageDialogResult::Ok).then_some(true)
    }
}

fn choose(app: &AppHandle, files: &Files, kind: Picker) -> Result<Vec<Link>> {
    let (revision, root) = {
        let session = files.session()?;
        (session.revision, session.source_path().and_then(Path::parent).map(Path::to_owned))
    };
    let mut dialog = FileDialog::new();
    if let Some(root) = &root {
        dialog = dialog.set_directory(root);
    }
    let (dialog, limit) = match kind {
        Picker::Attachments => (dialog.set_title("选择附件"), MAX_ATTACHMENT),
        Picker::Images | Picker::Locate => (
            dialog.set_title("选择图片 · TIFF 会转换为 PNG")
                .add_filter("图片", &[IMAGES, &["tif", "tiff"]].concat()),
            MAX_IMAGE,
        ),
        Picker::Data => (
            dialog.set_title("选择图表数据 · 外部文件会复制到 data").add_filter("图表数据", CHARTS),
            MAX_CHART,
        ),
    };
    let selected = match kind {
        Picker::Locate | Picker::Data => dialog.pick_file().map(|file| vec![file]),
        _ => dialog.pick_files(),
    };
    let Some(selected) = selected else { return Ok(Vec::new()) };
    if selected.len() > 50 { return Err("一次最多选择 50 个文件。".into()); }
    let copy = if matches!(kind, Picker::Attachments) {
        let Some(copy) = attachment_choice(&selected, root.as_deref()) else { return Ok(Vec::new()) };
        copy
    } else {
        false
    };
    let mut session = files.check(revision)?;
    let root = session.import_root(app)?;
    let mut copies = Copies::default();
    let mut links = Vec::new();
    let mut imported = Vec::new();
    for file in selected {
        let name = name(&file);
        let mut local = subpath(&file, &root);
        if matches!(kind, Picker::Attachments) && !copy {
            // A relative link only needs a readable, ordinary local file.
            // Apply the attachment size limit when bytes are actually copied.
            let path = local.ok_or("文稿目录已改变，请重新选择附件。")?;
            let (_dir, target) = Directory::target(&root, &path, false)?;
            paths::checked(&target, false)?;
            links.push(Link { name, path });
            continue;
        }
        let bytes = if let Some(path) = &local {
            read_relative(&root, path, limit)?
        } else {
            read(&file, limit)?
        };
        match kind {
            Picker::Locate | Picker::Images if matches!(ext(&file).as_str(), "tif" | "tiff") => {
                if !matches!(imagesize::image_type(&bytes), Ok(ImageType::Tiff)) {
                    return Err(format!("「{name}」的扩展名和图片格式不一致。"));
                }
                // Even a TIFF already next to the document needs a PNG copy.
                local = None;
            }
            Picker::Locate | Picker::Images => { image_mime(&name, &bytes)?; }
            Picker::Data => validate_data(&name, &bytes)?,
            Picker::Attachments => {}
        }
        let path = if let Some(local) = local.filter(|_| !copy) {
            local
        } else if matches!(kind, Picker::Locate | Picker::Images) {
            let path = store_image(&mut copies, &root, &bytes)?;
            imported.push(path.clone());
            path
        } else {
            let folder = if matches!(kind, Picker::Data) { "data" } else { "attachments" };
            let path = format!("{folder}/{name}");
            copies.place(&root, &path, &bytes)?;
            path
        };
        links.push(Link { name, path });
    }
    copies.commit();
    for path in imported {
        session.imported.insert(path, root.clone());
    }
    Ok(links)
}

#[tauri::command]
pub async fn choose_images(app: AppHandle, files: State<'_, Files>) -> Result<Vec<Link>> {
    work(files, move |files| choose(&app, files, Picker::Images)).await
}

#[tauri::command]
pub async fn choose_attachments(app: AppHandle, files: State<'_, Files>) -> Result<Vec<Link>> {
    work(files, move |files| choose(&app, files, Picker::Attachments)).await
}

#[tauri::command]
pub async fn choose_data(app: AppHandle, files: State<'_, Files>) -> Result<Option<String>> {
    work(files, move |files| {
        Ok(choose(&app, files, Picker::Data)?.pop().map(|link| link.path))
    }).await
}

#[tauri::command]
pub async fn local_files(
    app: AppHandle, files: State<'_, Files>, action: String, path: Option<String>, folder: Option<String>,
) -> Result<Value> {
    work(files, move |files| {
        let root = files.session()?.root().map(Path::to_owned);
        match action.as_str() {
            "refresh" => {
                let mut session = files.session()?;
                session.resources += 1;
                session.charts.clear();
                Ok(json!(true))
            }
            "listImages" => {
                let Some(root) = root else { return Ok(json!([])) };
                let names: Vec<_> = entries(&root, folder.as_deref().unwrap_or_default(), IMAGES)?
                    .into_iter().take(500)
                    .map(|entry| if entry.directory { entry.name + "/" } else { entry.name })
                    .collect();
                Ok(json!(names))
            }
            "locate" => {
                let Some(link) = choose(&app, files, Picker::Locate)?.pop() else { return Ok(json!("")) };
                Ok(json!(utf8_percent_encode(&link.path, PATH_ESCAPE).to_string()))
            }
            "open" => {
                let root = root.ok_or("文稿目录不可用。")?;
                let path = linked_path(path.as_deref().unwrap_or_default())?;
                let (_dir, file) = Directory::target(&root, &path, false)?;
                if !exists(&file)? { return Err("找不到链接文件。".into()); }
                // Reveal arbitrary attachments. Never invoke the attachment's
                // shell association or pass a Markdown URL to a command shell.
                std::process::Command::new("explorer.exe").arg("/select,").arg(file)
                    .spawn().map_err(|err| format!("无法打开文件资源管理器。\n{err}"))?;
                Ok(json!(true))
            }
            _ => Err("文件操作不受支持。".into()),
        }
    }).await
}
