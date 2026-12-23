//! Minimal MOBI / AZW3 metadata reader (PalmDB + MOBI header + EXTH records).

use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use anyhow::{bail, Context};

use super::ExtractedMeta;
use crate::util::{normalize_isbn, strip_html};

/// Gelesen werden nur Kopf, erster Datensatz und Cover, nie die ganze Datei (Mangas haben oft 300 MB).
const MAX_RECORD_BYTES: u64 = 32 * 1024 * 1024;

fn read_range(file: &mut File, start: u64, end: u64) -> Option<Vec<u8>> {
    if end < start || end - start > MAX_RECORD_BYTES {
        return None;
    }
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = Vec::new();
    file.take(end - start).read_to_end(&mut buf).ok()?;
    (buf.len() as u64 == end - start).then_some(buf)
}

/// Dateigröße und Startpositionen aller Datensätze aus dem PalmDB-Kopf.
fn record_offsets(file: &mut File) -> anyhow::Result<(u64, Vec<u64>)> {
    let size = file.metadata()?.len();
    let head = read_range(file, 0, 78).context("truncated PalmDB header")?;
    if head.get(60..68) != Some(b"BOOKMOBI".as_slice()) {
        bail!("not a MOBI file");
    }
    let count = u16_at(&head, 76).context("truncated PalmDB header")? as usize;
    let list = read_range(file, 78, 78 + count as u64 * 8).context("truncated record list")?;
    Ok((size, (0..count).filter_map(|i| u32_at(&list, i * 8)).map(u64::from).collect()))
}

/// `false`, wenn Datensätze hinter dem Dateiende liegen, die Datei also abgeschnitten ist.
pub fn is_complete(path: &Path) -> bool {
    File::open(path)
        .ok()
        .and_then(|mut f| record_offsets(&mut f).ok())
        .is_some_and(|(size, offsets)| offsets.iter().all(|&o| o < size))
}

fn u16_at(b: &[u8], off: usize) -> Option<u16> {
    b.get(off..off + 2).map(|s| u16::from_be_bytes([s[0], s[1]]))
}

fn u32_at(b: &[u8], off: usize) -> Option<u32> {
    b.get(off..off + 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]]))
}

pub fn extract(path: &Path, page_chars: usize) -> anyhow::Result<ExtractedMeta> {
    let mut file = File::open(path)?;
    let (size, offsets) = record_offsets(&mut file)?;
    let mut record = |idx: usize| -> Option<Vec<u8>> {
        let start = *offsets.get(idx)?;
        let end = offsets.get(idx + 1).copied().unwrap_or(size);
        read_range(&mut file, start, end)
    };

    let r0 = record(0).context("missing record 0")?;
    let r0 = r0.as_slice();
    if r0.get(16..20) != Some(b"MOBI".as_slice()) {
        bail!("missing MOBI header");
    }
    let text_length = u32_at(r0, 4).unwrap_or(0) as usize;
    let header_len = u32_at(r0, 20).unwrap_or(0) as usize;
    let encoding = u32_at(r0, 28).unwrap_or(65001);
    let full_name_off = u32_at(r0, 84).unwrap_or(0) as usize;
    let full_name_len = u32_at(r0, 88).unwrap_or(0) as usize;
    let first_image = u32_at(r0, 108).unwrap_or(u32::MAX);
    let exth_flags = u32_at(r0, 128).unwrap_or(0);

    let decode = |bytes: &[u8]| -> String {
        if encoding == 1252 {
            encoding_rs::WINDOWS_1252.decode(bytes).0.trim().to_string()
        } else {
            String::from_utf8_lossy(bytes).trim().to_string()
        }
    };

    let mut meta = ExtractedMeta::default();
    if let Some(end) = full_name_off.checked_add(full_name_len) {
        if let Some(name) = r0.get(full_name_off..end) {
            let t = decode(name);
            if !t.is_empty() {
                meta.title = Some(t);
            }
        }
    }

    let mut cover_offset: Option<u32> = None;
    let mut thumb_offset: Option<u32> = None;
    if exth_flags & 0x40 != 0 {
        if let Some(exth) = 16usize.checked_add(header_len) {
            if exth.checked_add(12).is_some_and(|e| e <= r0.len()) && r0.get(exth..exth + 4) == Some(b"EXTH".as_slice()) {
                let count = (u32_at(r0, exth + 8).unwrap_or(0) as usize).min(2048);
                let mut pos = exth + 12;
                for _ in 0..count {
                    let Some(len_off) = pos.checked_add(4) else { break };
                    let (Some(kind), Some(len)) = (u32_at(r0, pos), u32_at(r0, len_off)) else { break };
                    let len = len as usize;
                    if len < 8 {
                        break;
                    }
                    let (Some(p_start), Some(p_end)) = (pos.checked_add(8), pos.checked_add(len)) else { break };
                    let Some(payload) = r0.get(p_start..p_end) else { break };
                    match kind {
                        100 => {
                            let a = decode(payload);
                            if !a.is_empty() && !meta.authors.contains(&a) {
                                meta.authors.push(a);
                            }
                        }
                        101 => meta.publisher = Some(decode(payload)).filter(|s| !s.is_empty()),
                        103 => meta.description = Some(strip_html(&decode(payload))).filter(|s| !s.is_empty()),
                        104 => {
                            if meta.isbn.is_none() {
                                meta.isbn = normalize_isbn(&decode(payload)).map(|(i13, _)| i13);
                            }
                        }
                        105 => meta.subjects.push(decode(payload)),
                        106 => meta.published_date = Some(decode(payload).chars().take(10).collect()),
                        201 => cover_offset = u32_at(payload, 0),
                        202 => thumb_offset = u32_at(payload, 0),
                        503 => meta.title = Some(decode(payload)).filter(|s| !s.is_empty()).or(meta.title.take()),
                        524 => meta.language = Some(decode(payload).to_ascii_lowercase()).filter(|s| !s.is_empty()),
                        _ => {}
                    }
                    pos = p_end;
                }
            }
        }
    }

    if first_image != u32::MAX && first_image != 0 {
        let candidates = [cover_offset, thumb_offset, Some(0)];
        for off in candidates.into_iter().flatten() {
            if off == u32::MAX {
                continue;
            }
            if let Some(rec_idx) = (first_image as usize).checked_add(off as usize) {
                if let Some(img) = record(rec_idx) {
                    if image::guess_format(&img).is_ok() {
                        meta.cover = Some(img);
                        break;
                    }
                }
            }
        }
    }

    if text_length > 0 {
        // The text length includes HTML markup; ~25% overhead is typical.
        let visible = text_length as f64 / 1.25;
        meta.estimated_pages = Some((visible / page_chars as f64).ceil().max(1.0) as i64);
    }

    Ok(meta)
}
