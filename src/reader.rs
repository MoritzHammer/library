//! Lightweight built-in EPUB reader backend (inspired by Tome & Stump).
//! Parses the EPUB spine, serves sanitized chapter HTML and embedded chapter images.

use std::{fs::File, io::Read, path::Path};

use anyhow::{anyhow, Context};
use quick_xml::{events::Event, Reader};
use scraper::{Html, Selector};
use serde::Serialize;
use zip::ZipArchive;

use crate::error::{AppError, AppResult};

#[derive(Debug, Serialize)]
pub struct ReaderToc {
    pub book_title: String,
    pub total_chapters: usize,
    pub chapters: Vec<ChapterEntry>,
}

#[derive(Debug, Serialize)]
pub struct ChapterEntry {
    pub index: usize,
    pub title: String,
}

#[derive(Debug, Serialize)]
pub struct ChapterContent {
    pub index: usize,
    pub total_chapters: usize,
    pub title: String,
    pub html: String,
}

struct SpineEntry {
    resolved: String,
}

fn read_entry(zip: &mut ZipArchive<File>, name: &str) -> anyhow::Result<Vec<u8>> {
    let entry = zip.by_name(name).with_context(|| format!("missing entry {name}"))?;
    let mut buf = Vec::with_capacity(entry.size().min(15 * 1024 * 1024) as usize);
    entry.take(15 * 1024 * 1024).read_to_end(&mut buf)?;
    Ok(buf)
}

fn attr(e: &quick_xml::events::BytesStart, name: &[u8]) -> Option<String> {
    e.attributes()
        .flatten()
        .find(|a| a.key.local_name().as_ref() == name)
        .and_then(|a| a.unescape_value().ok().map(|v| v.into_owned()))
}

fn resolve_rel(base_dir: &str, href: &str) -> String {
    let href = href.split('#').next().unwrap_or(href).split('?').next().unwrap_or(href);
    let mut parts: Vec<&str> = if base_dir.is_empty() { vec![] } else { base_dir.split('/').collect() };
    for seg in href.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    percent_decode(&parts.join("/"))
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn find_opf(zip: &mut ZipArchive<File>) -> anyhow::Result<String> {
    if let Ok(container) = read_entry(zip, "META-INF/container.xml") {
        let mut reader = Reader::from_reader(container.as_slice());
        let mut buf = Vec::new();
        loop {
            match reader.read_event_into(&mut buf) {
                Ok(Event::Start(e)) | Ok(Event::Empty(e)) if e.local_name().as_ref() == b"rootfile" => {
                    if let Some(p) = attr(&e, b"full-path") {
                        return Ok(p);
                    }
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
            buf.clear();
        }
    }
    (0..zip.len())
        .filter_map(|i| zip.by_index(i).ok().map(|f| f.name().to_string()))
        .find(|n| n.to_ascii_lowercase().ends_with(".opf"))
        .ok_or_else(|| anyhow!("no OPF found"))
}

fn parse_spine(zip: &mut ZipArchive<File>) -> anyhow::Result<(String, Vec<SpineEntry>)> {
    let opf_path = find_opf(zip)?;
    let opf = read_entry(zip, &opf_path)?;
    let base_dir = opf_path.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();

    let mut manifest: Vec<(String, String, String)> = Vec::new();
    let mut spine_ids: Vec<String> = Vec::new();
    let mut title = String::new();
    let mut in_title = false;

    let mut reader = Reader::from_reader(opf.as_slice());
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) if e.local_name().as_ref() == b"title" && title.is_empty() => {
                in_title = true;
            }
            Ok(Event::Text(t)) if in_title => {
                if let Ok(s) = t.unescape() {
                    title.push_str(&s);
                }
            }
            Ok(Event::End(e)) if e.local_name().as_ref() == b"title" => in_title = false,
            Ok(Event::Empty(e)) | Ok(Event::Start(e)) => match e.local_name().as_ref() {
                b"item" => {
                    manifest.push((
                        attr(&e, b"id").unwrap_or_default(),
                        attr(&e, b"href").unwrap_or_default(),
                        attr(&e, b"media-type").unwrap_or_default(),
                    ));
                }
                b"itemref" => {
                    if let Some(id) = attr(&e, b"idref") {
                        spine_ids.push(id);
                    }
                }
                _ => {}
            },
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    let mut entries = Vec::new();
    for idref in spine_ids {
        if let Some((_, href, mt)) = manifest.iter().find(|(id, _, _)| id == &idref) {
            if mt.contains("html") || mt.contains("xml") || mt.is_empty() {
                let resolved = resolve_rel(&base_dir, href);
                entries.push(SpineEntry { resolved });
            }
        }
    }
    Ok((title, entries))
}

fn infer_chapter_title(html: &str, idx: usize) -> String {
    let doc = Html::parse_document(html);
    for sel_str in ["h1", "h2", "h3", "title"] {
        if let Ok(sel) = Selector::parse(sel_str) {
            if let Some(el) = doc.select(&sel).next() {
                let text = el.text().collect::<Vec<_>>().join(" ");
                let cleaned = text.split_whitespace().collect::<Vec<_>>().join(" ");
                if !cleaned.is_empty() && cleaned.chars().count() <= 100 {
                    return cleaned;
                }
            }
        }
    }
    format!("Kapitel {}", idx + 1)
}

/// Extracts a safe subset of readable HTML from an EPUB XHTML chapter and
/// rewrites relative `<img src>` URLs to the authenticated asset endpoint.
fn sanitize_chapter_html(raw: &str, chapter_dir: &str, asset_prefix: &str) -> String {
    let doc = Html::parse_document(raw);
    let body_sel = Selector::parse("body").unwrap();
    let root = doc.select(&body_sel).next().map(|b| b.inner_html()).unwrap_or_else(|| raw.to_string());

    // Strip script, style, iframe, object, embed, form tags completely.
    let mut cleaned = strip_tag_blocks(&root, &["script", "style", "iframe", "object", "embed", "svg"]);
    // Remove inline event handlers (on*="..." / on*='...') and javascript: URLs.
    cleaned = strip_unsafe_attrs(&cleaned);
    // Rewrite relative image src attributes to point at our asset endpoint.
    rewrite_img_srcs(&cleaned, chapter_dir, asset_prefix)
}

fn strip_tag_blocks(input: &str, tags: &[&str]) -> String {
    let mut s = input.to_string();
    for tag in tags {
        let open = format!("<{tag}");
        let close = format!("</{tag}>");
        loop {
            let low = s.to_ascii_lowercase();
            let Some(start) = low.find(&open) else { break };
            let end = low[start..]
                .find(&close)
                .map(|p| start + p + close.len())
                .or_else(|| low[start..].find('>').map(|p| start + p + 1))
                .unwrap_or(s.len());
            s.replace_range(start..end, "");
        }
    }
    s
}

fn strip_unsafe_attrs(input: &str) -> String {
    // Simple state machine over tags: drops `on...=` attributes and `javascript:` values.
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(lt) = rest.find('<') {
        out.push_str(&rest[..lt]);
        let tail = &rest[lt..];
        let Some(gt) = tail.find('>') else {
            out.push_str(tail);
            return out;
        };
        let tag = &tail[..=gt];
        if tag.to_ascii_lowercase().contains(" on") || tag.to_ascii_lowercase().contains("javascript:") {
            // Rebuild opening tag name without unsafe attributes.
            let name: String = tag[1..]
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '/' || *c == '-')
                .collect();
            out.push('<');
            out.push_str(&name);
            out.push('>');
        } else {
            out.push_str(tag);
        }
        rest = &tail[gt + 1..];
    }
    out.push_str(rest);
    out
}

fn rewrite_img_srcs(input: &str, chapter_dir: &str, asset_prefix: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.to_ascii_lowercase().find("<img") {
        out.push_str(&rest[..pos]);
        let tail = &rest[pos..];
        let Some(gt) = tail.find('>') else {
            out.push_str(tail);
            return out;
        };
        let tag = &tail[..=gt];
        let rewritten = replace_src_attr(tag, chapter_dir, asset_prefix);
        out.push_str(&rewritten);
        rest = &tail[gt + 1..];
    }
    out.push_str(rest);
    out
}

fn replace_src_attr(tag: &str, chapter_dir: &str, asset_prefix: &str) -> String {
    for quote in ['"', '\''] {
        let needle = format!("src={quote}");
        if let Some(p) = tag.to_ascii_lowercase().find(&needle) {
            let val_start = p + needle.len();
            if let Some(val_end_rel) = tag[val_start..].find(quote) {
                let val_end = val_start + val_end_rel;
                let src = &tag[val_start..val_end];
                if !src.starts_with("http://") && !src.starts_with("https://") && !src.starts_with("data:") {
                    let resolved = resolve_rel(chapter_dir, src);
                    let mut out = String::new();
                    out.push_str(&tag[..val_start]);
                    out.push_str(asset_prefix);
                    out.push_str(&resolved);
                    out.push_str(&tag[val_end..]);
                    return out;
                }
            }
        }
    }
    tag.to_string()
}

pub fn load_toc(path: &Path) -> anyhow::Result<ReaderToc> {
    let file = File::open(path)?;
    let mut zip = ZipArchive::new(file)?;
    let (book_title, spine) = parse_spine(&mut zip)?;
    let mut chapters = Vec::with_capacity(spine.len());
    for (idx, entry) in spine.iter().enumerate() {
        let title = read_entry(&mut zip, &entry.resolved)
            .ok()
            .map(|b| infer_chapter_title(&String::from_utf8_lossy(&b), idx))
            .unwrap_or_else(|| format!("Kapitel {}", idx + 1));
        chapters.push(ChapterEntry { index: idx, title });
    }
    Ok(ReaderToc {
        book_title,
        total_chapters: chapters.len(),
        chapters,
    })
}

pub fn load_chapter(path: &Path, chapter_idx: usize, asset_prefix: &str) -> anyhow::Result<ChapterContent> {
    let file = File::open(path)?;
    let mut zip = ZipArchive::new(file)?;
    let (_, spine) = parse_spine(&mut zip)?;
    let total = spine.len();
    let entry = spine.get(chapter_idx).ok_or_else(|| anyhow!("chapter out of range"))?;
    let bytes = read_entry(&mut zip, &entry.resolved)?;
    let raw = String::from_utf8_lossy(&bytes);
    let title = infer_chapter_title(&raw, chapter_idx);
    let chapter_dir = entry.resolved.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
    let html = sanitize_chapter_html(&raw, chapter_dir, asset_prefix);
    Ok(ChapterContent {
        index: chapter_idx,
        total_chapters: total,
        title,
        html,
    })
}

const ASSET_FORBIDDEN_MSG: &str = "Dateityp im EPUB-Asset nicht erlaubt.";

#[derive(Clone, Copy)]
enum AssetKind {
    Png,
    Jpeg,
    Gif,
    Webp,
    Avif,
    Bmp,
    Ico,
    Woff,
    Woff2,
    Ttf,
    Otf,
}

impl AssetKind {
    fn from_path(asset_path: &str) -> AppResult<Self> {
        let clean = asset_path.trim_start_matches('/');
        if clean.is_empty()
            || clean.contains('\0')
            || clean.contains('\\')
            || clean.split('/').any(|seg| seg == "..")
        {
            return Err(AppError::Forbidden(ASSET_FORBIDDEN_MSG.into()));
        }
        let ext = Path::new(clean)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .ok_or_else(|| AppError::Forbidden(ASSET_FORBIDDEN_MSG.into()))?;

        match ext.as_str() {
            "png" => Ok(Self::Png),
            "jpg" | "jpeg" => Ok(Self::Jpeg),
            "gif" => Ok(Self::Gif),
            "webp" => Ok(Self::Webp),
            "avif" => Ok(Self::Avif),
            "bmp" => Ok(Self::Bmp),
            "ico" => Ok(Self::Ico),
            "woff" => Ok(Self::Woff),
            "woff2" => Ok(Self::Woff2),
            "ttf" => Ok(Self::Ttf),
            "otf" => Ok(Self::Otf),
            _ => Err(AppError::Forbidden(ASSET_FORBIDDEN_MSG.into())),
        }
    }

    const fn canonical_mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Gif => "image/gif",
            Self::Webp => "image/webp",
            Self::Avif => "image/avif",
            Self::Bmp => "image/bmp",
            Self::Ico => "image/x-icon",
            Self::Woff => "font/woff",
            Self::Woff2 => "font/woff2",
            Self::Ttf => "font/ttf",
            Self::Otf => "font/otf",
        }
    }

    fn matches_magic(self, bytes: &[u8]) -> bool {
        match self {
            Self::Png => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            Self::Jpeg => bytes.starts_with(b"\xff\xd8\xff"),
            Self::Gif => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
            Self::Webp => bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
            Self::Avif => is_avif(bytes),
            Self::Bmp => bytes.starts_with(b"BM"),
            Self::Ico => bytes.starts_with(&[0x00, 0x00, 0x01, 0x00]),
            Self::Woff => bytes.starts_with(b"wOFF"),
            Self::Woff2 => bytes.starts_with(b"wOF2"),
            Self::Ttf => bytes.starts_with(&[0x00, 0x01, 0x00, 0x00]) || bytes.starts_with(b"true"),
            Self::Otf => bytes.starts_with(b"OTTO"),
        }
    }
}

fn is_avif(bytes: &[u8]) -> bool {
    if bytes.len() < 12 || &bytes[4..8] != b"ftyp" {
        return false;
    }
    let major = &bytes[8..12];
    if major == b"avif" || major == b"avis" {
        return true;
    }
    if major == b"mif1" && bytes.len() >= 20 {
        return bytes[16..]
            .chunks_exact(4)
            .take(16)
            .any(|brand| brand == b"avif" || brand == b"avis");
    }
    false
}

/// Validates an EPUB asset path and magic bytes against a strict allowlist of
/// passive image and font formats and returns the canonical MIME type.
pub fn validate_asset(asset_path: &str, bytes: &[u8]) -> AppResult<&'static str> {
    let kind = AssetKind::from_path(asset_path)?;
    if !kind.matches_magic(bytes) {
        return Err(AppError::Forbidden(ASSET_FORBIDDEN_MSG.into()));
    }
    Ok(kind.canonical_mime())
}

pub fn load_asset(path: &Path, asset_path: &str) -> AppResult<(Vec<u8>, String)> {
    let clean_path = asset_path.trim_start_matches('/');
    let _ = AssetKind::from_path(clean_path)?;
    let file = File::open(path).map_err(|_| AppError::NotFound)?;
    let mut zip = ZipArchive::new(file).map_err(|_| AppError::NotFound)?;
    let bytes = read_entry(&mut zip, clean_path).map_err(|_| AppError::NotFound)?;
    let mime = validate_asset(clean_path, &bytes)?;
    Ok((bytes, mime.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

    #[test]
    fn validate_asset_accepts_valid_images_and_fonts() {
        assert_eq!(
            validate_asset("OEBPS/images/cover.png", b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR").unwrap(),
            "image/png"
        );
        assert_eq!(
            validate_asset("images/photo.jpg", b"\xff\xd8\xff\xe0\x00\x10JFIF").unwrap(),
            "image/jpeg"
        );
        assert_eq!(
            validate_asset("images/photo.JPEG", b"\xff\xd8\xff\xe1\x00\x08").unwrap(),
            "image/jpeg"
        );
        assert_eq!(
            validate_asset("images/anim.gif", b"GIF89a\x01\x00\x01\x00").unwrap(),
            "image/gif"
        );
        assert_eq!(
            validate_asset("images/anim87.gif", b"GIF87a\x01\x00\x01\x00").unwrap(),
            "image/gif"
        );
        assert_eq!(
            validate_asset("images/pic.webp", b"RIFF\x24\x00\x00\x00WEBPVP8 ").unwrap(),
            "image/webp"
        );
        assert_eq!(
            validate_asset("images/pic.avif", b"\x00\x00\x00\x18ftypavif\x00\x00\x00\x00").unwrap(),
            "image/avif"
        );
        assert_eq!(
            validate_asset("images/pic.bmp", b"BM\x00\x00\x00\x00").unwrap(),
            "image/bmp"
        );
        assert_eq!(
            validate_asset("images/icon.ico", b"\x00\x00\x01\x00\x01\x00").unwrap(),
            "image/x-icon"
        );
        assert_eq!(
            validate_asset("fonts/text.woff", b"wOFF\x00\x01\x00\x00").unwrap(),
            "font/woff"
        );
        assert_eq!(
            validate_asset("fonts/text.woff2", b"wOF2\x00\x01\x00\x00").unwrap(),
            "font/woff2"
        );
        assert_eq!(
            validate_asset("fonts/text.ttf", b"\x00\x01\x00\x00\x00\x0f").unwrap(),
            "font/ttf"
        );
        assert_eq!(
            validate_asset("fonts/text.otf", b"OTTO\x00\x0c").unwrap(),
            "font/otf"
        );
    }

    #[test]
    fn validate_asset_rejects_active_and_markup_extensions() {
        let disallowed = [
            ("ch1.html", b"<html><body>hi</body></html>".as_slice()),
            ("ch1.xhtml", b"<html xmlns=\"http://www.w3.org/1999/xhtml\"></html>".as_slice()),
            ("ch1.htm", b"<script>alert(1)</script>".as_slice()),
            ("app.js", b"alert(1)".as_slice()),
            ("mod.mjs", b"export default 1;".as_slice()),
            ("mod.cjs", b"module.exports = 1;".as_slice()),
            ("pic.svg", b"<svg onload=\"alert(1)\"></svg>".as_slice()),
            ("pic.svgz", b"\x1f\x8b\x08\x00".as_slice()),
            ("meta.xml", b"<?xml version=\"1.0\"?>".as_slice()),
            ("style.css", b"body { color: red; }".as_slice()),
            ("legacy.swf", b"FWS\x09".as_slice()),
            ("doc.pdf", b"%PDF-1.7".as_slice()),
            ("noext", b"\x89PNG\r\n\x1a\n".as_slice()),
        ];

        for (path, payload) in disallowed {
            let err = validate_asset(path, payload).unwrap_err();
            assert!(
                matches!(err, AppError::Forbidden(_) | AppError::BadRequest(_)),
                "expected Forbidden/BadRequest for {path}, got {err:?}"
            );
            assert!(err.user_message().contains("nicht erlaubt"));
        }
    }

    #[test]
    fn validate_asset_rejects_mime_spoofing() {
        let spoofed = [
            ("evil.png", b"<html><script>alert(1)</script></html>".as_slice()),
            ("evil.jpg", b"<svg onload=alert(1)></svg>".as_slice()),
            ("evil.gif", b"alert('xss')".as_slice()),
            ("evil.webp", b"RIFF\x00\x00\x00\x00AVI ".as_slice()),
            ("evil.woff2", b"<html>not a font</html>".as_slice()),
            ("empty.png", b"".as_slice()),
            ("wrong_magic.png", b"\xff\xd8\xff\xe0\x00\x10JFIF".as_slice()),
        ];

        for (path, payload) in spoofed {
            let err = validate_asset(path, payload).unwrap_err();
            assert!(
                matches!(err, AppError::Forbidden(_) | AppError::BadRequest(_)),
                "expected spoof rejection for {path}, got {err:?}"
            );
        }
    }

    #[test]
    fn load_asset_enforces_validation_on_epub_archive() {
        let epub_path = std::env::temp_dir().join(format!("reader_sec01_{}.epub", crate::util::new_id()));
        {
            let f = std::fs::File::create(&epub_path).unwrap();
            let mut z = ZipWriter::new(f);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            z.start_file("OEBPS/img/ok.png", opts).unwrap();
            z.write_all(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR").unwrap();
            z.start_file("OEBPS/img/spoof.jpg", opts).unwrap();
            z.write_all(b"<script>alert(1)</script>").unwrap();
            z.start_file("OEBPS/evil.html", opts).unwrap();
            z.write_all(b"<html><script>alert(1)</script></html>").unwrap();
            z.finish().unwrap();
        }

        let (bytes, mime) = load_asset(&epub_path, "OEBPS/img/ok.png").unwrap();
        assert_eq!(mime, "image/png");
        assert!(bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

        let spoof_err = load_asset(&epub_path, "OEBPS/img/spoof.jpg").unwrap_err();
        assert!(matches!(spoof_err, AppError::Forbidden(_) | AppError::BadRequest(_)));

        let html_err = load_asset(&epub_path, "OEBPS/evil.html").unwrap_err();
        assert!(matches!(html_err, AppError::Forbidden(_) | AppError::BadRequest(_)));

        let missing_err = load_asset(&epub_path, "OEBPS/img/missing.png").unwrap_err();
        assert!(matches!(missing_err, AppError::NotFound));

        let _ = std::fs::remove_file(&epub_path);
    }

    #[test]
    fn sanitize_chapter_html_strips_active_content() {
        let raw = r#"<html><body>
            <p>Text</p>
            <script>alert(1)</script>
            <svg onload="alert(2)"><circle cx="10" cy="10" r="5"/></svg>
            <a href="javascript:alert(3)">Link</a>
            <img src="pic.png" onerror="alert(4)">
        </body></html>"#;

        let sanitized = sanitize_chapter_html(raw, "OEBPS/ch", "/api/books/1/files/2/asset/");
        let lower = sanitized.to_ascii_lowercase();
        assert!(!lower.contains("<script"));
        assert!(!lower.contains("<svg"));
        assert!(!lower.contains("javascript:"));
        assert!(!lower.contains("onerror="));
        assert!(sanitized.contains("<p>Text</p>"));
    }
}
