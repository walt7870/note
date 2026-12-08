//! 图片处理：去掉定位信息、HEIC/AVIF 转 JPEG、生成缩略图与预览图。
//!
//! 解码不可信图片放在子进程里做（`note-server media-process <mime> <目录>`）：发布版 `panic = "abort"`，
//! 解码器出问题或内存超限只会结束子进程，服务本身不受影响。父进程同一时间只跑一个子进程。
//!
//! 产物（都写在任务目录里）：
//! - `served`：对外显示的图。JPEG/PNG/WebP 去掉 EXIF 里的 GPS 和 XMP 后的原图；HEIC/AVIF 转成的 JPEG；GIF/BMP 原样。
//! - `thumb.jpg`：缩略图，短边 360（长边不超过 1080），按 EXIF 方向转正。
//! - `preview.jpg`：预览图，长边 1600；原图不比它大多少时不生成。
//!
//! 去定位只改元数据字节，不重新编码原图，画质不变。

use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use image::{DynamicImage, ImageDecoder, ImageReader, Limits};
use serde_json::{Value, json};

/// 解码像素上限（约 5000 万像素，相当于 8K×6K）。超出只去定位、保存，不生成缩略图。
pub const MAX_PIXELS: u64 = 50_000_000;
pub const THUMB_SHORT: u32 = 360;
pub const THUMB_LONG_MAX: u32 = 1080;
pub const PREVIEW_LONG: u32 = 1600;
const JPEG_QUALITY: u8 = 82;

// ───────────────────────────── 元数据：去掉 GPS 与 XMP ─────────────────────────────

fn rd16(t: &[u8], at: usize, le: bool) -> Option<u16> {
    let b = t.get(at..at.checked_add(2)?)?;
    Some(if le {
        u16::from_le_bytes([b[0], b[1]])
    } else {
        u16::from_be_bytes([b[0], b[1]])
    })
}

fn rd32(t: &[u8], at: usize, le: bool) -> Option<u32> {
    let b = t.get(at..at.checked_add(4)?)?;
    Some(if le {
        u32::from_le_bytes([b[0], b[1], b[2], b[3]])
    } else {
        u32::from_be_bytes([b[0], b[1], b[2], b[3]])
    })
}

fn type_size(t: u16) -> Option<usize> {
    Some(match t {
        1 | 2 | 6 | 7 => 1,
        3 | 8 => 2,
        4 | 9 | 11 => 4,
        5 | 10 | 12 => 8,
        _ => return None,
    })
}

/// 改写 TIFF 结构的 EXIF：清空 GPS 子目录（条目和它们指向的数据都置零，条目数改为 0）；
/// `reset_orientation` 时把方向改成 1（像素已被转正的图，例如 HEIC 转出的 JPEG）。
/// 结构不对返回 None，调用方应整段丢弃 EXIF。
pub fn edit_tiff(t: &mut [u8], reset_orientation: bool) -> Option<()> {
    let le = match t.get(0..2) {
        Some(b"II") => true,
        Some(b"MM") => false,
        _ => return None,
    };
    let ifd0 = rd32(t, 4, le)? as usize;
    let n = rd16(t, ifd0, le)? as usize;
    let mut gps = None;
    for i in 0..n {
        let e = ifd0 + 2 + 12 * i;
        let tag = rd16(t, e, le)?;
        if tag == 0x8825 {
            gps = Some(rd32(t, e + 8, le)? as usize);
        } else if tag == 0x0112 && reset_orientation {
            let v = if le {
                1u16.to_le_bytes()
            } else {
                1u16.to_be_bytes()
            };
            t.get_mut(e + 8..e + 10)?.copy_from_slice(&v);
        }
    }
    let Some(g) = gps else { return Some(()) };
    let m = rd16(t, g, le)? as usize;
    for j in 0..m {
        let e = g + 2 + 12 * j;
        let ty = rd16(t, e + 2, le)?;
        let count = rd32(t, e + 4, le)? as usize;
        let size = type_size(ty)?.checked_mul(count)?;
        if size > 4 {
            let off = rd32(t, e + 8, le)? as usize;
            t.get_mut(off..off.checked_add(size)?)?.fill(0);
        }
    }
    // 条目区和「下一个目录」指针一起清零：条目数为 0，下一个目录为 0
    let end = g + 2 + 12 * m + 4;
    t.get_mut(g..end)?.fill(0);
    Some(())
}

const XMP_NS: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";
const XMP_EXT_NS: &[u8] = b"http://ns.adobe.com/xmp/extension/\0";

fn strip_jpeg(b: &[u8], reset_orientation: bool) -> Result<Vec<u8>, String> {
    let bad = || "JPEG 结构无法解析".to_string();
    if b.get(0..2) != Some(&[0xff, 0xd8]) {
        return Err(bad());
    }
    let mut out = Vec::with_capacity(b.len());
    out.extend_from_slice(&b[..2]);
    let mut i = 2;
    loop {
        if b.get(i) != Some(&0xff) {
            return Err(bad());
        }
        while b.get(i) == Some(&0xff) {
            i += 1;
        }
        let marker = *b.get(i).ok_or_else(bad)?;
        i += 1;
        match marker {
            0xd9 => {
                out.extend_from_slice(&[0xff, 0xd9]);
                return Ok(out);
            }
            0x01 | 0xd0..=0xd7 => {
                out.extend_from_slice(&[0xff, marker]);
                continue;
            }
            _ => {}
        }
        let len = rd16(b, i, false).ok_or_else(bad)? as usize;
        if len < 2 {
            return Err(bad());
        }
        let end = i
            .checked_add(len)
            .filter(|&e| e <= b.len())
            .ok_or_else(bad)?;
        if marker == 0xda {
            // 扫描数据开始：其后原样保留
            out.extend_from_slice(&[0xff, 0xda]);
            out.extend_from_slice(&b[i..]);
            return Ok(out);
        }
        let data = &b[i + 2..end];
        let mut keep = true;
        let mut seg = None;
        if marker == 0xe1 {
            if data.starts_with(b"Exif\0\0") {
                let mut d = data.to_vec();
                if edit_tiff(&mut d[6..], reset_orientation).is_some() {
                    seg = Some(d);
                } else {
                    keep = false;
                }
            } else if data.starts_with(XMP_NS) || data.starts_with(XMP_EXT_NS) {
                keep = false;
            }
        }
        if keep {
            out.extend_from_slice(&[0xff, marker]);
            out.extend_from_slice(&b[i..i + 2]);
            out.extend_from_slice(seg.as_deref().unwrap_or(data));
        }
        i = end;
    }
}

fn crc32(parts: &[&[u8]]) -> u32 {
    let mut c = 0xffff_ffffu32;
    for p in parts {
        for &byte in *p {
            c ^= byte as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 {
                    0xedb8_8320 ^ (c >> 1)
                } else {
                    c >> 1
                };
            }
        }
    }
    !c
}

fn strip_png(b: &[u8]) -> Result<Vec<u8>, String> {
    let bad = || "PNG 结构无法解析".to_string();
    const SIG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    if b.get(0..8) != Some(SIG) {
        return Err(bad());
    }
    let mut out = Vec::with_capacity(b.len());
    out.extend_from_slice(SIG);
    let mut i = 8;
    while i < b.len() {
        let len = rd32(b, i, false).ok_or_else(bad)? as usize;
        let ty: [u8; 4] = b.get(i + 4..i + 8).ok_or_else(bad)?.try_into().unwrap();
        let data_end = (i + 8).checked_add(len).ok_or_else(bad)?;
        let end = data_end
            .checked_add(4)
            .filter(|&e| e <= b.len())
            .ok_or_else(bad)?;
        let data = &b[i + 8..data_end];
        let keyword = || data.split(|&x| x == 0).next().unwrap_or(&[]);
        let mut keep = true;
        let mut replaced = None;
        match &ty {
            b"eXIf" => {
                let mut d = data.to_vec();
                if edit_tiff(&mut d, false).is_some() {
                    replaced = Some(d);
                } else {
                    keep = false;
                }
            }
            b"tEXt" | b"zTXt" | b"iTXt" => {
                let k = keyword();
                if k == b"XML:com.adobe.xmp" || k.starts_with(b"Raw profile type") {
                    keep = false;
                }
            }
            _ => {}
        }
        if keep {
            match replaced {
                Some(d) => {
                    out.extend_from_slice(&(d.len() as u32).to_be_bytes());
                    out.extend_from_slice(&ty);
                    out.extend_from_slice(&d);
                    out.extend_from_slice(&crc32(&[&ty, &d]).to_be_bytes());
                }
                None => out.extend_from_slice(&b[i..end]),
            }
        }
        i = end;
        if &ty == b"IEND" {
            break;
        }
    }
    Ok(out)
}

fn strip_webp(b: &[u8]) -> Result<Vec<u8>, String> {
    let bad = || "WebP 结构无法解析".to_string();
    if b.get(0..4) != Some(b"RIFF") || b.get(8..12) != Some(b"WEBP") {
        return Err(bad());
    }
    let riff_end = (rd32(b, 4, true).ok_or_else(bad)? as usize + 8).min(b.len());
    let mut chunks: Vec<([u8; 4], Vec<u8>)> = Vec::new();
    let (mut drop_xmp, mut drop_exif) = (false, false);
    let mut i = 12;
    while i + 8 <= riff_end {
        let id: [u8; 4] = b[i..i + 4].try_into().unwrap();
        let size = rd32(b, i + 4, true).ok_or_else(bad)? as usize;
        let end = (i + 8)
            .checked_add(size)
            .filter(|&e| e <= riff_end)
            .ok_or_else(bad)?;
        let data = &b[i + 8..end];
        match &id {
            b"XMP " => drop_xmp = true,
            b"EXIF" => {
                let mut d = data.to_vec();
                let off = if d.starts_with(b"Exif\0\0") { 6 } else { 0 };
                if edit_tiff(&mut d[off..], false).is_some() {
                    chunks.push((id, d));
                } else {
                    drop_exif = true;
                }
            }
            _ => chunks.push((id, data.to_vec())),
        }
        i = end + (size & 1);
    }
    for (id, d) in chunks.iter_mut() {
        if id == b"VP8X" {
            if let Some(f) = d.first_mut() {
                if drop_xmp {
                    *f &= !0x04;
                }
                if drop_exif {
                    *f &= !0x08;
                }
            }
        }
    }
    let mut body = Vec::with_capacity(b.len());
    body.extend_from_slice(b"WEBP");
    for (id, d) in &chunks {
        body.extend_from_slice(id);
        body.extend_from_slice(&(d.len() as u32).to_le_bytes());
        body.extend_from_slice(d);
        if d.len() & 1 == 1 {
            body.push(0);
        }
    }
    let mut out = Vec::with_capacity(body.len() + 8);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.extend_from_slice(&body);
    Ok(out)
}

/// 去掉定位信息（EXIF 里的 GPS 子目录）和 XMP；保留拍摄时间、方向等其余信息。
/// GIF、BMP 不带这些信息，原样返回。其他类型返回 Err。
pub fn strip_location(mime: &str, b: &[u8], reset_orientation: bool) -> Result<Vec<u8>, String> {
    match mime {
        "image/jpeg" => strip_jpeg(b, reset_orientation),
        "image/png" => strip_png(b),
        "image/webp" => strip_webp(b),
        "image/gif" | "image/bmp" => Ok(b.to_vec()),
        _ => Err(format!("不支持去除 {mime} 的元数据")),
    }
}

/// 检查（测试与回读用）：EXIF 里是否还有非空的 GPS 子目录。
pub fn has_gps(mime: &str, b: &[u8]) -> bool {
    fn tiff_has_gps(t: &[u8]) -> bool {
        let le = match t.get(0..2) {
            Some(b"II") => true,
            Some(b"MM") => false,
            _ => return false,
        };
        let Some(ifd0) = rd32(t, 4, le) else {
            return false;
        };
        let n = rd16(t, ifd0 as usize, le).unwrap_or(0) as usize;
        (0..n).any(|i| {
            let e = ifd0 as usize + 2 + 12 * i;
            rd16(t, e, le) == Some(0x8825)
                && rd32(t, e + 8, le)
                    .and_then(|g| rd16(t, g as usize, le))
                    .is_some_and(|m| m > 0)
        })
    }
    let find = |needle: &[u8]| b.windows(needle.len()).position(|w| w == needle);
    match mime {
        "image/jpeg" => find(b"Exif\0\0").is_some_and(|p| tiff_has_gps(&b[p + 6..])),
        "image/png" => find(b"eXIf").is_some_and(|p| tiff_has_gps(&b[p + 4..])),
        "image/webp" => find(b"EXIF").is_some_and(|p| {
            let d = &b[(p + 8).min(b.len())..];
            tiff_has_gps(d.strip_prefix(b"Exif\0\0").unwrap_or(d))
        }),
        _ => false,
    }
}

// ───────────────────────────── 缩略图与预览 ─────────────────────────────

fn fmt_of(mime: &str) -> Option<image::ImageFormat> {
    Some(match mime {
        "image/jpeg" => image::ImageFormat::Jpeg,
        "image/png" => image::ImageFormat::Png,
        "image/gif" => image::ImageFormat::Gif,
        "image/webp" => image::ImageFormat::WebP,
        "image/bmp" => image::ImageFormat::Bmp,
        _ => return None,
    })
}

/// 解码并按 EXIF 方向转正。超过像素上限返回 Err。
pub fn decode(mime: &str, b: &[u8]) -> Result<DynamicImage, String> {
    let fmt = fmt_of(mime).ok_or_else(|| format!("无法解码 {mime}"))?;
    let mut r = ImageReader::with_format(Cursor::new(b), fmt);
    let mut limits = Limits::default();
    limits.max_image_width = Some(20_000);
    limits.max_image_height = Some(20_000);
    limits.max_alloc = Some(MAX_PIXELS * 4 + 64 * 1024 * 1024);
    r.limits(limits);
    let (w, h) = r.into_dimensions().map_err(|e| e.to_string())?;
    if w as u64 * h as u64 > MAX_PIXELS {
        return Err(format!("图片过大（{w}×{h}）"));
    }
    let mut r = ImageReader::with_format(Cursor::new(b), fmt);
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_PIXELS * 4 + 64 * 1024 * 1024);
    r.limits(limits);
    let mut dec = r.into_decoder().map_err(|e| e.to_string())?;
    let orientation = dec
        .orientation()
        .unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(dec).map_err(|e| e.to_string())?;
    img.apply_orientation(orientation);
    Ok(img)
}

/// 透明部分铺白底，转成 RGB 后编码 JPEG。
fn encode_jpeg(img: &DynamicImage) -> Result<Vec<u8>, String> {
    let rgb = if img.color().has_alpha() {
        let rgba = img.to_rgba8();
        let mut out = image::RgbImage::new(rgba.width(), rgba.height());
        for (o, p) in out.pixels_mut().zip(rgba.pixels()) {
            let a = p[3] as u32;
            for k in 0..3 {
                o[k] = ((p[k] as u32 * a + 255 * (255 - a)) / 255) as u8;
            }
        }
        out
    } else {
        img.to_rgb8()
    };
    let mut buf = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, JPEG_QUALITY)
        .encode_image(&rgb)
        .map_err(|e| e.to_string())?;
    Ok(buf)
}

/// 缩略图尺寸：短边 360，长边不超过 1080；原图更小时不放大。
pub fn thumb_size(w: u32, h: u32) -> (u32, u32) {
    let (short, long) = (w.min(h).max(1) as f64, w.max(h).max(1) as f64);
    let s = (THUMB_SHORT as f64 / short)
        .min(THUMB_LONG_MAX as f64 / long)
        .min(1.0);
    (
        ((w as f64 * s).round() as u32).max(1),
        ((h as f64 * s).round() as u32).max(1),
    )
}

/// 预览图尺寸：长边 1600；原图长边不超过 2000 时不需要预览图（直接看原图）。
pub fn preview_size(w: u32, h: u32) -> Option<(u32, u32)> {
    let long = w.max(h);
    if long <= PREVIEW_LONG * 5 / 4 {
        return None;
    }
    let s = PREVIEW_LONG as f64 / long as f64;
    Some((
        ((w as f64 * s).round() as u32).max(1),
        ((h as f64 * s).round() as u32).max(1),
    ))
}

// ───────────────────────────── 子进程：media-process ─────────────────────────────

/// 运行外部转换器（HEIC/AVIF → JPEG），超时就结束它。
fn run_converter(exe: &Path, input: &Path, output: &Path) -> Result<(), String> {
    let mut child = std::process::Command::new(exe)
        .args(["-q", "92"])
        .arg(input)
        .arg(output)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("无法运行转换器：{e}"))?;
    let deadline = std::time::Instant::now() + Duration::from_secs(45);
    loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(s) if s.success() => return Ok(()),
            Some(s) => return Err(format!("转换器退出码 {s}")),
            None if std::time::Instant::now() > deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("转换超时".into());
            }
            None => std::thread::sleep(Duration::from_millis(50)),
        }
    }
}

/// 子进程的实际工作：读 `<dir>/in`，写 served / thumb.jpg / preview.jpg，返回结果描述。
pub fn process_dir(mime: &str, dir: &Path, converter: Option<&Path>) -> Value {
    let input = dir.join("in");
    let Ok(raw) = std::fs::read(&input) else {
        return json!({ "state": "original_only", "error": "读不到输入文件" });
    };
    // 1. 得到可以对外显示的文件
    let (served, served_mime) = match mime {
        "image/heic" | "image/avif" => {
            let Some(conv) = converter else {
                return json!({ "state": "original_only", "error": "服务器未安装 HEIC/AVIF 转换器" });
            };
            let out = dir.join("converted.jpg");
            if let Err(e) = run_converter(conv, &input, &out) {
                return json!({ "state": "original_only", "error": e });
            }
            let Ok(jpg) = std::fs::read(&out) else {
                return json!({ "state": "original_only", "error": "转换器没有输出文件" });
            };
            match strip_location("image/jpeg", &jpg, true) {
                Ok(s) => (s, "image/jpeg"),
                Err(e) => return json!({ "state": "original_only", "error": e }),
            }
        }
        _ => match strip_location(mime, &raw, false) {
            Ok(s) => (s, mime),
            Err(e) => return json!({ "state": "original_only", "error": e }),
        },
    };
    if std::fs::write(dir.join("served"), &served).is_err() {
        return json!({ "state": "original_only", "error": "写入失败" });
    }
    // 2. 缩略图与预览（失败不影响显示原图）
    let mut res =
        json!({ "state": "ready", "served_mime": served_mime, "thumb": false, "preview": false });
    match decode(served_mime, &served) {
        Ok(img) => {
            let (w, h) = (img.width(), img.height());
            res["width"] = json!(w);
            res["height"] = json!(h);
            // 大图先用快速的盒式缩小到两倍预览尺寸并释放原图，再做高质量缩放：内存和耗时都小得多
            let base = if w.max(h) > PREVIEW_LONG * 2 {
                let b = img.thumbnail(PREVIEW_LONG * 2, PREVIEW_LONG * 2);
                drop(img);
                b
            } else {
                img
            };
            let (tw, th) = thumb_size(w, h);
            let t = base.resize_exact(tw, th, image::imageops::FilterType::Triangle);
            if let Ok(j) = encode_jpeg(&t) {
                res["thumb"] = json!(std::fs::write(dir.join("thumb.jpg"), j).is_ok());
            }
            if let Some((pw, ph)) = preview_size(w, h) {
                let p = base.resize_exact(pw, ph, image::imageops::FilterType::Triangle);
                if let Ok(j) = encode_jpeg(&p) {
                    res["preview"] = json!(std::fs::write(dir.join("preview.jpg"), j).is_ok());
                }
            }
        }
        Err(e) => res["error"] = json!(e),
    }
    res
}

/// `note-server media-process <mime> <目录>`：结果 JSON 打印到标准输出。
pub fn run_subcommand(args: &[String]) -> i32 {
    let (Some(mime), Some(dir)) = (args.get(1), args.get(2)) else {
        eprintln!("用法：note-server media-process <mime> <目录>");
        return 2;
    };
    let converter = std::env::var_os("NOTE_HEIF_CONVERT").map(PathBuf::from);
    let out = process_dir(mime, Path::new(dir), converter.as_deref());
    println!("{out}");
    0
}

// ───────────────────────────── 父进程：调度子进程 ─────────────────────────────

#[derive(Debug, Clone)]
pub struct MediaConfig {
    /// 执行 `media-process` 的程序（正式运行是 note-server 自身）
    pub exe: PathBuf,
    /// HEIC/AVIF 转换器（libheif 的 heif-convert）；没有时这两种格式只保存原图
    pub heif_convert: Option<PathBuf>,
    /// 每个用户默认的图片空间（字节）
    pub default_quota: i64,
    /// 附件清理是否真的删除（否则只记录日志）
    pub gc_delete: bool,
}

impl MediaConfig {
    pub fn from_env(env: &crate::config::EnvSource) -> MediaConfig {
        let heif_convert = match env.non_empty("NOTE_HEIF_CONVERT") {
            Some(p) if p == "off" => None,
            Some(p) => Some(PathBuf::from(p)),
            None => [
                "/usr/bin/heif-convert",
                "/usr/local/bin/heif-convert",
                "/opt/homebrew/bin/heif-convert",
            ]
            .iter()
            .map(PathBuf::from)
            .find(|p| p.exists()),
        };
        let mb = env
            .non_empty("NOTE_STORAGE_QUOTA_MB")
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|&n| n > 0)
            .unwrap_or(2048);
        MediaConfig {
            exe: std::env::current_exe().unwrap_or_else(|_| PathBuf::from("note-server")),
            heif_convert,
            default_quota: mb * 1024 * 1024,
            gc_delete: env.non_empty("NOTE_ATTACHMENT_GC").as_deref() == Some("delete"),
        }
    }
}

/// 处理结果（父进程视角）。
#[derive(Debug, Default)]
pub struct Processed {
    /// ready：served 可以对外显示；original_only：只有原图（不能给签名地址看）
    pub state: String,
    pub served: Option<(Vec<u8>, String)>,
    pub thumb: Option<Vec<u8>>,
    pub preview: Option<Vec<u8>>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub error: Option<String>,
}

pub struct MediaWorker {
    pub config: MediaConfig,
    sem: tokio::sync::Semaphore,
}

impl MediaWorker {
    pub fn new(config: MediaConfig) -> MediaWorker {
        MediaWorker {
            config,
            sem: tokio::sync::Semaphore::new(1),
        }
    }

    /// 在子进程里处理一张图。任何失败都返回 original_only，不返回错误。
    pub async fn process(&self, data_dir: &Path, data: &[u8], mime: &str) -> Processed {
        let fail = |e: String| Processed {
            state: "original_only".into(),
            error: Some(e),
            ..Default::default()
        };
        let _permit = match self.sem.acquire().await {
            Ok(p) => p,
            Err(_) => return fail("处理队列已关闭".into()),
        };
        let dir = data_dir
            .join("tmp")
            .join(format!("media-{}", crate::ulid::ulid()));
        if let Err(e) = tokio::fs::create_dir_all(&dir).await {
            return fail(e.to_string());
        }
        let r = self.run(&dir, data, mime).await;
        let _ = tokio::fs::remove_dir_all(&dir).await;
        r.unwrap_or_else(fail)
    }

    async fn run(&self, dir: &Path, data: &[u8], mime: &str) -> Result<Processed, String> {
        tokio::fs::write(dir.join("in"), data)
            .await
            .map_err(|e| e.to_string())?;
        let mut cmd = tokio::process::Command::new(&self.config.exe);
        cmd.arg("media-process")
            .arg(mime)
            .arg(dir)
            .env_clear()
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        if let Some(c) = &self.config.heif_convert {
            cmd.env("NOTE_HEIF_CONVERT", c);
        }
        let out = tokio::time::timeout(Duration::from_secs(90), cmd.output())
            .await
            .map_err(|_| "图片处理超时".to_string())?
            .map_err(|e| format!("无法启动图片处理：{e}"))?;
        if !out.status.success() {
            return Err(format!("图片处理异常退出（{}）", out.status));
        }
        let v: Value =
            serde_json::from_slice(&out.stdout).map_err(|_| "图片处理输出无法解析".to_string())?;
        let error = v["error"].as_str().map(String::from);
        if v["state"] != "ready" {
            return Ok(Processed {
                state: "original_only".into(),
                error,
                ..Default::default()
            });
        }
        let served_mime = v["served_mime"].as_str().unwrap_or("").to_string();
        if !matches!(
            served_mime.as_str(),
            "image/jpeg" | "image/png" | "image/gif" | "image/webp" | "image/bmp"
        ) {
            return Err("图片处理输出类型不对".into());
        }
        let served = tokio::fs::read(dir.join("served"))
            .await
            .map_err(|e| e.to_string())?;
        // 回读确认：对外显示的文件里不再有定位
        if has_gps(&served_mime, &served) {
            return Err("去除定位信息失败".into());
        }
        let opt = |name: &'static str, flag: bool| async move {
            if flag {
                tokio::fs::read(dir.join(name)).await.ok()
            } else {
                None
            }
        };
        Ok(Processed {
            state: "ready".into(),
            served: Some((served, served_mime)),
            thumb: opt("thumb.jpg", v["thumb"] == true).await,
            preview: opt("preview.jpg", v["preview"] == true).await,
            width: v["width"].as_i64(),
            height: v["height"].as_i64(),
            error,
        })
    }
}

/// 测试用图片（合成数据，不含真实照片和真实坐标）。
#[doc(hidden)]
pub mod fixtures {
    use super::*;

    /// 造一段带 GPS 的 EXIF（TIFF 小端）：IFD0 含 Orientation=6 与 GPS 指针，GPS 目录含纬度（RATIONAL×3，放在外部）。
    pub fn exif_tiff_with_gps() -> Vec<u8> {
        let mut t = Vec::new();
        t.extend_from_slice(b"II*\0");
        t.extend_from_slice(&8u32.to_le_bytes()); // IFD0 偏移
        // IFD0：2 个条目
        t.extend_from_slice(&2u16.to_le_bytes());
        t.extend_from_slice(&0x0112u16.to_le_bytes()); // Orientation
        t.extend_from_slice(&3u16.to_le_bytes());
        t.extend_from_slice(&1u32.to_le_bytes());
        t.extend_from_slice(&6u16.to_le_bytes());
        t.extend_from_slice(&[0, 0]);
        t.extend_from_slice(&0x8825u16.to_le_bytes()); // GPS 指针
        t.extend_from_slice(&4u16.to_le_bytes());
        t.extend_from_slice(&1u32.to_le_bytes());
        let gps_at = 8 + 2 + 12 * 2 + 4;
        t.extend_from_slice(&(gps_at as u32).to_le_bytes());
        t.extend_from_slice(&0u32.to_le_bytes()); // 下一个目录
        // GPS 目录：1 个条目，GPSLatitude RATIONAL×3，数据在后面
        let data_at = gps_at + 2 + 12 + 4;
        t.extend_from_slice(&1u16.to_le_bytes());
        t.extend_from_slice(&0x0002u16.to_le_bytes());
        t.extend_from_slice(&5u16.to_le_bytes());
        t.extend_from_slice(&3u32.to_le_bytes());
        t.extend_from_slice(&(data_at as u32).to_le_bytes());
        t.extend_from_slice(&0u32.to_le_bytes());
        for v in [31u32, 1, 14, 1, 1234, 100] {
            t.extend_from_slice(&v.to_le_bytes());
        }
        t
    }

    /// 纯色 JPEG（不带任何元数据）
    pub fn plain_jpeg(w: u32, h: u32) -> Vec<u8> {
        encode_jpeg(&DynamicImage::new_rgb8(w, h)).unwrap()
    }

    /// 带 GPS（EXIF 与 XMP 各一份）、方向为 6 的 JPEG；像素宽 w、高 h（显示时宽高互换）
    pub fn jpeg_with_gps_sized(w: u32, h: u32) -> Vec<u8> {
        let j = plain_jpeg(w, h);
        let mut app1 = b"Exif\0\0".to_vec();
        app1.extend(exif_tiff_with_gps());
        let mut xmp = XMP_NS.to_vec();
        xmp.extend_from_slice(
            b"<x:xmpmeta><exif:GPSLatitude>31,14.12N</exif:GPSLatitude></x:xmpmeta>",
        );
        let mut out = j[..2].to_vec();
        for (m, d) in [(0xe1u8, &app1), (0xe1u8, &xmp)] {
            out.extend_from_slice(&[0xff, m]);
            out.extend_from_slice(&((d.len() + 2) as u16).to_be_bytes());
            out.extend_from_slice(d);
        }
        out.extend_from_slice(&j[2..]);
        out
    }

    pub fn jpeg_with_gps() -> Vec<u8> {
        jpeg_with_gps_sized(40, 20)
    }
}

#[cfg(test)]
pub mod tests {
    use super::fixtures::*;
    use super::*;

    #[test]
    fn jpeg_gps_and_xmp_removed_orientation_kept() {
        let src = jpeg_with_gps();
        assert!(has_gps("image/jpeg", &src));
        let out = strip_location("image/jpeg", &src, false).unwrap();
        assert!(!has_gps("image/jpeg", &out));
        assert!(!out.windows(11).any(|w| w == b"GPSLatitude"));
        // 纬度的原始数值不再出现
        assert!(!out.windows(4).any(|w| w == 1234u32.to_le_bytes()));
        // 方向保留：解码后宽高互换（6 = 顺时针 90°）
        let img = decode("image/jpeg", &out).unwrap();
        assert_eq!((img.width(), img.height()), (20, 40));
        // 像素数据原样保留
        let tail = &src[src.len() - 200..];
        assert!(out.ends_with(tail));
        // reset_orientation：方向改为 1
        let out2 = strip_location("image/jpeg", &src, true).unwrap();
        let img2 = decode("image/jpeg", &out2).unwrap();
        assert_eq!((img2.width(), img2.height()), (40, 20));
    }

    #[test]
    fn broken_exif_is_dropped_entirely() {
        let j = plain_jpeg(40, 20);
        let mut app1 = b"Exif\0\0II*\0".to_vec();
        app1.extend_from_slice(&9999u32.to_le_bytes());
        let mut src = j[..2].to_vec();
        src.extend_from_slice(&[0xff, 0xe1]);
        src.extend_from_slice(&((app1.len() + 2) as u16).to_be_bytes());
        src.extend_from_slice(&app1);
        src.extend_from_slice(&j[2..]);
        let out = strip_location("image/jpeg", &src, false).unwrap();
        assert!(!out.windows(6).any(|w| w == b"Exif\0\0"));
        decode("image/jpeg", &out).unwrap();
    }

    #[test]
    fn png_exif_and_xmp() {
        let mut png = Vec::new();
        DynamicImage::new_rgba8(8, 8)
            .write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        // 在 IHDR 之后插入 eXIf 与 XMP 文本块
        let ihdr_end = 8 + 8 + 13 + 4;
        let chunk = |ty: &[u8], d: &[u8]| {
            let mut c = (d.len() as u32).to_be_bytes().to_vec();
            c.extend_from_slice(ty);
            c.extend_from_slice(d);
            c.extend_from_slice(&crc32(&[ty, d]).to_be_bytes());
            c
        };
        let mut src = png[..ihdr_end].to_vec();
        src.extend(chunk(b"eXIf", &exif_tiff_with_gps()));
        src.extend(chunk(b"iTXt", b"XML:com.adobe.xmp\0\0\0\0\0<x>GPS</x>"));
        src.extend_from_slice(&png[ihdr_end..]);
        assert!(has_gps("image/png", &src));
        let out = strip_location("image/png", &src, false).unwrap();
        assert!(!has_gps("image/png", &out));
        assert!(!out.windows(17).any(|w| w == b"XML:com.adobe.xmp"));
        decode("image/png", &out).unwrap();
    }

    #[test]
    fn webp_exif_and_xmp() {
        let mut webp = Vec::new();
        DynamicImage::new_rgba8(8, 8)
            .write_to(&mut Cursor::new(&mut webp), image::ImageFormat::WebP)
            .unwrap();
        // 拼一个扩展格式：VP8X（带 EXIF|XMP 标志）+ 原图像块 + EXIF + XMP
        let image_chunk = webp[12..].to_vec();
        let mut vp8x = vec![0x08 | 0x04 | 0x10, 0, 0, 0];
        vp8x.extend_from_slice(&[7, 0, 0, 7, 0, 0]); // 宽高 - 1 = 7
        let mut body = b"WEBP".to_vec();
        let push = |body: &mut Vec<u8>, id: &[u8], d: &[u8]| {
            body.extend_from_slice(id);
            body.extend_from_slice(&(d.len() as u32).to_le_bytes());
            body.extend_from_slice(d);
            if d.len() & 1 == 1 {
                body.push(0);
            }
        };
        push(&mut body, b"VP8X", &vp8x);
        body.extend_from_slice(&image_chunk);
        push(&mut body, b"EXIF", &exif_tiff_with_gps());
        push(&mut body, b"XMP ", b"<x>GPS</x>");
        let mut src = b"RIFF".to_vec();
        src.extend_from_slice(&(body.len() as u32).to_le_bytes());
        src.extend(body);
        assert!(has_gps("image/webp", &src));
        let out = strip_location("image/webp", &src, false).unwrap();
        assert!(!has_gps("image/webp", &out));
        assert!(!out.windows(4).any(|w| w == b"XMP "));
        let flags = out[20];
        assert_eq!(flags & 0x04, 0);
        assert_eq!(flags & 0x08, 0x08);
        assert_eq!(rd32(&out, 4, true).unwrap() as usize, out.len() - 8);
        decode("image/webp", &out).unwrap();
    }

    #[test]
    fn sizes() {
        assert_eq!(thumb_size(4032, 3024), (480, 360));
        assert_eq!(thumb_size(3024, 4032), (360, 480));
        assert_eq!(thumb_size(10000, 1000), (1080, 108));
        assert_eq!(thumb_size(200, 100), (200, 100));
        assert_eq!(preview_size(4032, 3024), Some((1600, 1200)));
        assert_eq!(preview_size(1800, 1000), None);
    }

    #[test]
    fn garbage_is_rejected_not_panicking() {
        for b in [
            &b""[..],
            b"\xff\xd8",
            b"\xff\xd8\xff\xe1\xff\xff",
            b"\xff\xd8\xff\xe1\x00\x01",
        ] {
            let _ = strip_location("image/jpeg", b, false);
            let _ = decode("image/jpeg", b);
        }
        let _ = strip_location("image/png", b"\x89PNG\r\n\x1a\n\xff\xff\xff\xffIHDR", false);
        let _ = strip_location(
            "image/webp",
            b"RIFF\xff\xff\xff\xffWEBPVP8X\xff\xff\xff\xff",
            false,
        );
    }
}
