use fontdb::{Database, Family, Query};
use image::{codecs::jpeg::JpegEncoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, io::Cursor, sync::{Mutex, OnceLock}};
use tauri::async_runtime::spawn_blocking;

static DECODE: Mutex<()> = Mutex::new(());

fn bitmap(bytes: &[u8]) -> Result<DynamicImage, String> {
    let mut decoder = ImageReader::new(Cursor::new(bytes)).with_guessed_format()
        .map_err(|e| e.to_string())?.into_decoder().map_err(|e| e.to_string())?;
    let (w, h) = decoder.dimensions();
    if w == 0 || h == 0 || w > 48_000_000 / h || decoder.total_bytes() > 256 * 1024 * 1024 {
        return Err("图片尺寸过大。".into());
    }
    let orientation = decoder.orientation().map_err(|e| e.to_string())?;
    let mut img = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    img.apply_orientation(orientation);
    Ok(img)
}

fn png(image: &DynamicImage) -> Result<Vec<u8>, String> {
    let mut out = Cursor::new(Vec::new());
    image.write_to(&mut out, ImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(out.into_inner())
}

pub(crate) fn tiff_png(data: &[u8]) -> Result<Vec<u8>, String> {
    let _permit = DECODE.lock().map_err(|_| "图片转换暂不可用。")?;
    png(&bitmap(data)?)
}

// WebView2 may lack a HEIC decoder even on machines with the Windows HEIF
// extension. Use WIC only for display, keeping the original for Save As.
fn heic(bytes: &[u8]) -> Option<DynamicImage> {
    use windows::Win32::{
        Foundation::RPC_E_CHANGED_MODE,
        Graphics::Imaging::{
            CLSID_WICImagingFactory, GUID_WICPixelFormat32bppRGBA, IWICImagingFactory,
            WICConvertBitmapSource, WICDecodeMetadataCacheOnDemand,
        },
        System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED},
    };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) { unsafe { CoUninitialize() } }
    }
    // This synchronous function runs on the asset worker. The borrowed input
    // stays alive until the stream, frame and factory have all been dropped.
    unsafe {
        let init = CoInitializeEx(None, COINIT_MULTITHREADED);
        if init.is_err() && init != RPC_E_CHANGED_MODE { return None; }
        let _apartment = init.is_ok().then(|| Apartment);
        let factory: IWICImagingFactory = CoCreateInstance(
            &CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER
        ).ok()?;
        let stream = factory.CreateStream().ok()?;
        stream.InitializeFromMemory(bytes).ok()?;
        let decoder = factory.CreateDecoderFromStream(
            &stream, std::ptr::null(), WICDecodeMetadataCacheOnDemand
        ).ok()?;
        let frame = decoder.GetFrame(0).ok()?;
        let (mut width, mut height) = (0, 0);
        frame.GetSize(&mut width, &mut height).ok()?;
        if width == 0 || height == 0 || width > 48_000_000 / height { return None; }
        let source = WICConvertBitmapSource(&GUID_WICPixelFormat32bppRGBA, &frame).ok()?;
        let mut pixels = vec![0u8; (width * height * 4) as usize];
        source.CopyPixels(std::ptr::null(), width * 4, &mut pixels).ok()?;
        image::RgbaImage::from_raw(width, height, pixels).map(DynamicImage::ImageRgba8)
    }
}

fn smaller(bytes: &[u8], width: u32, mime: &str) -> Option<(String, Vec<u8>)> {
    let _permit = DECODE.lock().ok()?;
    let image = bitmap(bytes).ok()?;
    if width >= image.width() { return None; }
    let resized = image.resize(width, image.height(), image::imageops::FilterType::Lanczos3);
    let (kind, output) = if mime == "image/png" || resized.has_alpha() {
        ("image/png", png(&resized).ok()?)
    } else {
        let mut jpeg = Vec::new();
        JpegEncoder::new_with_quality(&mut jpeg, 86).encode_image(&resized.to_rgb8()).ok()?;
        ("image/jpeg", jpeg)
    };
    (output.len() < bytes.len()).then(|| (kind.to_owned(), output))
}

// Only print requests opt into downsampling. Failed conversions fall back to
// the source, so a missing optional decoder cannot affect the Markdown.
pub fn for_display(asset: (String, Vec<u8>), query: Option<&str>) -> (String, Vec<u8>) {
    let requested = query.and_then(|s| s.strip_prefix("printWidth=")).and_then(|s| s.parse::<u32>().ok())
        .filter(|width| (1..=16_384).contains(width));
    if asset.0 == "image/heic" {
        if let Ok(_permit) = DECODE.lock() {
            if let Some(mut bitmap) = heic(&asset.1) {
                if let Some(width) = requested.filter(|&w| w < bitmap.width()) {
                    bitmap = bitmap.resize(width, bitmap.height(), image::imageops::FilterType::Lanczos3);
                }
                if let Ok(output) = png(&bitmap) { return ("image/png".to_owned(), output); }
            }
        }
    } else if matches!(asset.0.as_str(), "image/png" | "image/jpeg" | "image/webp") {
        if let Some(width) = requested {
            if let Some(smaller) = smaller(&asset.1, width, &asset.0) { return smaller; }
        }
    }
    asset
}

fn fonts() -> &'static Database {
    static FONTS: OnceLock<Database> = OnceLock::new();
    FONTS.get_or_init(|| {
        let mut db = Database::new();
        db.load_system_fonts();
        db
    })
}

#[tauri::command]
pub async fn list_fonts() -> Result<BTreeSet<String>, String> {
    spawn_blocking(|| fonts().faces()
        .flat_map(|face| face.families.iter().map(|(name, _)| name.clone()))
        .collect::<BTreeSet<_>>()
    ).await.map_err(|e| e.to_string())
}

#[derive(Deserialize)]
pub struct Sample { line: usize, text: String }
#[derive(Serialize)]
pub struct Issue { line: usize, message: String }

fn cjk(c: char) -> bool {
    matches!(c as u32, 0x2e80..=0x9fff | 0xf900..=0xfaff | 0x20000..=0x323af | 0xff01..=0xff60)
}

fn visible(c: char) -> bool {
    !c.is_whitespace() && !c.is_control() && !matches!(c as u32,
        0xad | 0x200b..=0x200f | 0x202a..=0x202e | 0x2060..=0x206f |
        0xfe00..=0xfe0f | 0xfeff | 0xe0100..=0xe01ef)
}

fn preferred(db: &Database, family: &str) -> Option<fontdb::ID> {
    if family.is_empty() { return None; }
    let canonical = db.faces().flat_map(|face| &face.families)
        .find(|(name, _)| name.eq_ignore_ascii_case(family))?;
    let names = [Family::Name(&canonical.0)];
    db.query(&Query { families: &names, ..Query::default() })
}

// Cmap coverage predicts likely substitutions. WebView2 chooses the final
// shaping and fallback font, so don't promise that a specific face was used.
fn coverage(samples: Vec<Sample>, chinese: String, english: String, academic: bool) -> Vec<Issue> {
    let db = fonts();
    let mut result = Vec::new();
    let mut unchecked = Vec::new();
    let all: Vec<_> = samples.iter().flat_map(|s| s.text.chars().map(move |c| (s.line.max(1), c)))
        .take(32_768).filter(|&(_, c)| visible(c)).collect();
    for (asian, name, default) in [
        (true, chinese, if academic { "SimSun" } else { "Microsoft YaHei" }),
        (false, english, if academic { "Times New Roman" } else { "Segoe UI" }),
    ] {
        let mut chars: Vec<_> = all.iter().copied().filter(|&(_, c)| cjk(c) == asian).collect();
        let chosen = preferred(db, &name);
        if chosen.is_none() && !name.is_empty() {
            result.push(Issue { line: chars.first().map_or(1, |x| x.0),
                message: format!("未安装「{name}」，将使用本机替代字体。") });
        }
        if let Some(id) = chosen.or_else(|| preferred(db, default)) {
            db.with_face_data(id, |bytes, index| {
                if let Ok(face) = ttf_parser::Face::parse(bytes, index) {
                    chars.retain(|&(_, c)| face.glyph_index(c).is_none());
                    if let (Some(_), Some(&(line, c))) = (chosen, chars.first()) {
                        result.push(Issue { line, message: format!("「{name}」缺少「{c}」等字符，可能使用替代字体。") });
                    }
                }
            });
        }
        unchecked.extend(chars);
    }
    for face in db.faces() {
        if unchecked.is_empty() { break; }
        db.with_face_data(face.id, |bytes, index| {
            if let Ok(font) = ttf_parser::Face::parse(bytes, index) {
                unchecked.retain(|&(_, c)| font.glyph_index(c).is_none());
            }
        });
    }
    for (line, c) in unchecked.into_iter().take(8 - result.len()) {
        result.push(Issue { line, message: format!("本机字体中未找到「{c}」（U+{:04X}），请检查预览。", c as u32) });
    }
    result
}

#[tauri::command]
pub async fn check_glyphs(samples: Vec<Sample>, chinese: String, english: String, academic: bool)
    -> Result<Vec<Issue>, String>
{
    spawn_blocking(move || coverage(samples, chinese, english, academic))
        .await.map_err(|e| e.to_string())
}
