use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::Serialize;
use std::{
    ffi::OsString,
    os::windows::{ffi::OsStringExt, io::{FromRawHandle, OwnedHandle}},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use tokio::sync::Notify;

type Result<T> = std::result::Result<T, String>;
const TARGET: &str = "windows-x86_64";
const LIMIT: u64 = 128 * 1024 * 1024;
const RESUME: &str = "--sunpig-resume=";
const BUSY: &str = "另一个更新操作正在进行，请稍后重试。";
const CHECK: &str = "暂时无法取得更新信息，请检查网络或稍后重试。";
const TRUST: &str = "更新包的签名或版本校验失败，已停止安装。请重新检查更新。";
const SIZE: &str = "更新包大小异常，请重新检查更新。";
const RETRY: &str = "请先检查更新并下载适用版本。";

fn package_size(update: &Update) -> Option<u64> {
    update.raw_json["platforms"][TARGET]["size"].as_u64()
}

fn release_code(update: &Update) -> Option<&str> {
    // Early manifests only identified the public version in the asset name.
    update.raw_json["releaseCode"].as_str().or_else(|| {
        update.download_url.path_segments()?.next_back()?.strip_prefix("SunPig-Markdown-")?
            .split_once('-').map(|pair| pair.0)
    })
}

#[derive(Default, Clone, Copy, Serialize)]
pub struct Progress {
    received: u64,
    total: Option<u64>,
}

#[derive(Default)]
struct Session {
    busy: bool,
    candidate: Option<Update>,
    package: Option<Arc<Vec<u8>>>,
    transfer: Option<Arc<Notify>>,
    progress: Progress,
}

#[derive(Default)]
pub struct Updates(Mutex<Session>);

impl Updates {
    fn lock(&self) -> MutexGuard<'_, Session> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn begin(&self) -> Result<Operation<'_>> {
        let mut state = self.lock();
        if state.busy { return Err(BUSY.into()); }
        state.busy = true;
        Ok(Operation(self))
    }
}

struct Operation<'a>(&'a Updates);

impl Drop for Operation<'_> {
    fn drop(&mut self) {
        let mut state = self.0.lock();
        state.busy = false;
        state.transfer = None;
    }
}

// Only the compiled configuration may opt into an isolated loopback test feed.
fn allowed(app: &AppHandle, update: &Update) -> bool {
    let url = &update.download_url;
    let config = &app.config().plugins.0["updater"];
    let local = config["endpoints"][0].as_str()
        .and_then(|s| tauri::Url::parse(s).ok())
        .is_some_and(|feed| feed.host_str() == Some("127.0.0.1") && feed.origin() == url.origin());
    if update.signature.is_empty() { return false; }
    if local { return url.path().ends_with("-setup.exe"); }
    // A public release must identify this Windows build in both its tag and asset.
    let Some(code) = release_code(update) else { return false; };
    if code.len() != 6 || !code.is_ascii()
        || !code[..2].bytes().all(|c| c.is_ascii_digit())
        || !code.as_bytes()[2].is_ascii_uppercase()
        || !code[3..].bytes().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_lowercase()) {
        return false;
    }
    let label = match update.raw_json["revision"].as_u64() {
        Some(0) | None => code.to_owned(),
        Some(n) => format!("{code}-r{n}"),
    };
    let root = "https://github.com/HighsunYvY/SunPig-Markdown/releases/download";
    url.as_str() == format!("{root}/windows-{label}/SunPig-Markdown-{label}-windows-x64-setup.exe")
}

#[tauri::command]
pub async fn check_update(app: AppHandle, state: State<'_, Updates>, automatic: bool)
    -> Result<Option<serde_json::Value>>
{
    let _operation = state.begin()?;
    {
        let mut s = state.lock();
        if s.package.is_some() { return Err("更新已就绪，请选择保存并重启。".into()); }
        s.candidate = None;
    }
    let updater = app.updater_builder().target(TARGET)
        .configure_client(|client| client.connect_timeout(Duration::from_secs(12))
            .read_timeout(Duration::from_secs(45)))
        .build().map_err(|_| CHECK)?;
    let seconds = if automatic { 18 } else { 30 };
    let Some(update) = tokio::time::timeout(Duration::from_secs(seconds), updater.check())
        .await.map_err(|_| CHECK)?.map_err(|_| CHECK)? else { return Ok(None); };
    if !allowed(&app, &update) { return Err("更新地址或签名无效，已停止下载。".into()); }
    let size = package_size(&update);
    if size.is_some_and(|n| n == 0 || n > LIMIT) { return Err(SIZE.into()); }
    let release = serde_json::json!({
        "version": update.version, "code": release_code(&update), "notes": update.body.as_deref().unwrap_or_default(),
        "revision": update.raw_json["revision"].as_u64().unwrap_or(0),
        "date": update.raw_json["pub_date"].as_str(), "size": size
    });
    state.lock().candidate = Some(update);
    Ok(Some(release))
}

fn transfer_error(error: Error) -> String {
    match error {
        Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) |
        Error::SignedVersionMismatch { .. } | Error::MissingSignedVersion => TRUST,
        _ => "更新包下载中断，请检查网络后重新下载。",
    }.into()
}

#[tauri::command]
pub async fn download_update(state: State<'_, Updates>) -> Result<()> {
    let _operation = state.begin()?;
    let cancel = Arc::new(Notify::new());
    let update = {
        let mut s = state.lock();
        let update = s.candidate.clone().ok_or(RETRY)?;
        s.progress = Progress { received: 0, total: package_size(&update) };
        s.transfer = Some(cancel.clone());
        s.package = None;
        update
    };
    let max = Notify::new();
    let download = update.download(|n, length| {
        let p = &mut state.lock().progress;
        p.received += n as u64;
        if p.total.is_none() { p.total = length; }
        if p.received > LIMIT || length.is_some_and(|len| len > LIMIT) { max.notify_one(); }
    }, || {});
    let bytes = tokio::select! {
        biased;
        _ = cancel.notified() => return Err("已取消下载。".into()),
        _ = max.notified() => return Err(SIZE.into()),
        data = download => data.map_err(transfer_error)?,
    };
    let mut s = state.lock();
    if bytes.len() as u64 > LIMIT || s.progress.total.is_some_and(|n| n != bytes.len() as u64) {
        return Err(SIZE.into());
    }
    if !bytes.starts_with(b"MZ") {
        return Err("更新包格式无效，请重新下载安装程序。".into());
    }
    s.package = Some(Arc::new(bytes));
    Ok(())
}

#[tauri::command]
pub fn update_progress(state: State<'_, Updates>) -> Progress { state.lock().progress }

#[tauri::command]
pub fn cancel_update(state: State<'_, Updates>) {
    let mut s = state.lock();
    if let Some(cancel) = &s.transfer {
        cancel.notify_one();
    } else if !s.busy {
        // A late cancel may arrive after signature verification has finished.
        s.package = None;
    }
}

// Only windows launched from this installation need to close.
fn check_windows() -> Result<()> {
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        System::{Diagnostics::ToolHelp::*, Threading::*},
    };
    let failure = "无法确认其他窗口是否已经关闭，请稍后重试。";
    let exe = std::env::current_exe().map_err(|_| failure)?;
    let mut buf = vec![0u16; 32768];
    unsafe {
        let list = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if list == INVALID_HANDLE_VALUE { return Err(failure.into()); }
        let _list = OwnedHandle::from_raw_handle(list);
        let mut entry = PROCESSENTRY32W::default();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(list, &mut entry) == 0 { return Err(failure.into()); }
        loop {
            let count = entry.szExeFile.iter().position(|&x| x == 0).unwrap_or(entry.szExeFile.len());
            if entry.th32ProcessID != std::process::id() &&
                exe.file_name().is_some_and(|name| name.eq_ignore_ascii_case(&OsString::from_wide(&entry.szExeFile[..count]))) {
                let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32ProcessID);
                if !handle.is_null() {
                    let _handle = OwnedHandle::from_raw_handle(handle);
                    let mut len = buf.len() as u32;
                    if QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len) != 0 &&
                        exe.as_os_str().eq_ignore_ascii_case(&OsString::from_wide(&buf[..len as usize])) {
                        return Err("同一版本还有其他窗口，请保存并关闭这些窗口后重试。".into());
                    }
                }
            }
            if Process32NextW(list, &mut entry) == 0 { break; }
        }
    }
    Ok(())
}

// The registry confirms ownership of this installation. Never execute its
// command string or accept a path or switches from the webview.
fn registered_uninstaller() -> Result<PathBuf> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    const MISSING: &str = "找不到此安装目录对应的卸载程序，请先修复安装。";
    let exe = std::env::current_exe().map_err(|_| MISSING)?;
    let path = exe.with_file_name("uninstall.exe");
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Uninstall\SunPig Markdown")
        .map_err(|_| MISSING)?;
    let command: String = key.get_value("UninstallString").map_err(|_| MISSING)?;
    let binary: String = key.get_value("MainBinaryName").map_err(|_| MISSING)?;
    if !binary.eq_ignore_ascii_case("sunpig-markdown.exe") ||
        !exe.file_name().is_some_and(|name| name.eq_ignore_ascii_case(std::ffi::OsStr::new(&binary))) ||
        !command.eq_ignore_ascii_case(&format!("\"{}\"", path.display())) {
        return Err(MISSING.into());
    }
    Ok(path)
}

#[tauri::command]
pub fn start_uninstall(app: AppHandle, state: State<'_, Updates>) -> Result<()> {
    let _operation = state.begin()?;
    check_windows()?;
    let path = registered_uninstaller()?;
    let _guard = crate::files::checked_skill(&path, false)?;
    std::process::Command::new(&path)
        .current_dir(std::env::temp_dir())
        .spawn().map_err(|e| format!("无法打开卸载向导。{e}"))?;
    app.exit(0);
    Ok(())
}

// Pass only the current saved path, never stale startup arguments. Encoding
// keeps spaces, Unicode and switch-like substrings out of NSIS option parsing.
pub(crate) fn startup_path(arg: OsString) -> Option<PathBuf> {
    if let Some(encoded) = arg.to_str().and_then(|s| s.strip_prefix(RESUME)) {
        let text = String::from_utf8(URL_SAFE_NO_PAD.decode(encoded).ok()?).ok()?;
        return Some(PathBuf::from(text));
    }
    Some(PathBuf::from(arg))
}

fn install(app: &AppHandle, update: Update, bytes: &[u8], path: Option<&Path>) -> Result<()> {
    check_windows()?;
    let mut builder = app.updater_builder().target(TARGET)
        .restart_after_install(false).installer_arg("/R");
    if let Some(path) = path {
        let token = URL_SAFE_NO_PAD.encode(path.to_str().ok_or("文稿路径无效。")?);
        if token.len() > 900 {
            return Err("文稿路径过长。文稿已保存，请在空白窗口中更新。".into());
        }
        builder = builder.installer_arg("/ARGS").installer_arg(format!("{RESUME}{token}"));
    }
    let installer = builder.build().and_then(|u| u.restore_update(update.raw_json))
        .map_err(|_| RETRY)?.ok_or(RETRY)?;
    installer.install(bytes).map_err(|e| format!("启动安装程序失败。{e}"))
}

#[tauri::command]
pub async fn install_update(app: AppHandle, files: State<'_, crate::files::Files>,
    state: State<'_, Updates>, reopen: Option<PathBuf>) -> Result<()> {
    let _operation = state.begin()?;
    files.check_reopen(reopen.as_deref())?;
    let (update, bytes) = {
        let s = state.lock();
        (s.candidate.clone().ok_or(RETRY)?, s.package.clone().ok_or(RETRY)?)
    };
    tauri::async_runtime::spawn_blocking(move || install(&app, update, &bytes, reopen.as_deref()))
        .await.map_err(|_| "无法启动更新，请重试。")?
}
