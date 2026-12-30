use crate::files::{self, Files};
use lopdf::{text_string, Dictionary, Document, Object, ObjectId};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::{Arc, atomic::{AtomicU8, Ordering}};
use std::time::Duration;
use tauri::{async_runtime::spawn_blocking, AppHandle, State, WebviewWindow};
use tokio::sync::mpsc;
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{ICoreWebView2Environment6, ICoreWebView2_7},
    PrintToPdfCompletedHandler,
};
use windows::core::{Interface, HSTRING};

#[derive(Deserialize)]
pub struct Heading {
    title: String,
    level: u8,
    page: u32,
    destination: f32,
}

// A WebView2 print already in progress cannot be interrupted. Let it finish
// in private storage, then discard it unless this job wins the publish step.
const IDLE: u8 = 0;
const RENDERING: u8 = 1;
const CANCELED: u8 = 2;
const PUBLISHING: u8 = 3;
#[derive(Default)]
pub struct Exports(Arc<AtomicU8>);
struct Job(Arc<AtomicU8>);
impl Drop for Job {
    fn drop(&mut self) { self.0.store(IDLE, Ordering::Release); }
}

#[tauri::command]
pub fn cancel_pdf(exports: State<'_, Exports>) -> bool {
    exports.inner().0.compare_exchange(RENDERING, CANCELED, Ordering::AcqRel, Ordering::Acquire).is_ok()
}

// Create and release all COM interfaces on the WebView thread. The renderer
// must stay alive and keep the print DOM mounted until this callback arrives.
async fn render(window: WebviewWindow, path: PathBuf, width: f64, height: f64) -> Result<(), String> {
    let (tx, mut rx) = mpsc::unbounded_channel::<Result<(), String>>();
    window.with_webview(move |view| {
        let start = || -> windows::core::Result<()> {
            let completed = tx.clone();
            let handler = PrintToPdfCompletedHandler::create(Box::new(move |result, ok| {
                let reply = match result {
                    Ok(()) if ok => Ok(()),
                    Ok(()) => Err("WebView2 未生成 PDF，请尝试系统打印。".to_string()),
                    Err(error) => Err(format!("PDF 生成失败。{error}")),
                };
                let _ = completed.send(reply);
                Ok(())
            }));
            // Width and height already include the selected orientation.
            unsafe {
                let env: ICoreWebView2Environment6 = view.environment().cast()?;
                let browser: ICoreWebView2_7 = view.controller().CoreWebView2()?.cast()?;
                let settings = env.CreatePrintSettings()?;
                settings.SetScaleFactor(1.0)?;
                settings.SetPageWidth(width / 25.4)?;
                settings.SetPageHeight(height / 25.4)?;
                settings.SetMarginLeft(0.0)?;
                settings.SetMarginRight(0.0)?;
                settings.SetMarginTop(0.0)?;
                settings.SetMarginBottom(0.0)?;
                settings.SetShouldPrintBackgrounds(true)?;
                settings.SetShouldPrintHeaderAndFooter(false)?;
                let filename = HSTRING::from(path.as_os_str());
                browser.PrintToPdf(&filename, &settings, &handler)
            }
        };
        if let Err(error) = start() {
            let _ = tx.send(Err(format!("无法启动 WebView2 导出，请尝试系统打印。{error}")));
        }
    }).map_err(|e| e.to_string())?;
    tokio::time::timeout(Duration::from_secs(180), rx.recv()).await
        .map_err(|_| "PDF 导出超时，请缩小页码范围或使用系统打印。")?
        .ok_or("PDF 导出已中断。")?
}

fn page_labels(labels: &[String]) -> Dictionary {
    // Each selected run of decimal folios starts at the original page number.
    // Prefix-only entries retain Roman numerals and an unnumbered cover.
    let mut entries = Vec::<Object>::new();
    let mut previous = None;
    for (index, label) in labels.iter().enumerate() {
        let mut entry = Dictionary::new();
        if let Ok(number @ 1..) = label.parse::<u32>() {
            let continuous = previous == Some(number - 1);
            previous = Some(number);
            if continuous { continue; }
            entry.set("S", Object::Name(b"D".to_vec()));
            entry.set("St", i64::from(number));
        } else {
            previous = None;
            entry.set("P", text_string(label));
        }
        entries.push(Object::Integer(index as i64));
        entries.push(Object::Dictionary(entry));
    }
    let mut tree = Dictionary::new();
    tree.set("Nums", Object::Array(entries));
    tree
}

// FitH points at the actual heading, including when several share a page.
// Count every visible descendant so a reader can expand the whole outline.
fn outline(pdf: &mut Document, pages: &std::collections::BTreeMap<u32, ObjectId>,
           headings: Vec<Heading>) -> lopdf::Result<()> {
    if headings.is_empty() { return Ok(()); }
    let mut root = Dictionary::new();
    root.set("Type", Object::Name(b"Outlines".to_vec()));
    let root = pdf.add_object(root);
    let mut ancestors = vec![(0u8, root)];
    for heading in headings {
        let Some(&page) = pages.get(&heading.page) else { continue };
        if heading.level == 0 || heading.level > 6 || heading.title.trim().is_empty() { continue; }
        while ancestors.last().is_some_and(|(level, _)| *level >= heading.level) { ancestors.pop(); }
        let parent = ancestors.last().map_or(root, |pair| pair.1);
        let mut item = Dictionary::new();
        item.set("Title", text_string(&heading.title));
        item.set("Parent", parent);
        item.set("Dest", Object::Array(vec![Object::Reference(page),
            Object::Name(b"FitH".to_vec()), Object::Real(heading.destination.max(0.0))]));
        let id = pdf.new_object_id();
        let group = pdf.get_dictionary_mut(parent)?;
        let prev = group.get(b"Last").and_then(Object::as_reference).ok();
        group.set("Last", id);
        if let Some(previous) = prev {
            item.set("Prev", previous);
            pdf.get_dictionary_mut(previous)?.set("Next", id);
        } else {
            group.set("First", id);
        }
        pdf.set_object(id, item);
        for &(_, ancestor) in &ancestors {
            let dict = pdf.get_dictionary_mut(ancestor)?;
            let count = dict.get(b"Count").and_then(Object::as_i64).unwrap_or(0);
            dict.set("Count", count + 1);
        }
        ancestors.push((heading.level, id));
    }
    if pdf.get_dictionary(root)?.has(b"First") { pdf.catalog_mut()?.set("Outlines", root); }
    Ok(())
}

fn finish(path: &Path, labels: &[String], title: &str, author: &str, headings: Vec<Heading>, rotated: Vec<u32>)
    -> Result<Vec<u8>, String>
{
    let mut pdf = Document::load(path).map_err(|e| format!("无法读取打印结果。{e}"))?;
    let pages = pdf.get_pages();
    let count = labels.len();
    if pages.len() != count {
        return Err(format!("预览选中了 {count} 页，打印结果为 {} 页。请检查纸张大小或使用系统打印。", pages.len()));
    }
    for index in rotated {
        let page = pages.get(&index).ok_or("横向页码超出导出范围。")?;
        pdf.get_dictionary_mut(*page).map_err(|e| e.to_string())?.set("Rotate", 90_i64);
    }
    pdf.catalog_mut().map_err(|e| e.to_string())?.set("PageLabels", page_labels(labels));
    let mut info = Dictionary::new();
    info.set("Creator", text_string("SunPig Markdown"));
    if !title.trim().is_empty() { info.set("Title", text_string(title)); }
    if !author.trim().is_empty() { info.set("Author", text_string(author)); }
    let metadata = pdf.add_object(info);
    pdf.trailer.set("Info", metadata);
    outline(&mut pdf, &pages, headings).map_err(|e| e.to_string())?;
    pdf.prune_objects();
    let mut bytes = Vec::new();
    pdf.save_to(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}

#[tauri::command]
pub async fn export_pdf(
    window: WebviewWindow, app: AppHandle, files: State<'_, Files>, exports: State<'_, Exports>, name: String,
    width_mm: f64, height_mm: f64, page_count: usize, rotated: Vec<u32>, remember: bool,
    title: String, author: String, bookmarks: Vec<Heading>, page_labels: Vec<String>,
) -> Result<bool, String> {
    if page_count == 0 || page_labels.len() != page_count ||
        ![width_mm, height_mm].iter().all(|n| (10.0..=2000.0).contains(n)) {
        return Err("请检查纸张大小和导出页码。".into());
    }
    exports.inner().0.compare_exchange(IDLE, RENDERING, Ordering::AcqRel, Ordering::Acquire)
        .map_err(|_| "已有 PDF 正在导出。")?;
    let job = Job(exports.inner().0.clone());
    let files = files.inner().clone();
    let directory = files::export_folder(&app, &files, remember);
    let selected = spawn_blocking(move || {
        let stem = Path::new(&name).file_stem().and_then(|s| s.to_str()).unwrap_or("未命名");
        let mut dialog = rfd::FileDialog::new().set_title("导出 PDF")
            .add_filter("PDF", &["pdf"]).set_file_name(format!("{stem}.pdf"));
        if let Some(dir) = directory { dialog = dialog.set_directory(dir); }
        dialog.save_file()
    }).await.map_err(|e| e.to_string())?;
    let Some(selected) = selected else { return Ok(false) };
    if job.0.load(Ordering::Acquire) == CANCELED { return Ok(false); }
    let target = files::ExportTarget::prepare(&files, files::destination(selected, &["pdf"])?)?;
    // Never point PrintToPdf at the user's original. Only publish a complete
    // PDF whose page count matches the exact selection shown in the preview.
    let temp = tempfile::tempdir().map_err(|e| e.to_string())?;
    let path = temp.path().join("print.pdf");
    render(window, path.clone(), width_mm, height_mm).await?;
    spawn_blocking(move || {
        let _temp = temp;
        if job.0.load(Ordering::Acquire) == CANCELED { return Ok(false); }
        let bytes = finish(&path, &page_labels, &title, &author, bookmarks, rotated)?;
        if job.0.compare_exchange(RENDERING, PUBLISHING, Ordering::AcqRel, Ordering::Acquire).is_err() {
            return Ok(false);
        }
        let target = target.publish(&bytes)?;
        files::remember_export(&app, &target, remember);
        Ok(true)
    }).await.map_err(|e| e.to_string())?
}
