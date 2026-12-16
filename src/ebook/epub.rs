use std::{fs::File, io::Read, path::Path};

use anyhow::{anyhow, Context};
use quick_xml::{events::Event, Reader};
use zip::ZipArchive;

use super::ExtractedMeta;
use crate::util::{normalize_isbn, strip_html};

const MAX_ENTRY_BYTES: u64 = 30 * 1024 * 1024;

struct ManifestItem {
    id: String,
    href: String,
    media_type: String,
    properties: String,
}

pub(crate) fn read_entry(zip: &mut ZipArchive<File>, name: &str) -> anyhow::Result<Vec<u8>> {
    let entry = zip.by_name(name).with_context(|| format!("missing entry {name}"))?;
    let mut buf = Vec::with_capacity(entry.size().min(MAX_ENTRY_BYTES) as usize);
    entry.take(MAX_ENTRY_BYTES).read_to_end(&mut buf)?;
    Ok(buf)
}

fn attr(e: &quick_xml::events::BytesStart, name: &[u8]) -> Option<String> {
    e.attributes()
        .flatten()
        .find(|a| a.key.local_name().as_ref() == name)
        .and_then(|a| a.unescape_value().ok().map(|v| v.into_owned()))
}

/// Resolves `href` relative to the directory of the OPF file and decodes %XX.
pub(crate) fn resolve(base_dir: &str, href: &str) -> String {
    let href = href.split('#').next().unwrap_or(href);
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

pub(crate) fn find_opf_path(zip: &mut ZipArchive<File>) -> anyhow::Result<String> {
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
    // Some broken files lack container.xml: take the first .opf entry.
    (0..zip.len())
        .filter_map(|i| zip.by_index(i).ok().map(|f| f.name().to_string()))
        .find(|n| n.to_ascii_lowercase().ends_with(".opf"))
        .ok_or_else(|| anyhow!("no OPF package document found"))
}

pub fn extract(path: &Path, page_chars: usize) -> anyhow::Result<ExtractedMeta> {
    let file = File::open(path)?;
    let mut zip = ZipArchive::new(file).context("not a valid EPUB (zip) file")?;
    let opf_path = find_opf_path(&mut zip)?;
    let opf = read_entry(&mut zip, &opf_path)?;
    let base_dir = opf_path.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();

    let mut meta = ExtractedMeta::default();
    let mut manifest: Vec<ManifestItem> = Vec::new();
    let mut spine: Vec<String> = Vec::new();
    let mut cover_meta_id: Option<String> = None;
    let mut identifiers: Vec<String> = Vec::new();

    let mut reader = Reader::from_reader(opf.as_slice());
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    let mut current: Option<Vec<u8>> = None;
    let mut text = String::new();

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let name = e.local_name().as_ref().to_vec();
                match name.as_slice() {
                    b"title" | b"creator" | b"identifier" | b"publisher" | b"date" | b"language"
                    | b"description" | b"subject" => {
                        current = Some(name);
                        text.clear();
                    }
                    b"meta" => handle_meta(&e, &mut meta, &mut cover_meta_id, &mut current, &mut text),
                    _ => {}
                }
            }
            Ok(Event::Empty(e)) => match e.local_name().as_ref() {
                b"item" => manifest.push(ManifestItem {
                    id: attr(&e, b"id").unwrap_or_default(),
                    href: attr(&e, b"href").unwrap_or_default(),
                    media_type: attr(&e, b"media-type").unwrap_or_default(),
                    properties: attr(&e, b"properties").unwrap_or_default(),
                }),
                b"itemref" => {
                    if let Some(id) = attr(&e, b"idref") {
                        spine.push(id);
                    }
                }
                b"meta" => {
                    let mut ignore_current = None;
                    let mut ignore_text = String::new();
                    handle_meta(&e, &mut meta, &mut cover_meta_id, &mut ignore_current, &mut ignore_text);
                }
                _ => {}
            },
            Ok(Event::Text(t)) => {
                if current.is_some() {
                    let s = t.unescape().map(|c| c.into_owned()).unwrap_or_else(|_| {
                        String::from_utf8_lossy(&t.into_inner()).into_owned()
                    });
                    text.push_str(&s);
                }
            }
            Ok(Event::CData(t)) => {
                if current.is_some() {
                    text.push_str(&String::from_utf8_lossy(&t.into_inner()));
                }
            }
            Ok(Event::End(e)) => {
                let name = e.local_name().as_ref().to_vec();
                if current.as_deref() == Some(name.as_slice()) {
                    let value = text.trim().to_string();
                    if !value.is_empty() {
                        apply_field(&mut meta, &mut identifiers, &name, value);
                    }
                    current = None;
                    text.clear();
                }
            }
            Ok(Event::Eof) => break,
            Err(err) => {
                tracing::warn!(error = %err, "OPF parse error, using partial metadata");
                break;
            }
            _ => {}
        }
        buf.clear();
    }

    meta.isbn = identifiers.iter().find_map(|id| normalize_isbn(id).map(|(i13, _)| i13));

    // Cover: EPUB 3 property, EPUB 2 <meta name="cover">, then a name heuristic.
    let cover_item = manifest
        .iter()
        .find(|i| i.properties.split_whitespace().any(|p| p == "cover-image"))
        .or_else(|| cover_meta_id.as_ref().and_then(|cid| manifest.iter().find(|i| &i.id == cid)))
        .or_else(|| {
            manifest.iter().find(|i| {
                i.media_type.starts_with("image/")
                    && (i.id.to_ascii_lowercase().contains("cover") || i.href.to_ascii_lowercase().contains("cover"))
            })
        });
    if let Some(item) = cover_item {
        if item.media_type.starts_with("image/") || item.media_type.is_empty() {
            meta.cover = read_entry(&mut zip, &resolve(&base_dir, &item.href)).ok();
        }
    }

    // Page estimate from the visible text of all spine documents.
    let mut chars: usize = 0;
    for idref in &spine {
        let Some(item) = manifest.iter().find(|i| &i.id == idref) else { continue };
        if !(item.media_type.contains("html") || item.media_type.contains("xml")) {
            continue;
        }
        if let Ok(bytes) = read_entry(&mut zip, &resolve(&base_dir, &item.href)) {
            chars += strip_html(&String::from_utf8_lossy(&bytes)).chars().count();
        }
    }
    if chars > 0 {
        meta.estimated_pages = Some(((chars as f64) / page_chars as f64).ceil().max(1.0) as i64);
    }

    Ok(meta)
}

fn handle_meta(
    e: &quick_xml::events::BytesStart,
    meta: &mut ExtractedMeta,
    cover_meta_id: &mut Option<String>,
    current: &mut Option<Vec<u8>>,
    text: &mut String,
) {
    let name = attr(e, b"name").unwrap_or_default();
    let content = attr(e, b"content");
    match (name.as_str(), content) {
        ("cover", Some(c)) => *cover_meta_id = Some(c),
        ("calibre:series", Some(c)) => meta.series = Some(c),
        ("calibre:series_index", Some(c)) => meta.series_index = c.parse().ok(),
        _ => {
            // EPUB 3: <meta property="belongs-to-collection">Series</meta>
            if attr(e, b"property").as_deref() == Some("belongs-to-collection") {
                *current = Some(b"collection".to_vec());
                text.clear();
            }
        }
    }
}

fn apply_field(meta: &mut ExtractedMeta, identifiers: &mut Vec<String>, name: &[u8], value: String) {
    match name {
        b"title" if meta.title.is_none() => meta.title = Some(value),
        b"creator" => {
            if !meta.authors.contains(&value) {
                meta.authors.push(value);
            }
        }
        b"identifier" => identifiers.push(value),
        b"publisher" if meta.publisher.is_none() => meta.publisher = Some(value),
        b"date" if meta.published_date.is_none() => {
            // Keep YYYY or YYYY-MM-DD, drop time parts.
            meta.published_date = Some(value.chars().take(10).collect());
        }
        b"language" if meta.language.is_none() => meta.language = Some(value.to_ascii_lowercase()),
        b"description" if meta.description.is_none() => {
            let d = strip_html(&value);
            if !d.is_empty() {
                meta.description = Some(d);
            }
        }
        b"subject" => meta.subjects.push(value),
        b"collection" if meta.series.is_none() => meta.series = Some(value),
        _ => {}
    }
}
