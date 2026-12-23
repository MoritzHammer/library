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

/// Textinhalt eines XML-Ereignisses. Entitäten wie `&amp;` oder `&#228;` liefert quick-xml als eigenes
/// Ereignis; unbekannte (z. B. `&nbsp;`) bleiben wörtlich stehen. Reader deshalb ohne `trim_text` verwenden,
/// sonst verschwinden Leerzeichen neben Entitäten.
pub(crate) fn xml_text(ev: &quick_xml::events::Event) -> Option<String> {
    use quick_xml::{escape::resolve_predefined_entity, events::Event};
    match ev {
        Event::Text(t) => Some(t.decode().map(|c| c.into_owned()).unwrap_or_else(|_| String::from_utf8_lossy(t).into_owned())),
        Event::CData(t) => Some(String::from_utf8_lossy(t).into_owned()),
        Event::GeneralRef(r) => {
            if let Ok(Some(c)) = r.resolve_char_ref() {
                return Some(c.to_string());
            }
            let name = String::from_utf8_lossy(r).into_owned();
            Some(resolve_predefined_entity(&name).map(str::to_string).unwrap_or_else(|| format!("&{name};")))
        }
        _ => None,
    }
}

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

/// Erkennt abgeschnittene Dateien, etwa aus einem abgebrochenen Kopiervorgang.
pub fn is_complete(path: &Path, format: Format) -> bool {
    match format {
        Format::Epub => std::fs::File::open(path).ok().is_some_and(|f| zip::ZipArchive::new(f).is_ok()),
        Format::Mobi | Format::Azw3 => mobi::is_complete(path),
    }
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

#[cfg(test)]
mod xml_tests {
    use std::io::Write;

    /// Entitäten im Titel und Autor müssen samt Leerzeichen erhalten bleiben.
    #[test]
    fn epub_metadata_keeps_entities_and_spaces() {
        let path = std::env::temp_dir().join(format!("lib_xml_{}.epub", crate::util::new_id()));
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&path).unwrap());
        let opts = zip::write::SimpleFileOptions::default();
        zip.start_file("META-INF/container.xml", opts).unwrap();
        zip.write_all(br#"<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#).unwrap();
        zip.start_file("content.opf", opts).unwrap();
        zip.write_all(
            r#"<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata>
              <dc:title>
                Krieg &amp; Frieden &#8211; Band&#160;1
              </dc:title>
              <dc:creator>M&#xFC;ller &amp; S&#246;hne</dc:creator>
              <dc:publisher><![CDATA[A & B]]></dc:publisher>
              <dc:description>Ein&nbsp;Text</dc:description>
            </metadata><manifest><item id="c" href="a&amp;b.xhtml" media-type="application/xhtml+xml"/></manifest>
            <spine><itemref idref="c"/></spine></package>"#
                .as_bytes(),
        )
        .unwrap();
        zip.finish().unwrap();
        let meta = super::epub::extract(&path, 1800).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(meta.title.as_deref(), Some("Krieg & Frieden \u{2013} Band\u{a0}1"));
        assert!(meta.authors.iter().any(|a| a.contains("Müller")), "{:?}", meta.authors);
        assert_eq!(meta.publisher.as_deref(), Some("A & B"));
        assert!(meta.description.unwrap().contains("Text"));
    }
}
