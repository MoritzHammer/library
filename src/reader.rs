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

const HTML_NS: &str = "http://www.w3.org/1999/xhtml";

const ALLOWED_TAGS: &[&str] = &[
    "p", "div", "span",
    "h1", "h2", "h3", "h4", "h5", "h6",
    "em", "strong", "b", "i", "u", "s", "sub", "sup",
    "blockquote", "pre", "code",
    "ul", "ol", "li", "dl", "dt", "dd",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption",
    "colgroup", "col",
    "figure", "figcaption", "img", "a", "br", "hr",
    "section", "article", "aside", "header", "footer", "nav",
    "small", "abbr", "cite", "q", "mark", "ruby", "rt", "rp",
    "del", "ins", "kbd", "samp", "var", "wbr", "dfn", "time",
];

const VOID_TAGS: &[&str] = &["br", "hr", "img", "col", "wbr"];

const DROP_SUBTREE_TAGS: &[&str] = &[
    "script", "style", "iframe", "frame", "frameset",
    "object", "embed", "applet", "svg", "math",
    "noscript", "noembed", "noframes", "template",
    "textarea", "title", "head", "meta", "base", "link",
    "form", "input", "button", "select", "option", "optgroup",
    "datalist", "fieldset", "legend", "label", "output",
    "canvas", "audio", "video", "source", "track",
    "map", "area", "portal", "slot", "xmp", "plaintext",
];

const ALLOWED_GLOBAL_ATTRS: &[&str] = &["id", "class", "lang", "dir", "title"];

fn is_allowed_tag(tag: &str) -> bool {
    ALLOWED_TAGS.contains(&tag)
}

fn is_void_tag(tag: &str) -> bool {
    VOID_TAGS.contains(&tag)
}

fn should_drop_subtree(el: &scraper::node::Element) -> bool {
    el.name.ns.as_ref() != HTML_NS || DROP_SUBTREE_TAGS.contains(&el.name())
}

fn is_allowed_attr(tag: &str, attr_name: &str) -> bool {
    if ALLOWED_GLOBAL_ATTRS.contains(&attr_name) {
        return true;
    }
    match tag {
        "img" => matches!(attr_name, "src" | "alt"),
        "a" => attr_name == "href",
        "td" | "th" => matches!(attr_name, "colspan" | "rowspan" | "scope" | "headers"),
        _ => false,
    }
}

fn sanitize_safe_data_image_uri(trimmed: &str) -> Option<String> {
    if trimmed
        .bytes()
        .any(|b| (b < 0x20 && b != b'\r' && b != b'\n' && b != b'\t') || b == 0x7f)
    {
        return None;
    }

    let (raw_header, raw_payload) = trimmed.split_once(',')?;
    if raw_header.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return None;
    }

    let header: String = raw_header
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect::<String>()
        .to_ascii_lowercase();

    let canonical_header = match header.as_str() {
        "data:image/png;base64" => "data:image/png;base64",
        "data:image/jpeg;base64" => "data:image/jpeg;base64",
        "data:image/jpg;base64" => "data:image/jpg;base64",
        "data:image/gif;base64" => "data:image/gif;base64",
        "data:image/webp;base64" => "data:image/webp;base64",
        _ => return None,
    };

    let payload: String = raw_payload
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    if payload.is_empty()
        || !payload
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
    {
        return None;
    }

    Some(format!("{canonical_header},{payload}"))
}

fn sanitize_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let compact: String = trimmed
        .chars()
        .filter(|c| !c.is_ascii_whitespace() && !c.is_ascii_control())
        .collect();
    let lower = compact.to_ascii_lowercase();

    if lower.starts_with("data:") {
        return sanitize_safe_data_image_uri(trimmed);
    }

    // Reject control characters and backslashes in non-data URLs.
    if trimmed.bytes().any(|b| b < 0x20 || b == 0x7f) || trimmed.contains('\\') {
        return None;
    }

    // Reject protocol-relative URLs (//evil.com, /\evil.com).
    if compact.starts_with("//") || compact.starts_with("/\\") {
        return None;
    }

    // Block any explicit URI scheme (javascript:, vbscript:, http:, https:, file:, etc.).
    // Only relative/EPUB-internal paths (and fragments) are allowed here.
    let before_delim = compact.split(['/', '?', '#']).next().unwrap_or(&compact);
    if before_delim.contains(':') {
        return None;
    }

    Some(trimmed.to_string())
}

fn push_escaped_text(out: &mut String, s: &str) {
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
}

fn push_escaped_attr(out: &mut String, s: &str) {
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
}

fn emit_open_tag(
    out: &mut String,
    el: &scraper::node::Element,
    chapter_dir: &str,
    asset_prefix: &str,
) {
    let tag = el.name();
    out.push('<');
    out.push_str(tag);

    for (raw_name, raw_val) in el.attrs() {
        let attr_name = raw_name.to_ascii_lowercase();
        if !is_allowed_attr(tag, &attr_name) {
            continue;
        }

        let clean_val: String = match (tag, attr_name.as_str()) {
            ("img", "src") => {
                let Some(safe) = sanitize_url(raw_val) else {
                    continue;
                };
                if safe.starts_with("data:") {
                    safe
                } else {
                    if safe.starts_with('#') || safe.starts_with('?') {
                        continue;
                    }
                    let resolved = resolve_rel(chapter_dir, &safe);
                    if resolved.is_empty() {
                        continue;
                    }
                    format!("{asset_prefix}{resolved}")
                }
            }
            ("a", "href") => {
                let Some(safe) = sanitize_url(raw_val) else {
                    continue;
                };
                safe
            }
            _ => raw_val.to_string(),
        };

        out.push(' ');
        out.push_str(&attr_name);
        out.push_str("=\"");
        push_escaped_attr(out, &clean_val);
        out.push('"');
    }

    out.push('>');
}

/// Extracts a safe subset of readable HTML from an EPUB XHTML chapter via a strict
/// tag/attribute allowlist and rewrites relative `<img src>` URLs to the asset endpoint.
fn sanitize_chapter_html(raw: &str, chapter_dir: &str, asset_prefix: &str) -> String {
    let doc = Html::parse_document(raw);
    let body_sel = Selector::parse("body").unwrap();
    let root_node = doc
        .select(&body_sel)
        .next()
        .map(|b| *b)
        .unwrap_or_else(|| doc.tree.root());

    let mut out = String::with_capacity(raw.len().min(64 * 1024));
    let Some(mut cur) = root_node.first_child() else {
        return out;
    };

    loop {
        let mut descend = false;
        match cur.value() {
            scraper::Node::Text(t) => {
                push_escaped_text(&mut out, t);
            }
            scraper::Node::Element(el) => {
                if !should_drop_subtree(el) {
                    let tag = el.name();
                    if is_allowed_tag(tag) {
                        emit_open_tag(&mut out, el, chapter_dir, asset_prefix);
                        if !is_void_tag(tag) {
                            if cur.first_child().is_some() {
                                descend = true;
                            } else {
                                out.push_str("</");
                                out.push_str(tag);
                                out.push('>');
                            }
                        }
                    } else if cur.first_child().is_some() {
                        descend = true;
                    }
                }
            }
            _ => {}
        }

        if descend {
            if let Some(child) = cur.first_child() {
                cur = child;
                continue;
            }
        }

        let mut finished = false;
        loop {
            if let Some(sib) = cur.next_sibling() {
                cur = sib;
                break;
            }
            match cur.parent() {
                Some(parent) if parent.id() != root_node.id() => {
                    if let Some(el) = parent.value().as_element() {
                        let tag = el.name();
                        if !should_drop_subtree(el) && is_allowed_tag(tag) && !is_void_tag(tag) {
                            out.push_str("</");
                            out.push_str(tag);
                            out.push('>');
                        }
                    }
                    cur = parent;
                }
                _ => {
                    finished = true;
                    break;
                }
            }
        }
        if finished {
            break;
        }
    }

    out
}

pub fn epub_chapter_count(path: &Path) -> anyhow::Result<usize> {
    let file = File::open(path)?;
    let mut zip = ZipArchive::new(file)?;
    let (_, spine) = parse_spine(&mut zip)?;
    Ok(spine.len())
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

    #[test]
    fn sanitize_chapter_html_blocks_xss_payloads_and_dangerous_elements() {
        let raw = r#"<html>
        <head>
            <meta http-equiv="refresh" content="0;url=javascript:alert(0)">
            <base href="https://evil.example/">
            <script>alert('head')</script>
        </head>
        <body>
            <p>Valider Anfang</p>
            <script>alert(1)</script>
            <scr<script>ipt>alert(2)</scr</script>ipt>
            <img src="pic.png" onerror="alert(3)" onload="alert(4)" style="width:expression(alert(5));background:url(javascript:alert(6))">
            <img/src="pic2.png"/onerror="alert(7)">
            <a href="javascript:alert(8)" onclick="alert(9)">Link1</a>
            <a href="  JaVaScRiPt:alert(10)">Link2</a>
            <a href="java&#x09;script:alert(11)">Link3</a>
            <a href="vbscript:msgbox(12)">Link4</a>
            <iframe src="https://evil.example/frame" srcdoc="<script>alert(13)</script>">Fallback</iframe>
            <svg onload="alert(14)"><circle cx="10" cy="10" r="5"/><script>alert(15)</script><text>SvgText</text></svg>
            <object data="evil.swf"><param name="x" value="y"></object>
            <embed src="evil.swf">
            <form action="https://evil.example"><input type="password" value="pw"><button>Send</button></form>
            <style>body { background: url(javascript:alert(16)); }</style>
            <math><mtext><style><!--</style><img title="--><img src=1 onerror=alert(17)>"></mtext></math>
            <noscript><img src="x" onerror="alert(18)"></noscript>
            <!-- <script>alert(19)</script> -->
            <p>Valides Ende</p>
        </body></html>"#;

        let sanitized = sanitize_chapter_html(raw, "OEBPS/ch", "/api/books/1/files/2/asset/");
        let lower = sanitized.to_ascii_lowercase();

        for forbidden in [
            "<script",
            "<iframe",
            "<svg",
            "<object",
            "<embed",
            "<form",
            "<input",
            "<button",
            "<meta",
            "<base",
            "<style",
            "<math",
            "<noscript",
            "onerror",
            "onload",
            "onclick",
            "expression(",
            "javascript:",
            "vbscript:",
            "alert(1)",
            "alert('head')",
            "alert(3)",
            "alert(8)",
            "alert(14)",
            "alert(16)",
            "alert(17)",
            "alert(18)",
            "alert(19)",
            "msgbox(",
            "svgtext",
            "fallback",
            "srcdoc",
            "<!--",
        ] {
            assert!(
                !lower.contains(forbidden),
                "forbidden payload `{forbidden}` leaked into output: {sanitized}"
            );
        }

        assert!(sanitized.contains("<p>Valider Anfang</p>"));
        assert!(sanitized.contains("<p>Valides Ende</p>"));
        assert!(sanitized.contains("<a>Link1</a>"));
        assert!(sanitized.contains("<a>Link2</a>"));
        assert!(sanitized.contains("<a>Link3</a>"));
        assert!(sanitized.contains("<a>Link4</a>"));
        assert!(sanitized.contains(r#"<img src="/api/books/1/files/2/asset/OEBPS/ch/pic.png">"#));
    }

    #[test]
    fn sanitize_chapter_html_validates_href_and_src_urls() {
        let raw = r##"<html><body>
            <img src="../images/cover.png" alt="Cover">
            <img src="data:image/png;base64,iVBORw0KGgo=" alt="Png">
            <img src="data:image/jpeg;base64,/9j/4AAQ" alt="Jpg">
            <img src="data:image/jpg;base64,AAAA" alt="Jpg2">
            <img src="data:image/gif;base64,R0lGODlh" alt="Gif">
            <img src="data:image/webp;base64,UklGRg==" alt="Webp">
            <img src="data:image/svg+xml;base64,PHN2Zz4=" alt="SvgData">
            <img src="data:image/png,<svg onload=alert(1)>" alt="NonB64">
            <img src="data:text/html,<script>alert(1)</script>" alt="HtmlData">
            <img src="https://evil.example/tracker.png" alt="Remote">
            <img src="//evil.example/proto.png" alt="ProtoRel">
            <a href="#fn1">Fussnote</a>
            <a href="chapter2.xhtml#sec1">Weiter</a>
            <a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">BadDataLink</a>
            <a href="https://evil.example/phish">ExternalLink</a>
        </body></html>"##;

        let sanitized = sanitize_chapter_html(raw, "OEBPS/text", "/api/books/1/files/2/asset/");

        assert!(sanitized.contains(
            r#"<img alt="Cover" src="/api/books/1/files/2/asset/OEBPS/images/cover.png">"#
        ));
        assert!(sanitized.contains(r#"<img alt="Png" src="data:image/png;base64,iVBORw0KGgo=">"#));
        assert!(sanitized.contains(r#"<img alt="Jpg" src="data:image/jpeg;base64,/9j/4AAQ">"#));
        assert!(sanitized.contains(r#"<img alt="Jpg2" src="data:image/jpg;base64,AAAA">"#));
        assert!(sanitized.contains(r#"<img alt="Gif" src="data:image/gif;base64,R0lGODlh">"#));
        assert!(sanitized.contains(r#"<img alt="Webp" src="data:image/webp;base64,UklGRg==">"#));

        assert!(sanitized.contains(r#"<img alt="SvgData">"#));
        assert!(sanitized.contains(r#"<img alt="NonB64">"#));
        assert!(sanitized.contains(r#"<img alt="HtmlData">"#));
        assert!(sanitized.contains(r#"<img alt="Remote">"#));
        assert!(sanitized.contains(r#"<img alt="ProtoRel">"#));
        assert!(!sanitized.contains("evil.example"));
        assert!(!sanitized.contains("svg+xml"));
        assert!(!sanitized.contains("text/html"));

        assert!(sanitized.contains(r##"<a href="#fn1">Fussnote</a>"##));
        assert!(sanitized.contains(r#"<a href="chapter2.xhtml#sec1">Weiter</a>"#));
        assert!(sanitized.contains("<a>BadDataLink</a>"));
        assert!(sanitized.contains("<a>ExternalLink</a>"));
    }

    #[test]
    fn sanitize_chapter_html_preserves_valid_epub_markup_and_text() {
        let raw = r#"<html><body>
            <section id="ch1" class="chapter" lang="de" dir="ltr">
                <header><h1>Kapitel 1</h1><h2>Untertitel</h2></header>
                <p>Ein Absatz mit <em>betontem</em>, <strong>starkem</strong>, <b>fettem</b>, <i>kursivem</i>,
                <u>unterstrichenem</u>, <s>gestrichenem</s>, <sub>tief</sub> und <sup>hoch</sup> Text.</p>
                <blockquote title="Zitat"><p>Wortlaut <q>innen</q> mit <cite>Quelle</cite>.</p></blockquote>
                <pre><code>5 &lt; 6 &amp; 7 &gt; 4</code></pre>
                <ul><li>Eins</li><li>Zwei</li></ul>
                <ol><li>Erstens</li></ol>
                <dl><dt>Begriff</dt><dd>Erklaerung</dd></dl>
                <table>
                    <caption>Tabelle</caption>
                    <thead><tr><th scope="col" colspan="2">Kopf</th></tr></thead>
                    <tbody><tr><td rowspan="1" headers="c1">Wert</td><td><mark>Markiert</mark></td></tr></tbody>
                    <tfoot><tr><td>Fuss</td><td>Ende</td></tr></tfoot>
                </table>
                <figure><figcaption><small>Bildunterschrift</small></figcaption></figure>
                <p><abbr title="zum Beispiel">z. B.</abbr> <ruby>漢<rt>かん</rt><rp>(</rp></ruby><br></p><hr>
                <main><font size="4">Entwickelter Wrapper-Text</font></main>
            </section>
        </body></html>"#;

        let sanitized = sanitize_chapter_html(raw, "OEBPS", "/api/books/1/files/2/asset/");

        for expected in [
            r#"<section class="chapter" dir="ltr" id="ch1" lang="de">"#,
            "<header><h1>Kapitel 1</h1><h2>Untertitel</h2></header>",
            "<em>betontem</em>",
            "<strong>starkem</strong>",
            "<b>fettem</b>",
            "<i>kursivem</i>",
            "<u>unterstrichenem</u>",
            "<s>gestrichenem</s>",
            "<sub>tief</sub>",
            "<sup>hoch</sup>",
            r#"<blockquote title="Zitat"><p>Wortlaut <q>innen</q> mit <cite>Quelle</cite>.</p></blockquote>"#,
            "<pre><code>5 &lt; 6 &amp; 7 &gt; 4</code></pre>",
            "<ul><li>Eins</li><li>Zwei</li></ul>",
            "<ol><li>Erstens</li></ol>",
            "<dl><dt>Begriff</dt><dd>Erklaerung</dd></dl>",
            "<caption>Tabelle</caption>",
            r#"<th colspan="2" scope="col">Kopf</th>"#,
            r#"<td headers="c1" rowspan="1">Wert</td>"#,
            "<mark>Markiert</mark>",
            "<figure><figcaption><small>Bildunterschrift</small></figcaption></figure>",
            r#"<abbr title="zum Beispiel">z. B.</abbr>"#,
            "<ruby>漢<rt>かん</rt><rp>(</rp></ruby><br></p><hr>",
            "Entwickelter Wrapper-Text",
            "</section>",
        ] {
            assert!(
                sanitized.contains(expected),
                "expected `{expected}` in sanitized output: {sanitized}"
            );
        }

        assert!(!sanitized.contains("<main"));
        assert!(!sanitized.contains("<font"));
        assert!(!sanitized.contains("size="));
    }
}

