use super::*;
use std::fs::{File, OpenOptions};
use tauri::Manager;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
struct Record {
    original: Option<PathBuf>,
    format: Format,
    text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    settings: Option<serde_json::Value>,
}

fn layout(settings: Option<serde_json::Value>) -> Option<serde_json::Value> {
    settings.filter(|value| value.is_object() && value.to_string().len() <= 32_768)
}

#[derive(Serialize)]
pub struct Pending {
    id: String,
    name: String,
    modified: Option<u64>,
}

pub(super) struct Draft {
    directory: Directory,
    _lock: File,
    pub assets: PathBuf,
}

fn storage(app: &AppHandle) -> Result<PathBuf> {
    let root = app.path().app_local_data_dir().map_err(|err| err.to_string())?.join("Recovery");
    paths::local(&root)?;
    fs::create_dir_all(&root).map_err(|err| format!("无法建立草稿目录。\n{err}"))?;
    Ok(root)
}

impl Draft {
    pub(super) fn contains(&self, path: &Path) -> bool {
        path.ancestors().any(|dir| paths::same(dir, &self.directory.path))
    }

    fn acquire(root: &Path, id: &str, create: bool) -> Result<Self> {
        if Uuid::parse_str(id).ok().map(|uuid| uuid.to_string()).as_deref() != Some(id) {
            return Err("草稿编号无效。".into());
        }
        let directory = Directory::open(root, id, create)?;
        let lock_path = directory.path.join("Busy.lock");
        if !create && !exists(&lock_path)? {
            return Err("草稿锁文件缺失。".into());
        }
        let lock = OpenOptions::new().create_new(create).read(true).write(true).open(lock_path)
            .map_err(|err| err.to_string())?;
        fs2::FileExt::try_lock_exclusive(&lock).map_err(|_| "草稿正在另一个窗口中使用。")?;
        // Never expose the lease or the record through the local asset scheme.
        let assets = Directory::open(&directory.path, "Resources", create)?.path;
        Ok(Self { directory, _lock: lock, assets })
    }

    fn record(&self) -> PathBuf {
        self.directory.path.join("Writing.json")
    }

    fn load(&self) -> Result<Record> {
        let data = read(&self.record(), MAX_DOCUMENT * 6 + 256 * 1024)?;
        let record: Record = serde_json::from_slice(&data).map_err(|_| "草稿内容损坏。")?;
        if record.text.len() > MAX_DOCUMENT {
            return Err("草稿超过文稿大小上限。".into());
        }
        Ok(record)
    }

    fn remove_record(&self) -> Result<()> {
        match fs::remove_file(self.record()) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("无法清除旧草稿。\n{e}")),
        }
    }

    pub(super) fn clear_record(&self) {
        let _ = self.remove_record();
    }

    pub(super) fn discard(self) {
        // Clear the record while the lock is still held. Release the directory
        // handle before trying to remove the directory on Windows.
        self.clear_record();
        let path = self.directory.path.clone();
        drop(self);
        let _ = fs::remove_dir_all(path);
    }
}

impl Session {
    fn draft(&mut self, app: &AppHandle) -> Result<&Draft> {
        if self.draft.is_none() {
            self.draft = Some(Draft::acquire(&storage(app)?, &Uuid::new_v4().to_string(), true)?);
        }
        self.draft.as_ref().ok_or_else(|| "无法建立草稿。".into())
    }

    pub(super) fn import_root(&mut self, app: &AppHandle) -> Result<PathBuf> {
        if let Some(root) = self.root() {
            return Ok(root.to_owned());
        }
        Ok(self.draft(app)?.assets.clone())
    }
}

#[tauri::command]
pub async fn write_draft(
    app: AppHandle, files: State<'_, Files>, text: String, settings: Option<serde_json::Value>,
) -> Result<()> {
    work(files, move |files| {
        if text.len() > MAX_DOCUMENT {
            return Err("草稿超过 64 MiB。".into());
        }
        let mut session = files.session()?;
        let record = Record {
            original: session.source_path().map(Path::to_owned),
            format: session.format.clone(),
            text,
            settings: layout(settings),
        };
        let target = session.draft(&app)?.record();
        let bytes = serde_json::to_vec(&record).map_err(|err| err.to_string())?;
        publish(stage(&target, &bytes)?, &target, true)
    }).await
}

#[tauri::command]
pub async fn clear_draft_record(files: State<'_, Files>) -> Result<()> {
    work(files, |files| {
        // Undo can restore the saved text without clearing the redo stack.
        // The draft's lease and imported resources still belong to this session.
        if let Some(draft) = &files.session()?.draft {
            draft.remove_record()?;
        }
        Ok(())
    }).await
}

#[tauri::command]
pub async fn discard_draft(app: AppHandle, files: State<'_, Files>, id: Option<String>) -> Result<()> {
    work(files, move |files| {
        if let Some(id) = id {
            Draft::acquire(&storage(&app)?, &id, false)?.discard();
        } else if let Some(draft) = files.session()?.draft.take() {
            draft.discard();
        }
        Ok(())
    }).await
}

#[tauri::command]
pub async fn list_drafts(app: AppHandle, files: State<'_, Files>) -> Result<Vec<Pending>> {
    work(files, move |_| {
        let root = storage(&app)?;
        let mut drafts = Vec::new();
        for entry in fs::read_dir(&root).map_err(|err| err.to_string())?.flatten() {
            let id = name(&entry.path());
            let Ok(draft) = Draft::acquire(&root, &id, false) else { continue };
            let Ok(record) = draft.load() else { continue };
            let name = document_name(record.original.as_deref());
            let modified = fs::metadata(draft.record()).and_then(|m| m.modified()).ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .and_then(|duration| u64::try_from(duration.as_millis()).ok());
            drafts.push(Pending { id, name, modified });
        }
        drafts.sort_by_key(|draft| std::cmp::Reverse(draft.modified));
        Ok(drafts)
    }).await
}

#[tauri::command]
pub async fn recover_draft(app: AppHandle, files: State<'_, Files>, id: String) -> Result<Document> {
    work(files, move |files| {
        let revision = files.session()?.revision;
        let draft = Draft::acquire(&storage(&app)?, &id, false)?;
        let Record { original, text, format, settings } = draft.load()?;
        let recovered_from = original.filter(|path| {
            MARKDOWN.contains(&ext(path).as_str())
                && path.parent().is_some_and(|dir| Directory::open(dir, "", false).is_ok())
        });
        let mut session = files.check(revision)?;
        // Recovery is an independent copy. Normal Save opens a picker and
        // cannot silently replace a newer version on disk.
        session.replace(Session {
            recovered_from, draft: Some(draft), format, ..Session::default()
        });
        let mut doc = session.document(text, true);
        doc.settings = layout(settings);
        Ok(doc)
    }).await
}
