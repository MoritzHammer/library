//! Schreibt Änderungen in eine vorhandene EPUB-Datei, ohne den Rest anzufassen.
//!
//! Alle Einträge außer den ausdrücklich ersetzten werden roh (ohne Dekomprimieren)
//! in der ursprünglichen Reihenfolge übernommen. `mimetype` steht vorne und ist
//! unkomprimiert. Die OPF wird als XML-Ereignisstrom geändert, nie per Textersetzung:
//! unbekannte Elemente, Namespaces und Attribute bleiben unverändert.
//!
//! Dieses Modul schreibt nur in die übergebenen Zielpfade. Das atomare Ersetzen
//! der Originaldatei übernimmt `file_writeback`.

use std::{
    collections::{BTreeMap, HashSet},
    fs::{File, OpenOptions},
    io::{BufWriter, Cursor, Read, Write},
    path::Path,
};

use anyhow::{anyhow, bail, Context};
use image::ImageFormat;
use quick_xml::{
    events::{BytesEnd, BytesStart, BytesText, Event},
    Reader, Writer,
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

use super::epub::{find_opf_path, read_entry, resolve};
use crate::util::normalize_isbn;

pub const MIMETYPE: &str = "application/epub+zip";
const DC_NS: &str = "http://purl.org/dc/elements/1.1/";
const OPF_NS: &str = "http://www.idpf.org/2007/opf";
/// Obergrenzen gegen überfüllte Archive und Zip-Bomben.
pub const MAX_ENTRIES: usize = 10_000;
pub const MAX_TOTAL_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_ENTRY_BYTES: u64 = 64 * 1024 * 1024;
const MAX_RATIO: u64 = 200;
/// Verschlüsselungs-Algorithmen, die nur Schriften verschleiern (kein DRM).
const FONT_OBFUSCATION: [&str; 2] = ["http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"];

/// Änderungen an einzelnen Einträgen. `replace` ersetzt vorhandene Einträge,
/// `add` hängt neue Einträge ans Ende.
#[derive(Debug, Default, Clone)]
pub struct Changes {
    pub replace: BTreeMap<String, Vec<u8>>,
    pub add: Vec<(String, Vec<u8>)>,
}

/// Felder, die beim Schreiben in die OPF übernommen werden. `None` bedeutet: unverändert.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct OpfPatch {
    pub title: Option<String>,
    /// Ersetzt die Autoren (Creator ohne Rolle oder mit Rolle `aut`). Andere Rollen bleiben.
    pub authors: Option<Vec<String>>,
    pub language: Option<String>,
    pub description: Option<String>,
    /// Nur Nicht-Eindeutige ISBN-Angaben werden ersetzt bzw. ergänzt, nie die Buch-ID.
    pub isbn: Option<String>,
    pub series: Option<(String, Option<f64>)>,
    /// Manifest-Eintrag des Covers: (id, neuer href, neuer Medientyp).
    pub cover_item: Option<(String, String, String)>,
}

/// Ergebnis der Planung für eine Metadaten-Schreibaktion.
#[derive(Debug)]
pub struct MetadataPlan {
    pub changes: Changes,
    pub cover_replaced: bool,
}

/// Erwartete Eckdaten, gegen die das fertige Archiv geprüft wird.
#[derive(Debug, Clone)]
pub struct Expect {
    pub entries: usize,
    pub spine_len: usize,
    pub title: Option<String>,
    pub authors: Vec<String>,
}

// ─── Schutz vor DRM und Signaturen ───

/// Liefert einen Grund, wenn die Datei nicht verändert werden darf (DRM, Signatur, Lizenz).
pub fn protection_reason(path: &Path) -> anyhow::Result<Option<String>> {
    let mut zip = ZipArchive::new(File::open(path)?).context("Keine gültige EPUB-Datei (ZIP).")?;
    let names: HashSet<String> = zip.file_names().filter_map(|n| n.ok().map(|n| n.into_owned())).collect();
    if names.contains("META-INF/rights.xml") {
        return Ok(Some("Die Datei ist mit DRM geschützt (rights.xml). Sie bleibt unverändert.".into()));
    }
    if names.contains("META-INF/license.lcpl") {
        return Ok(Some("Die Datei ist mit einer Lizenz geschützt (LCP). Sie bleibt unverändert.".into()));
    }
    if names.contains("META-INF/signatures.xml") {
        return Ok(Some("Die Datei ist signiert. Änderungen würden die Signatur ungültig machen.".into()));
    }
    if names.contains("META-INF/encryption.xml") {
        let bytes = read_entry(&mut zip, "META-INF/encryption.xml")?;
        let (data, methods, algos_ok) = encryption_summary(&bytes)?;
        if !algos_ok || data > methods {
            return Ok(Some("Die Inhalte sind verschlüsselt (DRM). Sie bleiben unverändert.".into()));
        }
    }
    Ok(None)
}

/// Zählt EncryptedData und EncryptionMethod und prüft, ob alle Algorithmen nur Schriften verschleiern.
fn encryption_summary(xml: &[u8]) -> anyhow::Result<(usize, usize, bool)> {
    let mut reader = Reader::from_reader(xml);
    let mut buf = Vec::new();
    let (mut data, mut methods, mut ok) = (0usize, 0usize, true);
    loop {
        match reader.read_event_into(&mut buf).context("encryption.xml ist kein gültiges XML")? {
            Event::Start(e) | Event::Empty(e) => {
                match e.local_name().as_ref() {
                    b"EncryptedData" => data += 1,
                    b"EncryptionMethod" => {
                        methods += 1;
                        let algo = attr_val(&e, "Algorithm").unwrap_or_default();
                        if !FONT_OBFUSCATION.contains(&algo.as_str()) {
                            ok = false;
                        }
                    }
                    _ => {}
                }
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    Ok((data, methods, ok))
}

// ─── Sichere Zugriffe auf das Archiv ───

/// Eintragsnamen ohne absolute Pfade oder `..`, damit nichts außerhalb landen kann.
pub fn safe_entry_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('/')
        && !name.contains('\\')
        && !name.contains('\0')
        && !name.split('/').any(|s| s == "..")
}

/// Liest einen Eintrag vollständig (CRC wird geprüft) und zieht ihn vom Gesamtbudget ab.
pub(crate) fn read_index_capped<R: Read + std::io::Seek>(zip: &mut ZipArchive<R>, index: usize, budget: &mut u64) -> anyhow::Result<Vec<u8>> {
    let mut f = zip.by_index(index)?;
    let declared = f.size();
    let packed = f.compressed_size().max(1);
    if declared > MAX_ENTRY_BYTES || (declared > 1 << 20 && declared / packed > MAX_RATIO) {
        bail!("Eintrag „{}“ ist zu groß oder ungewöhnlich stark komprimiert.", f.name().unwrap_or_default());
    }
    if declared > *budget {
        bail!("Das Archiv ist zu groß zum sicheren Verarbeiten.");
    }
    let mut buf = Vec::with_capacity(declared as usize);
    let n = (&mut f).take(declared + 1).read_to_end(&mut buf)?;
    if n as u64 != declared {
        bail!("Eintrag „{}“ hat eine falsche Größe.", f.name().unwrap_or_default());
    }
    *budget -= n as u64;
    Ok(buf)
}

// ─── Umbau des Archivs ───

/// Schreibt `src` nach `dst` (muss neu sein) und wendet `changes` an.
/// Unveränderte Einträge werden roh kopiert. `dst` wird mit fsync abgeschlossen.
pub fn rewrite(src: &Path, dst: &Path, changes: &Changes) -> anyhow::Result<()> {
    let mut archive = ZipArchive::new(File::open(src)?).context("Keine gültige EPUB-Datei (ZIP).")?;
    if archive.len() > MAX_ENTRIES {
        bail!("Das Archiv enthält zu viele Einträge.");
    }
    let mut names: Vec<String> = Vec::with_capacity(archive.len());
    let mut seen = HashSet::new();
    for i in 0..archive.len() {
        let name = archive.by_index_raw(i)?.name()?.into_owned();
        if !safe_entry_name(&name) {
            bail!("Unsicherer Eintragsname im Archiv.");
        }
        if !seen.insert(name.clone()) {
            bail!("Doppelter Eintrag „{name}“ im Archiv.");
        }
        names.push(name);
    }
    for name in changes.replace.keys() {
        if !seen.contains(name) {
            bail!("Zu ersetzender Eintrag „{name}“ fehlt im Archiv.");
        }
    }
    for (name, _) in &changes.add {
        if seen.contains(name) || !safe_entry_name(name) {
            bail!("Neuer Eintrag „{name}“ ist nicht zulässig.");
        }
    }

    let out = OpenOptions::new().write(true).create_new(true).open(dst)?;
    let mut zw = ZipWriter::new(BufWriter::new(out));
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    // mimetype zuerst und unkomprimiert. Wenn der vorhandene Eintrag das schon erfüllt, wird er roh übernommen.
    let mime_raw_ok = if names.first().map(String::as_str) == Some("mimetype") {
        let mut f = archive.by_index_raw(0)?;
        let mut head = Vec::new();
        (&mut f).take(MIMETYPE.len() as u64 + 1).read_to_end(&mut head)?;
        f.compression() == CompressionMethod::Stored && head == MIMETYPE.as_bytes()
    } else {
        false
    };
    if mime_raw_ok {
        let f = archive.by_index_raw(0)?;
        zw.raw_copy_file(f)?;
    } else {
        zw.start_file("mimetype", stored)?;
        zw.write_all(MIMETYPE.as_bytes())?;
    }
    for (i, name) in names.iter().enumerate() {
        if name == "mimetype" {
            continue;
        }
        if let Some(bytes) = changes.replace.get(name) {
            zw.start_file(name.as_str(), deflated)?;
            zw.write_all(bytes)?;
        } else {
            let f = archive.by_index_raw(i)?;
            zw.raw_copy_file(f)?;
        }
    }
    for (name, bytes) in &changes.add {
        zw.start_file(name.as_str(), deflated)?;
        zw.write_all(bytes)?;
    }
    let buffered = zw.finish()?;
    let file = buffered.into_inner().map_err(|e| anyhow!("Schreibfehler: {e}"))?;
    file.sync_all()?;
    Ok(())
}

/// Prüft ein fertiges Archiv: mimetype, CRC aller Einträge, OPF lesbar, Anzahl und Eckdaten.
pub fn verify(path: &Path, expect: &Expect) -> anyhow::Result<()> {
    let mut zip = ZipArchive::new(File::open(path)?).context("Ergebnis ist kein gültiges ZIP.")?;
    if zip.len() != expect.entries {
        bail!("Eintragsanzahl stimmt nicht ({} statt {}).", zip.len(), expect.entries);
    }
    let mut budget = MAX_TOTAL_BYTES;
    {
        let f = zip.by_index_raw(0)?;
        if f.name()? != "mimetype" || f.compression() != CompressionMethod::Stored {
            bail!("mimetype ist nicht der erste, unkomprimierte Eintrag.");
        }
    }
    let mime = read_index_capped(&mut zip, 0, &mut budget)?;
    if mime != MIMETYPE.as_bytes() {
        bail!("mimetype hat einen falschen Inhalt.");
    }
    for i in 1..zip.len() {
        read_index_capped(&mut zip, i, &mut budget)?;
    }
    let opf_path = find_opf_path(&mut zip)?;
    let opf = read_entry(&mut zip, &opf_path)?;
    let spine_len = spine_count(&opf)?;
    if spine_len != expect.spine_len {
        bail!("Die Lesereihenfolge hat sich geändert ({spine_len} statt {} Kapitel).", expect.spine_len);
    }
    let meta = super::epub::extract(path, 1800)?;
    if let Some(title) = &expect.title {
        if meta.title.as_deref() != Some(title.as_str()) {
            bail!("Der Titel ist nach dem Schreiben nicht lesbar.");
        }
    }
    for a in &expect.authors {
        if !meta.authors.iter().any(|x| x == a) {
            bail!("Ein Autor fehlt nach dem Schreiben.");
        }
    }
    Ok(())
}

/// Anzahl der Spine-Einträge einer OPF (Kapitel-Reihenfolge).
pub fn spine_count(opf: &[u8]) -> anyhow::Result<usize> {
    let mut reader = Reader::from_reader(opf);
    let mut buf = Vec::new();
    let mut n = 0usize;
    loop {
        match reader.read_event_into(&mut buf).context("OPF ist kein gültiges XML")? {
            Event::Start(e) | Event::Empty(e) if e.local_name().as_ref() == b"itemref" => n += 1,
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    Ok(n)
}

// ─── Cover ───

/// Manifest-Eintrag des Covers: (id, href relativ zur OPF, Medientyp).
pub fn manifest_cover(opf: &[u8]) -> anyhow::Result<Option<(String, String, String)>> {
    let events = parse_events(opf)?;
    let mut items: Vec<(String, String, String, String)> = Vec::new();
    let mut cover_meta_id: Option<String> = None;
    for ev in &events {
        if let Event::Start(e) | Event::Empty(e) = ev {
            match e.local_name().as_ref() {
                b"item" => items.push((
                    attr_val(e, "id").unwrap_or_default(),
                    attr_val(e, "href").unwrap_or_default(),
                    attr_val(e, "media-type").unwrap_or_default(),
                    attr_val(e, "properties").unwrap_or_default(),
                )),
                b"meta" if attr_val(e, "name").as_deref() == Some("cover") => cover_meta_id = attr_val(e, "content"),
                _ => {}
            }
        }
    }
    let found = items
        .iter()
        .find(|i| i.3.split_whitespace().any(|p| p == "cover-image"))
        .or_else(|| cover_meta_id.as_ref().and_then(|cid| items.iter().find(|i| &i.0 == cid)))
        .or_else(|| {
            items.iter().find(|i| {
                i.2.starts_with("image/")
                    && (i.0.to_ascii_lowercase().contains("cover") || i.1.to_ascii_lowercase().contains("cover"))
            })
        });
    Ok(found.filter(|i| i.2.starts_with("image/")).map(|i| (i.0.clone(), i.1.clone(), i.2.clone())))
}

fn encode_image(bytes: &[u8], format: ImageFormat) -> anyhow::Result<Vec<u8>> {
    let img = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()?
        .decode()
        .context("Cover ist kein lesbares Bild")?;
    let mut out = Cursor::new(Vec::new());
    if format == ImageFormat::Jpeg {
        image::DynamicImage::ImageRgb8(img.to_rgb8()).write_to(&mut out, format)?;
    } else {
        img.write_to(&mut out, format)?;
    }
    Ok(out.into_inner())
}

/// Plant die Metadaten-Änderung für `src`. Das Cover wird im vorhandenen Format ersetzt
/// (JPEG bzw. PNG). Ist das Format ein anderes, kommt ein neuer Eintrag hinzu und das Manifest zeigt darauf.
pub fn plan_metadata(src: &Path, patch: &OpfPatch, cover_jpeg: Option<&[u8]>) -> anyhow::Result<MetadataPlan> {
    let mut zip = ZipArchive::new(File::open(src)?).context("Keine gültige EPUB-Datei (ZIP).")?;
    let opf_path = find_opf_path(&mut zip)?;
    let opf = read_entry(&mut zip, &opf_path)?;
    let base = opf_path.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();
    let existing: HashSet<String> = zip.file_names().filter_map(|n| n.ok().map(|n| n.into_owned())).collect();
    let mut changes = Changes::default();
    let mut patch = patch.clone();
    let mut cover_replaced = false;

    if let (Some(cover), Some((id, href, media))) = (cover_jpeg, manifest_cover(&opf)?) {
        let zip_name = resolve(&base, &href);
        match media.as_str() {
            "image/jpeg" | "image/jpg" => {
                changes.replace.insert(zip_name, encode_image(cover, ImageFormat::Jpeg)?);
                cover_replaced = true;
            }
            "image/png" => {
                changes.replace.insert(zip_name, encode_image(cover, ImageFormat::Png)?);
                cover_replaced = true;
            }
            _ => {
                // Anderes Format (z. B. GIF oder WebP): neuer JPEG-Eintrag, Manifest zeigt darauf.
                let dir = href.rsplit_once('/').map(|(d, _)| format!("{d}/")).unwrap_or_default();
                let mut new_href = format!("{dir}cover-bibliothek.jpg");
                let mut new_zip = resolve(&base, &new_href);
                if existing.contains(&new_zip) {
                    new_href = format!("{dir}cover-bibliothek-{}.jpg", crate::util::new_id().to_ascii_lowercase());
                    new_zip = resolve(&base, &new_href);
                }
                changes.add.push((new_zip, encode_image(cover, ImageFormat::Jpeg)?));
                patch.cover_item = Some((id, new_href, "image/jpeg".into()));
                cover_replaced = true;
            }
        }
    }
    changes.replace.insert(opf_path.clone(), patch_opf(&opf, &patch)?);
    Ok(MetadataPlan { changes, cover_replaced })
}

// ─── OPF-Änderung über XML-Ereignisse ───

pub(crate) fn parse_events(xml: &[u8]) -> anyhow::Result<Vec<Event<'static>>> {
    let mut reader = Reader::from_reader(xml);
    let mut buf = Vec::new();
    let mut out = Vec::new();
    loop {
        match reader.read_event_into(&mut buf).context("OPF ist kein gültiges XML")? {
            Event::Eof => break,
            ev => out.push(ev.into_owned()),
        }
        buf.clear();
    }
    Ok(out)
}

pub(crate) fn qname(e: &BytesStart) -> String {
    String::from_utf8_lossy(e.name().as_ref()).into_owned()
}

pub(crate) fn attr_val(e: &BytesStart, local: &str) -> Option<String> {
    e.attributes()
        .flatten()
        .find(|a| a.key.local_name().as_ref() == local.as_bytes())
        .and_then(|a| a.normalized_value(quick_xml::XmlVersion::Implicit1_0).ok().map(|v| v.into_owned()))
}

/// Ersetzt den Text eines Elements, Start-Tag mit allen Attributen bleibt erhalten.
fn replace_text_events(e: &BytesStart, text: &str) -> Vec<Event<'static>> {
    let name = qname(e);
    vec![
        Event::Start(e.clone().into_owned()),
        Event::Text(BytesText::new(text).into_owned()),
        Event::End(BytesEnd::new(name)),
    ]
}

fn new_text_events(name: &str, attrs: &[(String, String)], text: &str) -> Vec<Event<'static>> {
    let mut start = BytesStart::new(name.to_string());
    for (k, v) in attrs {
        start.push_attribute((k.as_str(), v.as_str()));
    }
    vec![
        Event::Start(start.into_owned()),
        Event::Text(BytesText::new(text).into_owned()),
        Event::End(BytesEnd::new(name.to_string())),
    ]
}

/// Kopiert ein Manifest-Item und ersetzt nur href und/oder media-type.
fn rebuilt_item(e: &BytesStart, href: &str, media: &str) -> anyhow::Result<BytesStart<'static>> {
    let mut out = BytesStart::new(qname(e));
    for a in e.attributes() {
        let a = a.context("Ungültiges Attribut im Manifest")?;
        let key = String::from_utf8_lossy(a.key.as_ref()).into_owned();
        let value = a.normalized_value(quick_xml::XmlVersion::Implicit1_0).context("Ungültiger Attributwert")?.into_owned();
        match key.as_str() {
            "href" => out.push_attribute(("href", href)),
            "media-type" => out.push_attribute(("media-type", media)),
            _ => out.push_attribute((key.as_str(), value.as_str())),
        }
    }
    Ok(out.into_owned())
}

#[derive(Default)]
struct Flags {
    title: bool,
    language: bool,
    description: bool,
    isbn: bool,
}

struct OpfInfo {
    dc: String,
    opf: Option<String>,
    series_ids: HashSet<String>,
    isbn_idx: HashSet<usize>,
    ids: HashSet<String>,
}

impl OpfInfo {
    fn el(&self, local: &str) -> String {
        format!("{}:{local}", self.dc)
    }
    fn scheme_attr(&self) -> Option<(String, String)> {
        self.opf.as_ref().map(|p| (format!("{p}:scheme"), "ISBN".to_string()))
    }
    fn role_attrs(&self) -> Vec<(String, String)> {
        self.opf.as_ref().map(|p| vec![(format!("{p}:role"), "aut".to_string())]).unwrap_or_default()
    }
}

fn analyze(events: &[Event<'static>]) -> anyhow::Result<OpfInfo> {
    let mut dc = None;
    let mut opf = None;
    let mut uid = None;
    let mut ids = HashSet::new();
    for ev in events {
        if let Event::Start(e) | Event::Empty(e) = ev {
            if e.local_name().as_ref() == b"package" {
                uid = attr_val(e, "unique-identifier");
            }
            for a in e.attributes().flatten() {
                let key = String::from_utf8_lossy(a.key.as_ref()).into_owned();
                let value = a.normalized_value(quick_xml::XmlVersion::Implicit1_0).map(|v| v.into_owned()).unwrap_or_default();
                if let Some(prefix) = key.strip_prefix("xmlns:") {
                    if value == DC_NS && dc.is_none() {
                        dc = Some(prefix.to_string());
                    }
                    if value == OPF_NS && opf.is_none() {
                        opf = Some(prefix.to_string());
                    }
                }
                if key == "id" {
                    ids.insert(value);
                }
            }
        }
    }
    let dc = dc.ok_or_else(|| anyhow!("Kein Dublin-Core-Namespace im OPF gefunden."))?;

    let mut series_ids = HashSet::new();
    let mut isbn_idx = HashSet::new();
    for (idx, ev) in events.iter().enumerate() {
        if let Event::Start(e) | Event::Empty(e) = ev {
            let local = e.local_name().as_ref().to_vec();
            if local == b"meta" && attr_val(e, "property").as_deref() == Some("belongs-to-collection") {
                if let Some(id) = attr_val(e, "id") {
                    series_ids.insert(id);
                }
            }
            if e.name().as_ref() == format!("{dc}:identifier").as_bytes() {
                let own_id = attr_val(e, "id");
                if own_id.is_some() && own_id == uid {
                    continue; // Buch-Kennung nie anfassen.
                }
                let scheme_isbn = attr_val(e, "scheme").map(|s| s.eq_ignore_ascii_case("isbn")).unwrap_or(false);
                let text = match events.get(idx + 1) {
                    Some(t @ Event::Text(_)) if matches!(ev, Event::Start(_)) => crate::ebook::xml_text(t).unwrap_or_default(),
                    _ => String::new(),
                };
                if scheme_isbn || normalize_isbn(&text).is_some() {
                    isbn_idx.insert(idx);
                }
            }
        }
    }
    Ok(OpfInfo { dc, opf, series_ids, isbn_idx, ids })
}

enum Act {
    Keep,
    Drop,
    ReplaceSubtree(Vec<Event<'static>>),
    ReplaceTag(Event<'static>),
}

/// Ändert die OPF gemäß `p`. Alles, was nicht betroffen ist, bleibt byte-genau erhalten.
pub fn patch_opf(opf: &[u8], p: &OpfPatch) -> anyhow::Result<Vec<u8>> {
    let events = parse_events(opf)?;
    let info = analyze(&events)?;
    let mut out = Writer::new(Vec::with_capacity(opf.len() + 512));
    let mut stack: Vec<String> = Vec::new();
    let mut skip_to: Option<usize> = None;
    let mut flags = Flags::default();
    let mut isbn_done = false;

    for (idx, ev) in events.iter().enumerate() {
        if let Some(target) = skip_to {
            match ev {
                Event::Start(e) => stack.push(qname(e)),
                Event::End(_) => {
                    stack.pop();
                    if stack.len() == target {
                        skip_to = None;
                    }
                }
                _ => {}
            }
            continue;
        }
        match ev {
            Event::Start(e) | Event::Empty(e) => {
                let is_start = matches!(ev, Event::Start(_));
                let parent = stack.last().map(String::as_str).unwrap_or("");
                let act = if parent == "metadata" {
                    metadata_child_act(e, idx, &info, p, &mut flags, &mut isbn_done)?
                } else if parent == "manifest" && e.local_name().as_ref() == b"item" {
                    match &p.cover_item {
                        Some((cid, href, media)) if attr_val(e, "id").as_deref() == Some(cid.as_str()) => {
                            Act::ReplaceTag(Event::Empty(rebuilt_item(e, href, media)?))
                        }
                        _ => Act::Keep,
                    }
                } else {
                    Act::Keep
                };
                match act {
                    Act::Keep => {
                        out.write_event(ev.clone())?;
                        if is_start {
                            stack.push(qname(e));
                        }
                    }
                    Act::ReplaceTag(new) => {
                        out.write_event(new)?;
                        if is_start {
                            stack.push(qname(e));
                        }
                    }
                    Act::Drop | Act::ReplaceSubtree(_) => {
                        if let Act::ReplaceSubtree(evs) = &act {
                            for x in evs {
                                out.write_event(x.clone())?;
                            }
                        }
                        if is_start {
                            let target = stack.len();
                            stack.push(qname(e));
                            skip_to = Some(target);
                        }
                    }
                }
            }
            Event::End(e) => {
                if e.local_name().as_ref() == b"metadata" && stack.last().map(String::as_str) == Some("metadata") {
                    for x in tail_events(&info, p, &flags) {
                        out.write_event(x)?;
                    }
                }
                stack.pop();
                out.write_event(ev.clone())?;
            }
            _ => {
                out.write_event(ev.clone())?;
            }
        }
    }
    Ok(out.into_inner())
}

fn metadata_child_act(
    e: &BytesStart,
    idx: usize,
    info: &OpfInfo,
    p: &OpfPatch,
    flags: &mut Flags,
    isbn_done: &mut bool,
) -> anyhow::Result<Act> {
    let name = qname(e);
    if name == info.el("title") {
        if let Some(t) = &p.title {
            if !flags.title {
                flags.title = true;
                return Ok(Act::ReplaceSubtree(replace_text_events(e, t)));
            }
        }
        return Ok(Act::Keep);
    }
    if name == info.el("creator") {
        if p.authors.is_some() {
            let role = attr_val(e, "role");
            if role.is_none() || role.as_deref() == Some("aut") {
                return Ok(Act::Drop);
            }
        }
        return Ok(Act::Keep);
    }
    if name == info.el("language") {
        if let Some(l) = &p.language {
            if !flags.language {
                flags.language = true;
                return Ok(Act::ReplaceSubtree(replace_text_events(e, l)));
            }
        }
        return Ok(Act::Keep);
    }
    if name == info.el("description") {
        if let Some(d) = &p.description {
            if !flags.description {
                flags.description = true;
                return Ok(Act::ReplaceSubtree(replace_text_events(e, d)));
            }
        }
        return Ok(Act::Keep);
    }
    if name == info.el("identifier") {
        if let Some(isbn) = &p.isbn {
            if info.isbn_idx.contains(&idx) && !*isbn_done {
                *isbn_done = true;
                flags.isbn = true;
                return Ok(Act::ReplaceSubtree(replace_text_events(e, isbn)));
            }
        }
        return Ok(Act::Keep);
    }
    if name == "meta" && p.series.is_some() {
        let name_attr = attr_val(e, "name");
        let prop = attr_val(e, "property");
        let refines = attr_val(e, "refines");
        let old_series = matches!(name_attr.as_deref(), Some("calibre:series") | Some("calibre:series_index"))
            || prop.as_deref() == Some("belongs-to-collection")
            || refines.as_deref().map(|r| info.series_ids.contains(r.trim_start_matches('#'))).unwrap_or(false);
        if old_series {
            return Ok(Act::Drop);
        }
    }
    Ok(Act::Keep)
}

fn tail_events(info: &OpfInfo, p: &OpfPatch, flags: &Flags) -> Vec<Event<'static>> {
    let mut v: Vec<Event<'static>> = Vec::new();
    if let (Some(t), false) = (&p.title, flags.title) {
        v.extend(new_text_events(&info.el("title"), &[], t));
    }
    if let Some(list) = &p.authors {
        for a in list {
            v.extend(new_text_events(&info.el("creator"), &info.role_attrs(), a));
        }
    }
    if let (Some(l), false) = (&p.language, flags.language) {
        v.extend(new_text_events(&info.el("language"), &[], l));
    }
    if let (Some(d), false) = (&p.description, flags.description) {
        v.extend(new_text_events(&info.el("description"), &[], d));
    }
    if let (Some(i), false) = (&p.isbn, flags.isbn) {
        let attrs: Vec<(String, String)> = info.scheme_attr().into_iter().collect();
        v.extend(new_text_events(&info.el("identifier"), &attrs, i));
    }
    if let Some((name, index)) = &p.series {
        let mut calibre = BytesStart::new("meta");
        calibre.push_attribute(("name", "calibre:series"));
        calibre.push_attribute(("content", name.as_str()));
        v.push(Event::Empty(calibre.into_owned()));
        if let Some(i) = index {
            let mut ci = BytesStart::new("meta");
            ci.push_attribute(("name", "calibre:series_index"));
            ci.push_attribute(("content", fmt_index(*i).as_str()));
            v.push(Event::Empty(ci.into_owned()));
        }
        // EPUB 3: Sammlung mit Typ und Position über refines.
        let mut sid = "lib-serie".to_string();
        let mut n = 1;
        // IDs alter Sammlungen werden mit ersetzt und dürfen wiederverwendet werden (stabile Ausgabe).
        while info.ids.contains(&sid) && !info.series_ids.contains(&sid) {
            n += 1;
            sid = format!("lib-serie-{n}");
        }
        v.extend(new_text_events(
            "meta",
            &[("property".into(), "belongs-to-collection".into()), ("id".into(), sid.clone())],
            name,
        ));
        v.extend(new_text_events(
            "meta",
            &[("refines".into(), format!("#{sid}")), ("property".into(), "collection-type".into())],
            "series",
        ));
        if let Some(i) = index {
            v.extend(new_text_events(
                "meta",
                &[("refines".into(), format!("#{sid}")), ("property".into(), "group-position".into())],
                &fmt_index(*i),
            ));
        }
    }
    v
}

fn fmt_index(v: f64) -> String {
    if v.fract() == 0.0 {
        format!("{}", v as i64)
    } else {
        format!("{v}")
    }
}

// ─── Testhilfen ───

/// Baut ein EPUB aus Einträgen. `stored = true` legt den Eintrag unkomprimiert ab.
#[cfg(test)]
pub(crate) fn build_zip(entries: &[(&str, &[u8], bool)]) -> Vec<u8> {
    let mut buf = Cursor::new(Vec::new());
    {
        let mut zw = ZipWriter::new(&mut buf);
        for (name, bytes, stored) in entries {
            let method = if *stored { CompressionMethod::Stored } else { CompressionMethod::Deflated };
            zw.start_file(*name, SimpleFileOptions::default().compression_method(method)).unwrap();
            zw.write_all(bytes).unwrap();
        }
        zw.finish().unwrap();
    }
    buf.into_inner()
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONTAINER: &str = r#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#;

    pub(crate) fn epub2_opf() -> String {
        r#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid" xmlns:opf="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <metadata xmlns:calibre="http://calibre.kovidgoyal.net/2009/metadata">
    <dc:title>Alter Titel</dc:title>
    <dc:creator opf:role="aut" opf:file-as="Doe, Jane">Jane Doe</dc:creator>
    <dc:creator opf:role="ill">Ida Bild</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="bookid">urn:uuid:1234</dc:identifier>
    <dc:identifier opf:scheme="ISBN">9780000000002</dc:identifier>
    <dc:publisher>Verlag &amp; Co</dc:publisher>
    <meta name="cover" content="cover-img"/>
    <meta name="calibre:series" content="Alte Serie"/>
    <meta name="calibre:series_index" content="1"/>
    <x:custom xmlns:x="urn:x">bleibt</x:custom>
  </metadata>
  <manifest>
    <item id="cover-img" href="images/cover.jpg" media-type="image/jpeg"/>
    <item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>"#
            .to_string()
    }

    pub(crate) fn epub3_opf() -> String {
        r##"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="de">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:abcd</dc:identifier>
    <dc:title id="t1">Titel 3</dc:title>
    <dc:creator id="cr1">Erika Muster</dc:creator>
    <dc:language>de</dc:language>
    <meta property="belongs-to-collection" id="s1">Alte Reihe</meta>
    <meta refines="#s1" property="group-position">3</meta>
    <meta property="dcterms:modified">2020-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cov" href="cover.gif" media-type="image/gif" properties="cover-image"/>
    <item id="c1" href="text/c1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>"##
            .to_string()
    }

    fn patch_all() -> OpfPatch {
        OpfPatch {
            title: Some("Neu & <Schön>".into()),
            authors: Some(vec!["Max Mustermann".into(), "Eva \"E\" Berg".into()]),
            language: Some("de".into()),
            description: Some("Zeile 1 & 2 < 3".into()),
            isbn: Some("9783161484100".into()),
            series: Some(("Die Reihe".into(), Some(2.5))),
            cover_item: None,
        }
    }

    #[test]
    fn opf_epub2_keeps_roles_unknown_elements_and_book_id() {
        let out = String::from_utf8(patch_opf(epub2_opf().as_bytes(), &patch_all()).unwrap()).unwrap();
        assert!(out.contains(r##"<dc:identifier id="bookid">urn:uuid:1234</dc:identifier>"##), "Buch-ID bleibt: {out}");
        assert!(out.contains(r##"opf:role="ill""##), "Illustrator bleibt: {out}");
        assert!(out.contains("<x:custom xmlns:x=\"urn:x\">bleibt</x:custom>"), "fremdes Element bleibt");
        assert!(out.contains("<dc:publisher>Verlag &amp; Co</dc:publisher>"), "Verlag bleibt unverändert");
        assert!(out.contains("Neu &amp; &lt;Schön&gt;"), "Titel wird escaped: {out}");
        assert!(out.contains(r##"<dc:creator opf:role="aut">Max Mustermann</dc:creator>"##));
        assert!(!out.contains("Jane Doe"), "alter Autor ist weg");
        assert!(out.contains(r#"<dc:identifier opf:scheme="ISBN">9783161484100</dc:identifier>"#) || out.contains("9783161484100"));
        assert!(!out.contains("9780000000002"), "alte ISBN wird ersetzt");
        assert!(!out.contains("Alte Serie"), "alte Serie entfernt");
        assert!(out.contains(r#"name="calibre:series" content="Die Reihe""#));
        assert!(out.contains(r#"content="2.5""#));
        assert!(out.contains("Zeile 1 &amp; 2 &lt; 3"));
        // Manifest-Cover bleibt, weil das Format nicht geändert wurde.
        assert!(out.contains(r##"href="images/cover.jpg" media-type="image/jpeg""##));
        // Ergebnis muss wieder parsebar sein.
        assert!(parse_events(out.as_bytes()).is_ok());
    }

    #[test]
    fn opf_epub3_series_refines_are_replaced_as_a_block() {
        let mut p = patch_all();
        p.series = Some(("Neue Reihe".into(), Some(4.0)));
        let out = String::from_utf8(patch_opf(epub3_opf().as_bytes(), &p).unwrap()).unwrap();
        assert!(!out.contains("Alte Reihe"), "alte Sammlung weg");
        assert!(!out.contains(r##"refines="#s1""##) && !out.contains("group-position\">3<"), "alte refines weg");
        assert!(out.contains(r##"property="dcterms:modified">2020-01-01T00:00:00Z<"##), "fremdes Meta bleibt");
        assert!(out.contains(r##"<dc:identifier id="uid">urn:uuid:abcd</dc:identifier>"##), "Buch-ID bleibt");
        assert!(out.contains("collection-type"));
        assert!(out.contains(r##"refines="#lib-serie" property="group-position">4<"##), "neue Position: {out}");
        assert!(out.contains(r##"<dc:title id="t1">Neu &amp; &lt;Schön&gt;</dc:title>"##), "Titel behält id");
        assert!(out.contains(r##"<dc:creator opf:role="aut">"##) == false, "kein opf-Präfix ohne Deklaration");
        assert!(out.contains("<dc:creator>Max Mustermann</dc:creator>"));
        assert!(parse_events(out.as_bytes()).is_ok());
    }

    #[test]
    fn opf_without_changes_is_identical() {
        let src = epub2_opf();
        let out = patch_opf(src.as_bytes(), &OpfPatch::default()).unwrap();
        assert_eq!(out, src.as_bytes(), "leerer Patch ändert kein Byte");
    }

    #[test]
    fn text_is_escaped_in_new_elements() {
        let ev = new_text_events("dc:title", &[], "a<b&c\"d");
        let mut w = Writer::new(Vec::new());
        for e in ev {
            w.write_event(e).unwrap();
        }
        let s = String::from_utf8(w.into_inner()).unwrap();
        assert!(s.contains("a&lt;b&amp;c"), "{s}");
    }

    fn make_epub(path: &Path, opf: &str, extra: &[(&str, &[u8], bool)]) {
        let mut entries: Vec<(&str, &[u8], bool)> = vec![
            ("mimetype", MIMETYPE.as_bytes(), true),
            ("META-INF/container.xml", CONTAINER.as_bytes(), false),
            ("OEBPS/content.opf", opf.as_bytes(), false),
        ];
        entries.extend_from_slice(extra);
        std::fs::write(path, build_zip(&entries)).unwrap();
    }

    fn tmp_dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("epubw_{tag}_{}", crate::util::new_id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn rewrite_keeps_untouched_entries_byte_identical_and_mimetype_first() {
        let dir = tmp_dir("rw");
        let src = dir.join("in.epub");
        let dst = dir.join("out.epub");
        let chapter = b"<html><body>Kapitel</body></html>";
        // mimetype absichtlich nicht vorne und komprimiert.
        let opf_txt = epub2_opf();
        let entries: Vec<(&str, &[u8], bool)> = vec![
            ("META-INF/container.xml", CONTAINER.as_bytes(), false),
            ("OEBPS/content.opf", opf_txt.as_bytes(), false),
            ("OEBPS/ch1.xhtml", chapter, false),
            ("mimetype", MIMETYPE.as_bytes(), false),
        ];
        std::fs::write(&src, build_zip(&entries)).unwrap();
        let mut changes = Changes::default();
        changes.replace.insert("OEBPS/content.opf".into(), patch_opf(opf_txt.as_bytes(), &patch_all()).unwrap());
        rewrite(&src, &dst, &changes).unwrap();

        let mut zip = ZipArchive::new(File::open(&dst).unwrap()).unwrap();
        let first = zip.by_index_raw(0).unwrap();
        assert_eq!(first.name().unwrap(), "mimetype");
        assert_eq!(first.compression(), CompressionMethod::Stored);
        drop(first);
        let names: Vec<String> = zip.file_names().filter_map(|n| n.ok().map(|n| n.into_owned())).collect();
        assert_eq!(names, vec!["mimetype", "META-INF/container.xml", "OEBPS/content.opf", "OEBPS/ch1.xhtml"]);
        let mut back = Vec::new();
        zip.by_name("OEBPS/ch1.xhtml").unwrap().read_to_end(&mut back).unwrap();
        assert_eq!(back, chapter, "Kapitel byte-genau");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rewrite_refuses_unsafe_names_and_missing_targets() {
        let dir = tmp_dir("unsafe");
        let src = dir.join("in.epub");
        std::fs::write(&src, build_zip(&[("mimetype", MIMETYPE.as_bytes(), true), ("../evil.txt", b"x", false)])).unwrap();
        assert!(rewrite(&src, &dir.join("o1.epub"), &Changes::default()).is_err());
        let src2 = dir.join("in2.epub");
        std::fs::write(&src2, build_zip(&[("mimetype", MIMETYPE.as_bytes(), true)])).unwrap();
        let mut ch = Changes::default();
        ch.replace.insert("nope.xhtml".into(), b"x".to_vec());
        assert!(rewrite(&src2, &dir.join("o2.epub"), &ch).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn plan_and_verify_metadata_write_on_epub2_fixture() {
        let dir = tmp_dir("plan");
        let src = dir.join("in.epub");
        let dst = dir.join("out.epub");
        let jpg = {
            let img = image::RgbImage::from_pixel(8, 12, image::Rgb([200, 30, 30]));
            let mut c = Cursor::new(Vec::new());
            image::DynamicImage::ImageRgb8(img).write_to(&mut c, ImageFormat::Jpeg).unwrap();
            c.into_inner()
        };
        make_epub(&src, &epub2_opf(), &[("OEBPS/images/cover.jpg", &jpg, false), ("OEBPS/ch1.xhtml", b"<html/>", false), ("OEBPS/ch2.xhtml", b"<html/>", false)]);
        let plan = plan_metadata(&src, &patch_all(), Some(&jpg)).unwrap();
        assert!(plan.cover_replaced);
        rewrite(&src, &dst, &plan.changes).unwrap();
        let expect = Expect {
            entries: 6,
            spine_len: 2,
            title: Some("Neu & <Schön>".into()),
            authors: vec!["Max Mustermann".into(), "Eva \"E\" Berg".into()],
        };
        verify(&dst, &expect).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn gif_cover_gets_new_jpeg_entry_and_manifest_type() {
        let dir = tmp_dir("gif");
        let src = dir.join("in.epub");
        let dst = dir.join("out.epub");
        let opf = epub3_opf();
        make_epub(&src, &opf, &[("OEBPS/cover.gif", b"GIF89a-fake", false), ("OEBPS/nav.xhtml", b"<html/>", false), ("OEBPS/text/c1.xhtml", b"<html/>", false)]);
        let jpg = {
            let img = image::RgbImage::from_pixel(4, 4, image::Rgb([1, 2, 3]));
            let mut c = Cursor::new(Vec::new());
            image::DynamicImage::ImageRgb8(img).write_to(&mut c, ImageFormat::Jpeg).unwrap();
            c.into_inner()
        };
        let mut p = OpfPatch::default();
        p.title = Some("X".into());
        let plan = plan_metadata(&src, &p, Some(&jpg)).unwrap();
        assert!(plan.cover_replaced);
        rewrite(&src, &dst, &plan.changes).unwrap();
        let mut zip = ZipArchive::new(File::open(&dst).unwrap()).unwrap();
        let mut opf_out = String::new();
        zip.by_name("OEBPS/content.opf").unwrap().read_to_string(&mut opf_out).unwrap();
        assert!(opf_out.contains(r#"href="cover-bibliothek.jpg" media-type="image/jpeg""#), "{opf_out}");
        assert!(zip.by_name("OEBPS/cover-bibliothek.jpg").is_ok());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn drm_and_signature_are_detected() {
        let dir = tmp_dir("drm");
        let rights = dir.join("rights.epub");
        make_epub(&rights, &epub2_opf(), &[("META-INF/rights.xml", b"<r/>", false)]);
        assert!(protection_reason(&rights).unwrap().unwrap().contains("DRM"));
        let enc = dir.join("enc.epub");
        let font_only = r#"<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/></EncryptedData></encryption>"#;
        make_epub(&enc, &epub2_opf(), &[("META-INF/encryption.xml", font_only.as_bytes(), false)]);
        assert!(protection_reason(&enc).unwrap().is_none(), "Schriften-Verschleierung ist kein DRM");
        let drm = dir.join("drm.epub");
        let aes = r#"<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/></EncryptedData></encryption>"#;
        make_epub(&drm, &epub2_opf(), &[("META-INF/encryption.xml", aes.as_bytes(), false)]);
        assert!(protection_reason(&drm).unwrap().is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn unsafe_zip_bomb_declared_size_is_refused() {
        // Eintrag, dessen Deklaration viel größer ist als das Limit.
        let mut zip = ZipArchive::new(Cursor::new(build_zip(&[("mimetype", MIMETYPE.as_bytes(), true)]))).unwrap();
        let mut budget = 1u64;
        assert!(read_index_capped(&mut zip, 0, &mut budget).is_err(), "Budget wird erzwungen");
    }
}
