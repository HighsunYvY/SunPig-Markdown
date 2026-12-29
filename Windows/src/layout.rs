use serde::Deserialize;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub struct Layout(Arc<Mutex<Option<Worker>>>);

struct Worker {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

// JSON strings and token metadata can exceed the original 64 MiB document.
const MAX_REQUEST: usize = 128 * 1024 * 1024;
const MAX_REPLY: usize = 128 * 1024 * 1024;

#[derive(Deserialize)]
struct Reply {
    result: Option<String>,
    error: Option<String>,
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn read_reply(reader: &mut impl BufRead) -> io::Result<Reply> {
    if reader.fill_buf()?.first() == Some(&b'{') {
        // A precompiled v1 worker ignores the flag and writes JSON lines.
        // Reject a partial line instead of leaving half a reply in the pipe.
        let mut line = Vec::new();
        reader.take(MAX_REPLY as u64 + 1).read_until(b'\n', &mut line)?;
        if line.last() != Some(&b'\n') {
            return Err(invalid("旧版核心响应不完整或超过 128 MiB，请更新 Windows 核心。"));
        }
        let reply: Reply = serde_json::from_slice(&line)
            .map_err(|_| invalid("Windows 核心返回的数据格式有误。"))?;
        if reply.result.is_none() && reply.error.is_none() {
            return Err(invalid("当前核心只支持旧版分页接口，请更新 SunPigLayout.exe。"));
        }
        return Ok(reply);
    }

    let mut header = [0_u8; 8];
    reader.read_exact(&mut header)?;
    if &header[..3] != b"SP2" || header[3] > 1 {
        return Err(invalid("Windows 核心通信版本不兼容，请使用配套的 SunPigLayout.exe。"));
    }
    let size = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if size > MAX_REPLY {
        return Err(invalid("Windows 核心返回的数据超过 128 MiB。"));
    }
    let mut body = vec![0; size];
    reader.read_exact(&mut body)?;
    let text = String::from_utf8(body).map_err(|_| invalid("Windows 核心返回的文字编码有误。"))?;
    Ok(if header[3] == 0 {
        Reply { result: Some(text), error: None }
    } else {
        Reply { result: None, error: Some(text) }
    })
}

impl Worker {
    fn start(app: &AppHandle) -> Result<Self, String> {
        let root = app.path().resource_dir().map_err(|e| e.to_string())?.join("layout");
        let mut command = Command::new(root.join("SunPigLayout.exe"));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = command.current_dir(root).arg("--framed-v2")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
            .spawn().map_err(|e| format!("无法启动 SunPigLayout.exe，请检查 layout 目录中的程序和运行库。{e}"))?;
        let input = child.stdin.take().ok_or("文稿核心缺少输入通道。")?;
        let output = BufReader::new(child.stdout.take().ok_or("文稿核心缺少输出通道。")?);
        Ok(Self { child, input, output })
    }

    fn solve(&mut self, payload: &str) -> io::Result<Reply> {
        self.input.write_all(payload.as_bytes())?;
        self.input.write_all(b"\n")?;
        self.input.flush()?;
        read_reply(&mut self.output)
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[tauri::command]
pub async fn solve_layout(app: AppHandle, state: State<'_, Layout>, payload: String) -> Result<String, String> {
    if payload.len() > MAX_REQUEST || payload.contains(['\r', '\n']) {
        return Err("文稿请求超过 128 MiB 或格式有误。".into());
    }
    let shared = state.inner().0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut slot = shared.lock().map_err(|_| "文稿核心不可用。".to_string())?;
        if slot.is_none() {
            *slot = Some(Worker::start(&app)?);
        }
        let worker = slot.as_mut().ok_or("无法连接文稿核心。")?;
        match worker.solve(&payload) {
            Ok(plan) => match plan.error {
                Some(error) => Err(error),
                None => plan.result.ok_or_else(|| "文稿核心未返回计算结果。".to_string()),
            },
            Err(error) => {
                *slot = None;
                if error.kind() == io::ErrorKind::InvalidData {
                    Err(error.to_string())
                } else {
                    Err(format!("文稿核心连接中断，请重试当前操作。{error}"))
                }
            }
        }
    }).await.map_err(|e| e.to_string())?
}
