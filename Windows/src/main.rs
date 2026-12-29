#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod files;
mod integration;
mod layout;
mod media;
mod pdf;
mod updates;

use tauri::{http, webview::NewWindowResponse, Manager, WebviewWindowBuilder};

// Match Explorer's one-process-per-document model. A new window owns its own
// file revision, draft lease, and native layout cache.
#[tauri::command]
fn new_window() -> Result<(), String> {
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    std::process::Command::new(executable)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("无法新建窗口。{e}"))
}

#[tauri::command]
fn external_link(href: String) -> Result<(), String> {
    let url = tauri::Url::parse(&href).map_err(|_| "链接格式有误")?;
    if !matches!(url.scheme(), "https" | "http" | "mailto") {
        return Err("仅支持网页和邮件链接".into());
    }
    open::that(url.as_str()).map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Updates::default())
        .manage(files::Files::default())
        .manage(layout::Layout::default())
        .manage(pdf::Exports::default())
        .register_asynchronous_uri_scheme_protocol("sunpig-asset", |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let result = if request.method() == http::Method::GET {
                    files::asset(&app.state::<files::Files>(), request.uri().path())
                        .map(|asset| media::for_display(asset, request.uri().query()))
                } else {
                    Err("只允许读取文稿资源".into())
                };
                let (status, mime, bytes) = match result {
                    Ok((mime, bytes)) => (200, mime, bytes),
                    Err(_) => (404, "text/plain".to_owned(), Vec::new()),
                };
                responder.respond(http::Response::builder()
                    .status(status)
                    .header("Access-Control-Allow-Origin", "http://tauri.localhost")
                    .header("Cache-Control", "no-store")
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Type", mime)
                    .body(bytes).expect("invalid resource response"));
            });
        })
        .setup(|app| {
            let config = &app.config().app.windows[0];
            WebviewWindowBuilder::from_config(app, config)?
                .on_navigation(|url| {
                    matches!((url.scheme(), url.host_str()),
                        ("tauri", Some("localhost")) | ("http", Some("tauri.localhost")))
                        && url.port().is_none()
                        && matches!(url.path(), "/" | "/index.html")
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            updates::start_uninstall, updates::check_update, updates::download_update,
            updates::update_progress, updates::cancel_update, updates::install_update,
            external_link, new_window, files::new_document, files::open_document, files::save_document,
            files::write_draft, files::clear_draft_record, files::discard_draft, files::list_drafts, files::recover_draft,
            files::import_image, files::local_files, files::open_project, files::list_project, files::open_project_window,
            files::choose_images, files::choose_attachments, files::choose_data, files::export_html,
            files::list_recent, files::clear_recent, files::export_project, files::import_attachment,
            files::save_preset, layout::solve_layout, pdf::export_pdf, pdf::cancel_pdf,
            media::list_fonts, media::check_glyphs, integration::codex_status, integration::codex_apply
        ])
        .run(tauri::generate_context!())
        .expect("SunPig Markdown 启动失败");
}
