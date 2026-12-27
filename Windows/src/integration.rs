use crate::files::{checked_skill, local};
use plist::{Dictionary, Value};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{Cursor, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;
const OWNER: &str = "app.sunpig.markdown.skills.v1";
const RECEIPT: &str = ".sunpig-install.plist";
const CHANGED: &str = "安装状态已变化。请重新检查后再操作。";
const BUSY: &str = "技能目录正忙，请稍后重新检查。";
const INCOMPLETE: &str = "应用随附的 Codex 资源缺失或不完整。请使用完整打包的 SunPig Markdown。";
const SKILLS: [&str; 2] = ["sunpig-markdown", "sunpig-graphics"];

fn folders(skill: &str) -> [(&'static str, &'static str); 3] {
    let writing = skill == SKILLS[0];
    [
        ("agents", "openai.yaml"),
        ("references", if writing { "syntax.md" } else { "recipe.md" }),
        ("scripts", if writing { "sunpig_markdown.py" } else { "sunpig_graphics.py" }),
    ]
}

fn file_error(error: std::io::Error) -> String {
    format!("无法访问技能目录。{error}")
}

// Pin every parent while its child is in use. The document file layer opens
// reparse points themselves, rejects them and denies directory delete sharing.
struct Folder {
    path: PathBuf,
    _handle: File,
    _parent: Option<Arc<Folder>>,
}

impl Folder {
    fn open(path: PathBuf, parent: Option<Arc<Self>>) -> Result<Arc<Self>> {
        if parent.is_none() { local(&path)?; }
        let handle = checked_skill(&path, true)?;
        Ok(Arc::new(Self { path, _handle: handle, _parent: parent }))
    }

    fn contains(&self, name: &str) -> Result<bool> {
        match fs::symlink_metadata(self.path.join(name)) {
            Ok(_) => Ok(true),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
            Err(e) => Err(file_error(e)),
        }
    }

    fn child(self: &Arc<Self>, name: &str) -> Result<Arc<Self>> {
        Self::open(self.path.join(name), Some(self.clone()))
    }

    fn skills(self: &Arc<Self>, base: &str) -> Result<Option<Arc<Self>>> {
        if !self.contains(base)? { return Ok(None); }
        let parent = self.child(base)?;
        if !parent.contains("skills")? { return Ok(None); }
        parent.child("skills").map(Some)
    }

    fn create(self: &Arc<Self>, name: &str) -> Result<Arc<Self>> {
        fs::create_dir(self.path.join(name)).map_err(file_error)?;
        self.child(name)
    }

    fn exact(&self, names: &[&str]) -> Result<()> {
        let mut expected: BTreeSet<_> = names.iter().copied().collect();
        for entry in fs::read_dir(&self.path).map_err(file_error)? {
            let name = entry.map_err(file_error)?.file_name();
            if !expected.remove(name.to_str().ok_or(CHANGED)?) { return Err(CHANGED.into()); }
        }
        if !expected.is_empty() { return Err(CHANGED.into()); }
        Ok(())
    }

    fn read(&self, name: &str) -> Result<Vec<u8>> {
        let file = checked_skill(&self.path.join(name), false)?;
        let metadata = file.metadata().map_err(file_error)?;
        let size = metadata.len();
        let limit = if name == RECEIPT { 5_242_880 } else { 1_048_576 };
        if size == 0 || size > limit { return Err(CHANGED.into()); }
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::{
                GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
            };
            let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
            if unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) } == 0
                || info.nNumberOfLinks != 1 { return Err(CHANGED.into()); }
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if metadata.nlink() != 1 { return Err(CHANGED.into()); }
        }
        let mut bytes = Vec::with_capacity(size as usize);
        file.take(size + 1).read_to_end(&mut bytes).map_err(file_error)?;
        if bytes.len() as u64 != size { return Err(CHANGED.into()); }
        Ok(bytes)
    }

    fn write(&self, name: &str, data: &[u8]) -> Result<()> {
        let mut file = File::create_new(self.path.join(name)).map_err(file_error)?;
        file.write_all(data).and_then(|_| file.sync_all()).map_err(file_error)
    }
}

fn release(version: &str) -> Result<[i64; 3]> {
    let mut parts = version.split('.');
    let mut result = [0i64; 3];
    for number in &mut result {
        let part = parts.next().ok_or(CHANGED)?;
        *number = part.parse().map_err(|_| CHANGED)?;
        if *number < 0 || number.to_string() != part { return Err(CHANGED.into()); }
    }
    if parts.next().is_some() { return Err(CHANGED.into()); }
    Ok(result)
}

#[derive(Clone, PartialEq)]
struct Receipt {
    skill: &'static str,
    version: String,
    files: BTreeMap<String, Vec<u8>>,
}

impl Receipt {
    // Match the macOS binary receipt. Neither paths nor data from a local
    // receipt are ever used to write files or select a destination.
    fn plist(&self) -> Value {
        let mut files = Dictionary::new();
        for (name, bytes) in &self.files {
            files.insert(name.clone(), Value::Data(bytes.clone()));
        }
        let mut info = Dictionary::new();
        info.insert("owner".to_owned(), Value::String(OWNER.into()));
        info.insert("skill".to_owned(), Value::String(self.skill.into()));
        info.insert("version".to_owned(), Value::String(self.version.clone()));
        info.insert("files".to_owned(), Value::Dictionary(files));
        Value::Dictionary(info)
    }

    fn read(folder: &Arc<Folder>, skill: &'static str, bundled: Option<&str>) -> Result<Self> {
        let mut names = vec!["SKILL.md", "agents", "references", "scripts"];
        if bundled.is_none() { names.push(RECEIPT); }
        folder.exact(&names)?;
        let mut files = BTreeMap::new();
        let markdown = folder.read("SKILL.md")?;
        let text = std::str::from_utf8(&markdown).map_err(|_| CHANGED)?;
        let (header, _) = text.strip_prefix("---\n").and_then(|s| s.split_once("\n---\n"))
            .ok_or(CHANGED)?;
        let name = format!("name: {skill}");
        if !header.lines().any(|line| line == name) { return Err(CHANGED.into()); }
        files.insert("SKILL.md".into(), markdown);
        for (group, file) in folders(skill) {
            let sub = folder.child(group)?;
            sub.exact(&[file])?;
            files.insert(format!("{group}/{file}"), sub.read(file)?);
        }
        if let Some(version) = bundled {
            return Ok(Self { skill, version: version.into(), files });
        }
        let data = folder.read(RECEIPT)?;
        if !data.starts_with(b"bplist00") { return Err(CHANGED.into()); }
        let saved = Value::from_reader(Cursor::new(data)).map_err(|_| CHANGED)?;
        let version = saved.as_dictionary().and_then(|d| d.get("version"))
            .and_then(Value::as_string).ok_or(CHANGED)?;
        release(version)?;
        let actual = Self { skill, version: version.into(), files };
        if actual.plist() != saved { return Err(CHANGED.into()); }
        Ok(actual)
    }

    fn stage(&self, parent: &Arc<Folder>) -> Result<()> {
        let mut data = Vec::new();
        self.plist().to_writer_binary(&mut data).map_err(|_| INCOMPLETE)?;
        let folder = parent.create(self.skill)?;
        folder.write("SKILL.md", &self.files["SKILL.md"])?;
        for (group, file) in folders(self.skill) {
            folder.create(group)?.write(file, &self.files[&format!("{group}/{file}")])?;
        }
        folder.write(RECEIPT, &data)
    }

    // Never recursively clean a staging directory. Even an extra hidden file
    // must survive, as must an edited skill moved during an interrupted update.
    fn discard(&self, parent: &Arc<Folder>) -> Result<()> {
        let folder = parent.child(self.skill)?;
        if Self::read(&folder, self.skill, None)? != *self { return Err(CHANGED.into()); }
        for (group, file) in folders(self.skill) {
            let sub = folder.child(group)?;
            fs::remove_file(sub.path.join(file)).map_err(file_error)?;
            drop(sub);
            fs::remove_dir(folder.path.join(group)).map_err(file_error)?;
        }
        for file in ["SKILL.md", RECEIPT] {
            fs::remove_file(folder.path.join(file)).map_err(file_error)?;
        }
        drop(folder);
        fs::remove_dir(parent.path.join(self.skill)).map_err(file_error)
    }
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum State { Missing, Installed, Update, Newer, Modified, Unmanaged, Unavailable }

#[derive(Clone, Copy, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Action { Install, Update, Remove }

#[derive(Clone, PartialEq, Serialize)]
struct Entry {
    skill: &'static str,
    state: State,
    legacy: bool,
    version: Option<String>,
    #[serde(skip)]
    bundled: Receipt,
    #[serde(skip)]
    owned: Option<Receipt>,
}

impl Entry {
    fn inspect(bundled: Receipt, skills: Option<&Arc<Folder>>, legacy: Option<&Arc<Folder>>) -> Result<Self> {
        let skill = bundled.skill;
        let legacy = legacy.map(|dir| dir.contains(skill)).transpose()?.unwrap_or(false);
        let mut item = Self { skill, state: State::Missing, legacy, version: None, bundled, owned: None };
        let Some(skills) = skills else { return Ok(item) };
        if !skills.contains(skill)? { return Ok(item); }
        let Ok(folder) = skills.child(skill) else {
            item.state = State::Unavailable;
            return Ok(item);
        };
        if !folder.contains(RECEIPT)? {
            item.state = State::Unmanaged;
            return Ok(item);
        }
        item.state = State::Modified;
        if let Ok(saved) = Receipt::read(&folder, skill, None) {
            item.state = match release(&saved.version)?.cmp(&release(&item.bundled.version)?) {
                std::cmp::Ordering::Less => State::Update,
                std::cmp::Ordering::Greater => State::Newer,
                std::cmp::Ordering::Equal if saved == item.bundled => State::Installed,
                _ => return Ok(item),
            };
            item.version = Some(saved.version.clone());
            item.owned = Some(saved);
        }
        Ok(item)
    }
}

#[derive(Clone, PartialEq, Serialize)]
struct Status {
    version: String,
    entries: Vec<Entry>,
    offer: Option<Action>,
}

fn bundle(resources: &Path) -> Result<(String, Vec<Receipt>)> {
    #[derive(Deserialize)]
    struct Manifest { name: String, version: String }
    let root = Folder::open(resources.to_owned(), None)?.child("SunPigCodex")?;
    root.exact(&["plugin.json", "skills"])?;
    let manifest: Manifest = serde_json::from_slice(&root.read("plugin.json")?).map_err(|_| INCOMPLETE)?;
    if manifest.name != "sunpig" { return Err(INCOMPLETE.into()); }
    release(&manifest.version)?;
    let skills = root.child("skills")?;
    skills.exact(&SKILLS)?;
    let mut items = Vec::new();
    for name in SKILLS {
        items.push(Receipt::read(&skills.child(name)?, name, Some(&manifest.version))?);
    }
    Ok((manifest.version, items))
}

fn inspect(home: &Arc<Folder>, resources: &Path) -> Result<Status> {
    let (version, bundled) = bundle(resources).map_err(|_| INCOMPLETE)?;
    let skills = home.skills(".agents")?;
    let legacy = home.skills(".codex")?;
    let entries = bundled.into_iter().map(|item| {
        Entry::inspect(item, skills.as_ref(), legacy.as_ref())
    }).collect::<Result<Vec<_>>>()?;
    let offer = if entries.iter().any(|e| e.legacy ||
        !matches!(e.state, State::Missing | State::Installed | State::Update)) {
        None
    } else if entries.iter().all(|e| e.state == State::Missing) {
        Some(Action::Install)
    } else if entries.iter().any(|e| e.state != State::Installed) {
        Some(Action::Update)
    } else {
        None
    };
    Ok(Status { version, entries, offer })
}

// SunPig runs one process per document. A create-only, delete-on-close file
// serializes changes across all of those processes without opening old files.
#[cfg(windows)]
fn lock(parent: &Folder) -> Result<File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_DELETE_ON_CLOSE;
    fs::OpenOptions::new().write(true).create_new(true).share_mode(0)
        .custom_flags(FILE_FLAG_DELETE_ON_CLOSE)
        .open(parent.path.join(".sunpig-install.lock")).map_err(|_| BUSY.into())
}

#[cfg(not(windows))]
fn lock(parent: &Folder) -> Result<File> {
    let file = File::open(&parent.path).map_err(file_error)?;
    fs2::FileExt::try_lock_exclusive(&file).map_err(|_| BUSY)?;
    Ok(file)
}

#[cfg(windows)]
fn move_exclusive(from: &Path, to: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
    let wide = |p: &Path| p.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<u16>>();
    let (from, to) = (wide(from), wide(to));
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
        return Err(file_error(std::io::Error::last_os_error()));
    }
    Ok(())
}

#[cfg(not(windows))]
fn move_exclusive(from: &Path, to: &Path) -> Result<()> {
    if to.try_exists().map_err(file_error)? { return Err(CHANGED.into()); }
    fs::rename(from, to).map_err(file_error)
}

struct Change<'a> {
    from: Arc<Folder>,
    to: Arc<Folder>,
    record: &'a Receipt,
}

impl Change<'_> {
    fn move_folder(&self, undo: bool) -> Result<()> {
        let (from, to) = if undo { (&self.to, &self.from) } else { (&self.from, &self.to) };
        let skill = self.record.skill;
        if to.contains(skill)? || Receipt::read(&from.child(skill)?, skill, None)? != *self.record {
            return Err(CHANGED.into());
        }
        move_exclusive(&from.path.join(skill), &to.path.join(skill))
    }
}

fn apply(home: &Arc<Folder>, resources: &Path, expected: &Status, action: Action) -> Result<Status> {
    let removing = action == Action::Remove;
    let allowed = if removing {
        expected.entries.iter().any(|entry| entry.owned.is_some())
    } else {
        expected.offer == Some(action)
    };
    if !allowed || inspect(home, resources)? != *expected { return Err(CHANGED.into()); }
    let ensure = |parent: &Arc<Folder>, name: &str| {
        if action == Action::Install && !parent.contains(name)? {
            parent.create(name)
        } else {
            parent.child(name)
        }
    };
    let agents = ensure(home, ".agents")?;
    let _lock = lock(&agents)?;
    let skills = ensure(&agents, "skills")?;
    let stage_name = format!(".sunpig-{}", Uuid::new_v4());
    let stage = agents.create(&stage_name)?;
    let retained = format!("请检查暂存目录 {} 中保留的文件。", stage.path.display());
    let incoming = stage.create("new").map_err(|e| format!("{e} {retained}"))?;
    let previous = stage.create("old").map_err(|e| format!("{e} {retained}"))?;
    let mut changes = Vec::new();
    for item in &expected.entries {
        if !removing && item.state == State::Installed { continue; }
        if let Some(old) = &item.owned {
            changes.push(Change { from: skills.clone(), to: previous.clone(), record: old });
        }
        if !removing {
            changes.push(Change { from: incoming.clone(), to: skills.clone(), record: &item.bundled });
        }
    }

    // Windows lacks a directory swap. Keep each original next to the skill
    // root until the entire operation passes inspection, then retire it.
    let mut completed = 0;
    let result = (|| -> Result<Status> {
        for change in &changes {
            if Arc::ptr_eq(&change.from, &incoming) { change.record.stage(&incoming)?; }
        }
        if inspect(home, resources)? != *expected { return Err(CHANGED.into()); }
        for change in &changes {
            change.move_folder(false)?;
            completed += 1;
            let skill = change.record.skill;
            if Receipt::read(&change.to.child(skill)?, skill, None)? != *change.record {
                return Err(CHANGED.into());
            }
        }
        let current = inspect(home, resources)?;
        let complete = current.entries.iter().all(|e| {
            if removing { e.owned.is_none() } else { e.state == State::Installed && !e.legacy }
        });
        if !complete { return Err(CHANGED.into()); }
        Ok(current)
    })();

    if result.is_err() {
        for change in changes[..completed].iter().rev() {
            change.move_folder(true).map_err(|_| format!("{CHANGED} {retained}"))?;
        }
    }
    let cleanup = (|| -> Result<()> {
        let pending = if result.is_ok() { &previous } else { &incoming };
        for change in &changes {
            let origin = if result.is_ok() { &change.to } else { &change.from };
            if Arc::ptr_eq(origin, pending) && pending.contains(change.record.skill)? {
                change.record.discard(pending)?;
            }
        }
        drop(changes);
        drop(incoming);
        drop(previous);
        fs::remove_dir(stage.path.join("new")).map_err(file_error)?;
        fs::remove_dir(stage.path.join("old")).map_err(file_error)?;
        drop(stage);
        fs::remove_dir(agents.path.join(stage_name)).map_err(file_error)
    })();
    if cleanup.is_err() {
        let message = result.err().unwrap_or_else(|| "技能变更已完成。".into());
        return Err(format!("{message} {retained}"));
    }
    result
}

#[derive(Clone, Serialize)]
pub struct Report {
    revision: String,
    #[serde(flatten)]
    status: Status,
}

// Retain the inspected bytes in Rust. The webview can only request an
// offered action on this snapshot, never supply a path or a receipt.
static LATEST: Mutex<Option<Report>> = Mutex::new(None);

async fn run(app: AppHandle, request: Option<(String, Action)>) -> Result<Report> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut latest = LATEST.try_lock().map_err(|_| BUSY)?;
        let home = Folder::open(app.path().home_dir().map_err(|e| e.to_string())?, None)?;
        let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
        let status = match request {
            Some((revision, action)) => {
                let expected = latest.take().filter(|item| item.revision == revision).ok_or(CHANGED)?;
                apply(&home, &resources, &expected.status, action)?
            }
            None => inspect(&home, &resources)?,
        };
        let report = Report { revision: Uuid::new_v4().to_string(), status };
        *latest = Some(report.clone());
        Ok(report)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn codex_status(app: AppHandle) -> Result<Report> {
    run(app, None).await
}

#[tauri::command]
pub async fn codex_apply(app: AppHandle, revision: String, action: Action) -> Result<Report> {
    run(app, Some((revision, action))).await
}
