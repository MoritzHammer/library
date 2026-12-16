//! Metadata extraction from e-book files.
//!
//! EPUB is parsed directly (zip + OPF XML), MOBI/AZW3 via the PalmDB, MOBI and
//! EXTH headers. Both run synchronously and are called via `spawn_blocking`.

pub mod convert;
pub(crate) mod epub;
pub mod epub_repair;
pub mod epub_write;
pub(crate) mod mobi;

use std::{io::Read, path::Path};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Epub,
    Mobi,
    Azw3,
}

impl Format {
    pub fn as_str(self) -> &'static str {
        match self {
            Format::Epub => "epub",
            Format::Mobi => "mobi",
            Format::Azw3 => "azw3",
        }
    }

    pub fn mime(self) -> &'static str {
        match self {
            Format::Epub => "application/epub+zip",
            Format::Mobi => "application/x-mobipocket-ebook",
            Format::Azw3 => "application/vnd.amazon.ebook",
        }
    }
}

#[derive(Debug, Default, Clone)]
pub struct ExtractedMeta {
    pub title: Option<String>,
    pub authors: Vec<String>,
    pub isbn: Option<String>,
    pub publisher: Option<String>,
    pub published_date: Option<String>,
    pub language: Option<String>,
    pub description: Option<String>,
    pub subjects: Vec<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub cover: Option<Vec<u8>>,
    pub estimated_pages: Option<i64>,
}

/// Detects the format from the file content, falling back to the extension
/// to tell MOBI and AZW3 apart (both use the BOOKMOBI signature).
pub fn detect(path: &Path, original_name: &str) -> Option<Format> {
    let mut head = [0u8; 68];
    let mut file = std::fs::File::open(path).ok()?;
    let n = file.read(&mut head).ok()?;
    let ext = Path::new(original_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();

    if n >= 4 && &head[..4] == b"PK\x03\x04" {
        return Some(Format::Epub);
    }
    if n >= 68 && (&head[60..68] == b"BOOKMOBI" || &head[60..68] == b"TEXtREAd") {
        return Some(if ext == "azw3" || ext == "azw" { Format::Azw3 } else { Format::Mobi });
    }
    None
}

pub fn extract(path: &Path, format: Format, page_chars: usize) -> anyhow::Result<ExtractedMeta> {
    let mut meta = match format {
        Format::Epub => epub::extract(path, page_chars)?,
        Format::Mobi | Format::Azw3 => mobi::extract(path, page_chars)?,
    };
    // Discard covers that are not decodable images (broken files happen).
    if let Some(cover) = &meta.cover {
        if image::guess_format(cover).is_err() {
            meta.cover = None;
        }
    }
    Ok(meta)
}
