//! Inhaltsverzeichnis und Seiten im EPUB: Textlänge je Kapitel und, falls vorhanden, die Seitenzahlen der gedruckten Ausgabe.
//! Der Reader rechnet damit zwischen Seite und Textstelle um.

use std::collections::HashMap;

use super::*;

#[derive(Debug, Serialize)]
pub struct ReaderToc {
    pub book_title: String,
    pub total_chapters: usize,
    pub chapters: Vec<ChapterEntry>,
    /// Beginn der gedruckten Seiten, falls das EPUB eine Seitenliste enthält.
    pub pages: Vec<PageStart>,
}

#[derive(Debug, Serialize)]
pub struct ChapterEntry {
    pub index: usize,
    pub title: String,
    /// Länge des normalisierten Kapiteltexts in Zeichen.
    pub chars: usize,
}

/// Beginn einer gedruckten Seite: Kapitel und Anteil (0 bis 1) des Kapiteltexts davor.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct PageStart {
    pub page: i64,
    pub chapter: usize,
    pub at: f64,
}

/// Ziel eines Eintrags der Seitenliste: Seitenzahl, Datei im EPUB und Anker darin.
#[derive(Debug, PartialEq)]
struct PageTarget {
    page: i64,
    file: String,
    anchor: String,
}

fn page_target(label: &str, href: &str, base_dir: &str) -> Option<PageTarget> {
    // Vorspann mit römischen Zahlen zählt nicht zu den Buchseiten.
    let page = label.trim().parse::<i64>().ok().filter(|p| (1..=100_000).contains(p))?;
    let anchor = href.split_once('#').map(|(_, a)| percent_decode(a)).unwrap_or_default();
    Some(PageTarget { page, file: resolve_rel(base_dir, href), anchor })
}

/// EPUB 3: `<nav epub:type="page-list">` im Navigationsdokument.
fn nav_targets(nav: &str, base_dir: &str) -> Vec<PageTarget> {
    let (Ok(navs), Ok(links)) = (Selector::parse("nav"), Selector::parse("a[href]")) else {
        return Vec::new();
    };
    let doc = Html::parse_document(nav);
    doc.select(&navs)
        .filter(|n| {
            n.value().attr("epub:type").is_some_and(|t| t.split_whitespace().any(|p| p == "page-list"))
                || n.value().attr("role") == Some("doc-pagelist")
        })
        .flat_map(|n| n.select(&links))
        .filter_map(|a| page_target(&a.text().collect::<String>(), a.value().attr("href")?, base_dir))
        .collect()
}

/// EPUB 2: `<pageList>` in der NCX-Datei.
fn ncx_targets(ncx: &[u8], base_dir: &str) -> Vec<PageTarget> {
    let mut reader = Reader::from_reader(ncx);
    let mut buf = Vec::new();
    let mut out = Vec::new();
    let mut in_target = false;
    let mut label = String::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) if e.local_name().as_ref() == b"pageTarget" => {
                in_target = true;
                label.clear();
            }
            Ok(Event::End(e)) if e.local_name().as_ref() == b"pageTarget" => in_target = false,
            Ok(ev @ (Event::Text(_) | Event::CData(_))) if in_target => {
                label.push_str(&crate::ebook::xml_text(&ev).unwrap_or_default());
            }
            Ok(Event::Empty(e)) | Ok(Event::Start(e)) if in_target && e.local_name().as_ref() == b"content" => {
                out.extend(attr(&e, b"src").and_then(|src| page_target(&label, &src, base_dir)));
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    out
}

/// Seitenliste des EPUBs. Leer, wenn es keine hat.
fn page_targets(zip: &mut ZipArchive<File>) -> Vec<PageTarget> {
    let Ok(opf_path) = find_opf(zip) else { return Vec::new() };
    let Ok(opf) = read_entry(zip, &opf_path) else { return Vec::new() };
    let dir_of = |p: &str| p.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();
    let base_dir = dir_of(&opf_path);
    let (mut nav, mut ncx) = (None, None);
    let mut reader = Reader::from_reader(opf.as_slice());
    let mut buf = Vec::new();
    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Empty(e)) | Ok(Event::Start(e)) if e.local_name().as_ref() == b"item" => {
                let path = resolve_rel(&base_dir, &attr(&e, b"href").unwrap_or_default());
                if attr(&e, b"properties").is_some_and(|p| p.split_whitespace().any(|x| x == "nav")) {
                    nav = Some(path);
                } else if attr(&e, b"media-type").as_deref() == Some("application/x-dtbncx+xml") {
                    ncx = Some(path);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }
    if let Some((path, bytes)) = nav.and_then(|p| read_entry(zip, &p).ok().map(|b| (p, b))) {
        let targets = nav_targets(&String::from_utf8_lossy(&bytes), &dir_of(&path));
        if !targets.is_empty() {
            return targets;
        }
    }
    ncx.and_then(|p| read_entry(zip, &p).ok().map(|b| ncx_targets(&b, &dir_of(&p)))).unwrap_or_default()
}

/// Sammelt beim Durchgang durch die Kapitel, wo jede gedruckte Seite beginnt.
struct PageIndex {
    by_file: HashMap<String, Vec<(i64, String)>>,
    starts: Vec<PageStart>,
}

impl PageIndex {
    fn new(targets: Vec<PageTarget>) -> Self {
        let mut by_file: HashMap<String, Vec<(i64, String)>> = HashMap::new();
        for t in targets {
            by_file.entry(t.file).or_default().push((t.page, t.anchor));
        }
        Self { by_file, starts: Vec::new() }
    }

    /// `html` ist das bereinigte Kapitel, `text` sein normalisierter Text.
    fn add_chapter(&mut self, chapter: usize, file: &str, html: &str, text: &ChapterText) {
        let total = text.chars.len().max(1) as f64;
        for (page, anchor) in self.by_file.remove(file).unwrap_or_default() {
            let pos = if anchor.is_empty() {
                0
            } else {
                let mut id = String::from(" id=\"");
                push_escaped_attr(&mut id, &anchor);
                id.push('"');
                // Anker, die beim Bereinigen wegfallen, lassen nur diese Seite aus.
                let Some(byte) = html.find(&id) else { continue };
                text.spans.iter().position(|s| s.is_some_and(|(start, _)| start >= byte)).unwrap_or(text.chars.len())
            };
            self.starts.push(PageStart { page, chapter, at: pos as f64 / total });
        }
    }

    /// Aufsteigend in Seite und Textstelle. Listen, die durcheinander laufen, taugen nicht zum Umrechnen.
    fn finish(mut self) -> Vec<PageStart> {
        self.starts.sort_by_key(|s| s.page);
        self.starts.dedup_by_key(|s| s.page);
        let ordered = self.starts.windows(2).all(|w| (w[0].chapter, w[0].at) <= (w[1].chapter, w[1].at));
        if ordered { self.starts } else { Vec::new() }
    }
}

pub fn load_toc(path: &Path) -> anyhow::Result<ReaderToc> {
    let file = File::open(path)?;
    let mut zip = ZipArchive::new(file)?;
    let (book_title, spine) = parse_spine(&mut zip)?;
    let mut pages = PageIndex::new(page_targets(&mut zip));
    let mut chapters = Vec::with_capacity(spine.len());
    for (idx, entry) in spine.iter().enumerate() {
        let raw = read_entry(&mut zip, &entry.resolved)
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .unwrap_or_default();
        let html = sanitize_chapter_html(&raw, "", "");
        let text = analyze_chapter(&html);
        pages.add_chapter(idx, &entry.resolved, &html, &text);
        chapters.push(ChapterEntry { index: idx, title: infer_chapter_title(&raw, idx), chars: text.chars.len() });
    }
    Ok(ReaderToc {
        book_title,
        total_chapters: chapters.len(),
        chapters,
        pages: pages.finish(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{write::SimpleFileOptions, ZipWriter};

    fn epub(nav_item: &str, extra: (&str, &str)) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("library_pages_{}.epub", crate::util::new_id()));
        let mut z = ZipWriter::new(File::create(&path).unwrap());
        let opf = format!(
            r#"<package><metadata><title>Seiten</title></metadata><manifest>
            <item id="a" href="text/a.xhtml" media-type="application/xhtml+xml"/>
            <item id="b" href="text/b.xhtml" media-type="application/xhtml+xml"/>{nav_item}</manifest>
            <spine><itemref idref="a"/><itemref idref="b"/></spine></package>"#
        );
        for (name, body) in [
            ("OEBPS/content.opf", opf.as_str()),
            ("OEBPS/text/a.xhtml", r#"<html><body><p><span id="p1"></span>12345<span id="p2"></span>67890</p></body></html>"#),
            ("OEBPS/text/b.xhtml", r#"<html><body><p>abcd</p></body></html>"#),
            extra,
        ] {
            z.start_file(name, SimpleFileOptions::default()).unwrap();
            z.write_all(body.as_bytes()).unwrap();
        }
        z.finish().unwrap();
        path
    }

    fn expected() -> Vec<PageStart> {
        vec![
            PageStart { page: 1, chapter: 0, at: 0.0 },
            PageStart { page: 2, chapter: 0, at: 0.5 },
            PageStart { page: 3, chapter: 1, at: 0.0 },
        ]
    }

    #[test]
    fn toc_has_text_lengths_and_epub3_page_list() {
        let nav = r#"<html xmlns:epub="http://www.idpf.org/2007/ops"><body>
            <nav epub:type="toc"><a href="text/a.xhtml">1</a></nav>
            <nav epub:type="page-list"><ol><li><a href="text/a.xhtml">iv</a></li><li><a href="text/a.xhtml#p1">1</a></li>
            <li><a href="text/a.xhtml#p2">2</a></li><li><a href="text/b.xhtml">3</a></li></ol></nav></body></html>"#;
        let path = epub(
            r#"<item id="n" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>"#,
            ("OEBPS/nav.xhtml", nav),
        );
        let toc = load_toc(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(toc.chapters.iter().map(|c| c.chars).collect::<Vec<_>>(), [10, 4]);
        assert_eq!(toc.pages, expected());
    }

    #[test]
    fn toc_reads_epub2_page_list() {
        let ncx = r#"<ncx><navMap><navPoint><navLabel><text>9</text></navLabel><content src="text/b.xhtml"/></navPoint></navMap><pageList>
            <pageTarget value="1"><navLabel><text>1</text></navLabel><content src="text/a.xhtml#p1"/></pageTarget>
            <pageTarget value="2"><navLabel><text>2</text></navLabel><content src="text/a.xhtml#p2"/></pageTarget>
            <pageTarget value="3"><navLabel><text>3</text></navLabel><content src="text/b.xhtml"/></pageTarget></pageList></ncx>"#;
        let path = epub(
            r#"<item id="n" href="toc.ncx" media-type="application/x-dtbncx+xml"/>"#,
            ("OEBPS/toc.ncx", ncx),
        );
        let toc = load_toc(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(toc.pages, expected());
    }

    #[test]
    fn page_lists_out_of_order_are_ignored() {
        let text = analyze_chapter("<p>abc</p>");
        let target = |page, file: &str| PageTarget { page, file: file.into(), anchor: String::new() };
        let mut index = PageIndex::new(vec![target(1, "b"), target(2, "a")]);
        index.add_chapter(0, "a", "<p>abc</p>", &text);
        index.add_chapter(1, "b", "<p>abc</p>", &text);
        assert!(index.finish().is_empty());
    }
}
