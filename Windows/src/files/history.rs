use super::*;
use std::fs::OpenOptions;
use tauri::Manager;
use uuid::Uuid;

const RECENT_LIMIT: usize = 20;

#[derive(Serialize, Deserialize)]
pub struct Recent {
    id: String,
    name: String,
    path: PathBuf,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Locations {
    recent: Vec<Recent>,
    export: Option<PathBuf>,
}

fn storage(app: &AppHandle) -> Result<Directory> {
    let root = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    paths::local(&root)?;
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    Directory::open(&root, "", false)
}

fn load(dir: &Directory) -> Result<Locations> {
    let file = dir.path.join("Locations.json");
    if !exists(&file)? {
        return Ok(Locations::default());
    }
    let mut data: Locations = serde_json::from_slice(&read(&file, 8 * 1024 * 1024)?)
        .map_err(|_| "无法读取最近文稿和导出位置。")?;
    data.recent.truncate(RECENT_LIMIT);
    Ok(data)
}

// Each window runs in a different process. Lock the read-modify-write cycle,
// not the data file, which gets replaced atomically after a successful write.
fn update(app: &AppHandle, edit: impl FnOnce(&mut Locations)) -> Result<()> {
    let dir = storage(app)?;
    let lock_path = dir.path.join("Locations.lock");
    exists(&lock_path)?;
    let lock = OpenOptions::new().read(true).write(true).create(true).truncate(false)
        .open(lock_path).map_err(|e| e.to_string())?;
    fs2::FileExt::lock_exclusive(&lock).map_err(|e| e.to_string())?;
    let mut data = load(&dir)?;
    edit(&mut data);
    let bytes = serde_json::to_vec(&data).map_err(|e| e.to_string())?;
    let file = dir.path.join("Locations.json");
    publish(stage(&file, &bytes)?, &file, true)
}

pub(super) fn record(app: &AppHandle, path: &Path) {
    // An unavailable history store must not turn a successful save into an error.
    if let Err(err) = update(app, |data| {
        let id = data.recent.iter().position(|item| paths::same(&item.path, path))
            .map(|i| data.recent.remove(i).id)
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        data.recent.insert(0, Recent { id, name: name(path), path: path.to_owned() });
        data.recent.truncate(RECENT_LIMIT);
    }) {
        eprintln!("无法更新最近文稿。{err}");
    }
}

pub(super) fn resolve(app: &AppHandle, id: &str) -> Result<PathBuf> {
    // The webview can select an entry, never provide a new absolute path.
    Uuid::parse_str(id).map_err(|_| "最近文稿编号无效。")?;
    load(&storage(app)?)?.recent.into_iter().find(|item| item.id == id)
        .map(|item| item.path).ok_or_else(|| "这篇文稿已从最近列表中移除。".into())
}

#[tauri::command]
pub async fn list_recent(app: AppHandle, files: State<'_, Files>) -> Result<Vec<Recent>> {
    work(files, move |_| Ok(load(&storage(&app)?)?.recent)).await
}

#[tauri::command]
pub async fn clear_recent(app: AppHandle, files: State<'_, Files>) -> Result<()> {
    work(files, move |_| update(&app, |data| data.recent.clear())).await
}

pub(crate) fn export_folder(app: &AppHandle, files: &Files, remember: bool) -> Option<PathBuf> {
    if remember {
        if let Some(dir) = storage(app).and_then(|dir| load(&dir)).ok()
            .and_then(|data| data.export).filter(|dir| Directory::open(dir, "", false).is_ok())
        {
            return Some(dir);
        }
    }
    let session = files.session().ok()?;
    session.source_path()?.parent().map(Path::to_owned)
}

pub(crate) fn remember_export(app: &AppHandle, path: &Path, remember: bool) {
    if remember {
        if let Err(err) = update(app, |data| data.export = path.parent().map(Path::to_owned)) {
            eprintln!("无法记录导出位置。{err}");
        }
    }
}
