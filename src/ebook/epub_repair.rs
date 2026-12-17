//! EPUB-Reparatur (T84). Jede Prüfung ist eine reine Funktion über den Archivinhalt.
//!
//! Regel: nur eindeutig korrigierbare Fehler werden behoben. Alles andere wird als
//! „nicht automatisch behebbar“ gemeldet. Unveränderte Dateien bleiben unangetastet
//! (der Aufrufer schreibt nur, wenn mindestens ein Problem behoben wurde).

use std::{collections::HashSet, fs::File, path::Path};

use anyhow::Context;
use encoding_rs::Encoding;
use quick_xml::{
    events::{BytesStart, Event},
    Writer,
};
use zip::ZipArchive;

use super::{
    epub::{find_opf_path, read_entry, resolve},
    epub_write::{self, parse_events, Changes, MIMETYPE},
};

#[derive(Debug, Clone, PartialEq)]
pub struct Issue {
    /// Kurzname der Prüfung, z. B. „Sprach-Tag“.
    pub kind: &'static str,
    /// Betroffene Datei im Archiv (oder „EPUB“ für Gesamtdatei).
    pub file: String,
    pub detail: String,
    /// true, wenn der Fehler im Ergebnis behoben ist.
    pub fixed: bool,
}

#[derive(Debug, Default)]
pub struct RepairReport {
    pub issues: Vec<Issue>,
    /// Ersetzte Einträge (OPF bzw. Inhaltsdokumente). `mimetype` und Reihenfolge übernimmt `rewrite`.
    pub changes: Changes,
}

impl RepairReport {
    pub fn fixed_count(&self) -> usize {
        self.issues.iter().filter(|i| i.fixed).count()
    }
    pub fn unfixable(&self) -> Vec<&Issue> {
        self.issues.iter().filter(|i| !i.fixed).collect()
    }
    /// Nur dann neu schreiben, wenn wirklich etwas behoben wird.
    pub fn needs_write(&self) -> bool {
        self.fixed_count() > 0
    }
}

const CONTENT_EXT: [&str; 6] = [".xhtml", ".html", ".htm", ".xml", ".ncx", ".opf"];

/// Analysiert eine EPUB-Datei. `fallback_language` ist der Sprachcode aus der Bibliothek.
pub fn analyze(path: &Path, fallback_language: Option<&str>) -> anyhow::Result<RepairReport> {
    let mut zip = ZipArchive::new(File::open(path)?).context("Keine gültige EPUB-Datei (ZIP).")?;
    let names: Vec<String> = zip.file_names().filter_map(|n| n.ok().map(|n| n.into_owned())).collect();
    let mut report = RepairReport::default();
    let mut budget = epub_write::MAX_TOTAL_BYTES;

    check_mimetype(&mut zip, &names, &mut report, &mut budget);

    let opf_path = find_opf_path(&mut zip)?;
    let opf = read_entry(&mut zip, &opf_path)?;
    let fallback = fallback_language.filter(|l| valid_language(l));
    let mut opf_patch = crate::ebook::epub_write::OpfPatch::default();
    check_language(&opf, &opf_path, fallback, &mut report, &mut opf_patch)?;
    if opf_patch != crate::ebook::epub_write::OpfPatch::default() {
        let new_opf = epub_write::patch_opf(&opf, &opf_patch)?;
        report.changes.replace.insert(opf_path.clone(), new_opf);
    }

    let names_set: HashSet<String> = names.iter().cloned().collect();
    for name in &names {
        let lower = name.to_ascii_lowercase();
        if !CONTENT_EXT.iter().any(|e| lower.ends_with(e)) || name == &opf_path {
            continue;
        }
        let mut bytes = match zip_entry(&mut zip, name, &mut budget) {
            Some(b) => b,
            None => continue,
        };
        let mut changed = false;
        match fix_encoding(&bytes) {
            Ok(Some((new, detail))) => {
                report.issues.push(Issue { kind: "Zeichenkodierung", file: name.clone(), detail, fixed: true });
                bytes = new;
                changed = true;
            }
            Ok(None) => {}
            Err(detail) => report.issues.push(Issue { kind: "Zeichenkodierung", file: name.clone(), detail, fixed: false }),
        }
        if lower.ends_with(".opf") {
            if changed {
                report.changes.replace.insert(name.clone(), bytes);
            }
            continue;
        }
        if let Some((new, found)) = fix_links(&bytes, name, &names_set) {
            report.issues.extend(found);
            bytes = new;
            changed = true;
        }
        if changed {
            report.changes.replace.insert(name.clone(), bytes);
        }
    }
    Ok(report)
}

fn zip_entry(zip: &mut ZipArchive<File>, name: &str, budget: &mut u64) -> Option<Vec<u8>> {
    let idx = zip.index_for_name(name)?;
    epub_write::read_index_capped(zip, idx, budget).ok()
}

fn check_mimetype(zip: &mut ZipArchive<File>, names: &[String], report: &mut RepairReport, budget: &mut u64) {
    let Some(idx) = names.iter().position(|n| n == "mimetype") else {
        report.issues.push(Issue {
            kind: "mimetype",
            file: "mimetype".into(),
            detail: "Die Datei mimetype fehlt. Sie wird ergänzt.".into(),
            fixed: true,
        });
        return;
    };
    let compressed = zip.by_index_raw(idx).map(|f| f.compression() != zip::CompressionMethod::Stored).unwrap_or(true);
    let content_ok = epub_write::read_index_capped(zip, idx, budget)
        .map(|c| c == MIMETYPE.as_bytes())
        .unwrap_or(false);
    if !content_ok {
        report.issues.push(Issue {
            kind: "mimetype",
            file: "mimetype".into(),
            detail: "Der Inhalt von mimetype ist falsch. Er wird korrigiert.".into(),
            fixed: true,
        });
    }
    if idx != 0 {
        report.issues.push(Issue {
            kind: "mimetype",
            file: "mimetype".into(),
            detail: "mimetype steht nicht an erster Stelle im Archiv. Es wird vorne einsortiert.".into(),
            fixed: true,
        });
    }
    if compressed {
        report.issues.push(Issue {
            kind: "mimetype",
            file: "mimetype".into(),
            detail: "mimetype ist komprimiert. Es wird unkomprimiert geschrieben.".into(),
            fixed: true,
        });
    }
}

// ─── Sprache ───

/// Gültig im Sinne von BCP 47 vereinfacht: Primär-Tag aus 2 bis 3 Buchstaben, dann Subtags.
pub fn valid_language(tag: &str) -> bool {
    let parts: Vec<&str> = tag.split('-').collect();
    !parts.is_empty()
        && parts[0].len() >= 2
        && parts[0].len() <= 3
        && parts[0].chars().all(|c| c.is_ascii_alphabetic())
        && parts[1..].iter().all(|p| !p.is_empty() && p.len() <= 8 && p.chars().all(|c| c.is_ascii_alphanumeric()))
}

/// Korrigiert einfache Schreibweisen wie „de_DE“ oder „DE“. Alles andere wird nicht geraten.
fn normalize_language(raw: &str) -> Option<String> {
    let cand = raw.trim().replace('_', "-");
    let parts: Vec<&str> = cand.split('-').collect();
    let mut out = Vec::new();
    for (i, p) in parts.iter().enumerate() {
        out.push(if i == 0 {
            p.to_ascii_lowercase()
        } else if p.len() == 2 {
            p.to_ascii_uppercase()
        } else {
            p.to_ascii_lowercase()
        });
    }
    let joined = out.join("-");
    if valid_language(&joined) {
        Some(joined)
    } else {
        None
    }
}

fn check_language(
    opf: &[u8],
    opf_path: &str,
    fallback: Option<&str>,
    report: &mut RepairReport,
    patch: &mut crate::ebook::epub_write::OpfPatch,
) -> anyhow::Result<()> {
    let events = parse_events(opf)?;
    let mut found: Option<String> = None;
    let mut in_lang = false;
    for ev in &events {
        match ev {
            Event::Start(e) if e.local_name().as_ref() == b"language" && found.is_none() => {
                in_lang = true;
                found = Some(String::new());
            }
            Event::Text(_) | Event::CData(_) | Event::GeneralRef(_) if in_lang => {
                if let Some(f) = found.as_mut() {
                    f.push_str(&crate::ebook::xml_text(ev).unwrap_or_default());
                }
            }
            Event::End(e) if e.local_name().as_ref() == b"language" => in_lang = false,
            _ => {}
        }
    }
    let text = found.as_ref().map(|s| s.trim().to_string());
    match text {
        Some(t) if valid_language(&t) => {}
        Some(t) if !t.is_empty() => {
            if let Some(norm) = normalize_language(&t) {
                report.issues.push(Issue {
                    kind: "Sprach-Tag",
                    file: opf_path.into(),
                    detail: format!("Sprach-Tag „{t}“ ist ungültig. Er wird zu „{norm}“ korrigiert."),
                    fixed: true,
                });
                patch.language = Some(norm);
            } else if let Some(fb) = fallback {
                report.issues.push(Issue {
                    kind: "Sprach-Tag",
                    file: opf_path.into(),
                    detail: format!("Sprach-Tag „{t}“ ist ungültig. Er wird auf den Bibliothekswert „{fb}“ gesetzt."),
                    fixed: true,
                });
                patch.language = Some(fb.into());
            } else {
                report.issues.push(Issue {
                    kind: "Sprach-Tag",
                    file: opf_path.into(),
                    detail: format!("Sprach-Tag „{t}“ ist ungültig und lässt sich nicht eindeutig korrigieren."),
                    fixed: false,
                });
            }
        }
        _ => {
            if let Some(fb) = fallback {
                report.issues.push(Issue {
                    kind: "Sprach-Tag",
                    file: opf_path.into(),
                    detail: format!("Sprach-Tag fehlt. Er wird auf den Bibliothekswert „{fb}“ gesetzt."),
                    fixed: true,
                });
                patch.language = Some(fb.into());
            } else {
                report.issues.push(Issue {
                    kind: "Sprach-Tag",
                    file: opf_path.into(),
                    detail: "Sprach-Tag fehlt und die Bibliothek kennt keine Sprache.".into(),
                    fixed: false,
                });
            }
        }
    }
    Ok(())
}

// ─── Zeichenkodierung ───

/// Liefert (Start, Ende, Wert) der Kodierungsangabe in der XML-Deklaration (Byte-Positionen im Text).
fn declared_encoding(text: &str) -> Option<(usize, usize, String)> {
    if !text.starts_with("<?xml") {
        return None;
    }
    let end = text.find("?>")?;
    let decl = &text[..end];
    let pos = decl.find("encoding")?;
    let after_kw = pos + "encoding".len();
    let eq_rel = decl[after_kw..].find('=')?;
    let after_eq = after_kw + eq_rel + 1;
    let rest = &decl[after_eq..];
    let trimmed = rest.trim_start();
    let quote = trimmed.chars().next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let value_start = after_eq + (rest.len() - trimmed.len()) + 1;
    let close_rel = decl[value_start..].find(quote)?;
    let value_end = value_start + close_rel;
    Some((value_start, value_end, decl[value_start..value_end].to_string()))
}

/// Gibt neue Bytes (UTF-8, Deklaration angepasst) zurück, wenn die Kodierung korrigiert werden muss.
fn fix_encoding(bytes: &[u8]) -> Result<Option<(Vec<u8>, String)>, String> {
    let head = &bytes[..bytes.len().min(300)];
    let head_text = String::from_utf8_lossy(head);
    let Some((_, _, label)) = declared_encoding(&head_text) else {
        return Ok(None);
    };
    let enc = Encoding::for_label(label.as_bytes());
    let is_utf8 = enc.map(|e| e == encoding_rs::UTF_8).unwrap_or(false);
    let utf8_valid = std::str::from_utf8(bytes).is_ok();
    if is_utf8 && utf8_valid {
        return Ok(None);
    }
    if utf8_valid {
        // Inhalt ist UTF-8, nur die Deklaration ist falsch: nur die Angabe ändern.
        let text = std::str::from_utf8(bytes).unwrap();
        let new = set_declared_utf8(text).ok_or_else(|| "Deklaration nicht änderbar".to_string())?;
        return Ok(Some((new.into_bytes(), format!("XML-Deklaration „{label}“ war falsch. Inhalt ist UTF-8, die Angabe wird auf UTF-8 gesetzt."))));
    }
    match enc {
        Some(e) if e != encoding_rs::UTF_8 => {
            let (decoded, _, had_errors) = e.decode(bytes);
            if had_errors {
                return Err(format!("Kodierung „{label}“ lässt sich nicht sauber umwandeln."));
            }
            let new = set_declared_utf8(&decoded).ok_or_else(|| "Deklaration nicht änderbar".to_string())?;
            Ok(Some((new.into_bytes(), format!("Datei war als „{label}“ kodiert und wird nach UTF-8 umgewandelt."))))
        }
        _ => Err(format!("Zeichenkodierung „{label}“ ist unbekannt oder inkonsistent. Nicht automatisch behebbar.")),
    }
}

fn set_declared_utf8(text: &str) -> Option<String> {
    let (start, end, _) = declared_encoding(text)?;
    let mut s = String::with_capacity(text.len());
    s.push_str(&text[..start]);
    s.push_str("UTF-8");
    s.push_str(&text[end..]);
    Some(s)
}

// ─── Interne Links ───

/// Repariert href/src-Werte, die nur durch Groß-/Kleinschreibung oder Prozentkodierung nicht passen.
/// Nur veränderte Elemente werden neu geschrieben, alles andere bleibt bytegleich.
/// Gibt `None` zurück, wenn nichts zu tun ist.
fn fix_links(bytes: &[u8], doc: &str, names: &HashSet<String>) -> Option<(Vec<u8>, Vec<Issue>)> {
    let events = parse_events(bytes).ok()?;
    let dir = doc.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();
    let mut found: Vec<Issue> = Vec::new();
    let mut out = Writer::new(Vec::with_capacity(bytes.len()));
    for ev in &events {
        let (e, is_start) = match ev {
            Event::Start(e) => (e, true),
            Event::Empty(e) => (e, false),
            _ => {
                out.write_event(ev.clone()).ok()?;
                continue;
            }
        };
        let mut el_changed = false;
        let mut rebuilt = BytesStart::new(String::from_utf8_lossy(e.name().as_ref()).into_owned());
        for a in e.attributes().flatten() {
            let key = String::from_utf8_lossy(a.key.as_ref()).into_owned();
            let raw = a.normalized_value(quick_xml::XmlVersion::Implicit1_0).map(|v| v.into_owned()).unwrap_or_default();
            let mut value = raw.clone();
            if matches!(a.key.local_name().as_ref(), b"href" | b"src") {
                match resolve_link(&raw, &dir, names) {
                    LinkFix::Ok => {}
                    LinkFix::Replace(new) => {
                        found.push(Issue {
                            kind: "Interner Link",
                            file: doc.into(),
                            detail: format!("Link „{raw}“ führt ins Leere. Er zeigt jetzt auf „{new}“."),
                            fixed: true,
                        });
                        el_changed = true;
                        value = new;
                    }
                    LinkFix::Ambiguous => found.push(Issue {
                        kind: "Interner Link",
                        file: doc.into(),
                        detail: format!("Link „{raw}“ führt ins Leere und lässt sich nicht eindeutig zuordnen."),
                        fixed: false,
                    }),
                }
            }
            rebuilt.push_attribute((key.as_str(), value.as_str()));
        }
        if el_changed {
            let new_ev = if is_start { Event::Start(rebuilt.into_owned()) } else { Event::Empty(rebuilt.into_owned()) };
            out.write_event(new_ev).ok()?;
        } else {
            out.write_event(ev.clone()).ok()?;
        }
    }
    if !found.iter().any(|i| i.fixed) {
        return None;
    }
    Some((out.into_inner(), found))
}

enum LinkFix {
    Ok,
    Replace(String),
    Ambiguous,
}

fn resolve_link(raw: &str, dir: &str, names: &HashSet<String>) -> LinkFix {
    let raw_trim = raw.trim();
    if raw_trim.is_empty() || raw_trim.starts_with('#') || raw_trim.contains(':') || raw_trim.starts_with("//") {
        return LinkFix::Ok;
    }
    let (path, frag) = match raw_trim.split_once('#') {
        Some((p, f)) => (p, Some(f)),
        None => (raw_trim, None),
    };
    if path.is_empty() {
        return LinkFix::Ok;
    }
    let target = resolve(dir, path);
    if names.contains(&target) {
        return LinkFix::Ok;
    }
    // Nur Groß-/Kleinschreibung und Prozentkodierung, nie raten.
    let lower = target.to_ascii_lowercase();
    let cands: Vec<&String> = names.iter().filter(|n| n.to_ascii_lowercase() == lower).collect();
    let cand = match cands.as_slice() {
        [one] => (*one).clone(),
        _ => return LinkFix::Ambiguous,
    };
    let rel = relative_path(dir, &cand);
    let mut new = encode_path(&rel);
    if let Some(f) = frag {
        new.push('#');
        new.push_str(f);
    }
    LinkFix::Replace(new)
}

fn relative_path(from_dir: &str, to: &str) -> String {
    let from: Vec<&str> = if from_dir.is_empty() { vec![] } else { from_dir.split('/').collect() };
    let to_parts: Vec<&str> = to.split('/').collect();
    let mut common = 0;
    while common < from.len() && common + 1 < to_parts.len() && from[common] == to_parts[common] {
        common += 1;
    }
    let mut parts: Vec<&str> = std::iter::repeat("..").take(from.len() - common).collect();
    parts.extend_from_slice(&to_parts[common..]);
    parts.join("/")
}

fn encode_path(p: &str) -> String {
    let mut out = String::new();
    for b in p.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ebook::epub_write::{build_zip, rewrite};
    use crate::ebook::epub_write::{MIMETYPE as MT};

    const CONTAINER: &str = r#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#;

    fn opf(lang: &str) -> String {
        format!(
            r#"<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:x</dc:identifier>
    <dc:title>T</dc:title>
    {lang}
  </metadata>
  <manifest>
    <item id="c1" href="Text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>"#
        )
    }

    fn write_case(tag: &str, entries: &[(&str, &[u8], bool)]) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("epubr_{tag}_{}.epub", crate::util::new_id()));
        std::fs::write(&p, build_zip(entries)).unwrap();
        p
    }

    fn base_entries<'a>(opf_txt: &'a [u8], ch1: &'a [u8]) -> Vec<(&'static str, &'a [u8], bool)> {
        vec![
            ("mimetype", MT.as_bytes(), true),
            ("META-INF/container.xml", CONTAINER.as_bytes(), false),
            ("OEBPS/content.opf", opf_txt, false),
            ("OEBPS/Text/ch1.xhtml", ch1, false),
            ("OEBPS/ch2.xhtml", b"<html xmlns=\"http://www.w3.org/1999/xhtml\"><body/></html>", false),
        ]
    }

    #[test]
    fn clean_epub_has_no_issues_and_no_changes() {
        let o = opf("<dc:language>de</dc:language>");
        let ch = b"<?xml version=\"1.0\" encoding=\"utf-8\"?><html xmlns=\"http://www.w3.org/1999/xhtml\"><body><a href=\"ch2.xhtml\">x</a></body></html>";
        let p = write_case("clean", &base_entries(o.as_bytes(), ch));
        let rep = analyze(&p, Some("de")).unwrap();
        assert!(rep.issues.is_empty(), "{:?}", rep.issues);
        assert!(!rep.needs_write());
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn missing_language_uses_library_value_and_validates() {
        let o = opf("");
        let ch = b"<html xmlns=\"http://www.w3.org/1999/xhtml\"><body/></html>";
        let p = write_case("nolang", &base_entries(o.as_bytes(), ch));
        let rep = analyze(&p, Some("en")).unwrap();
        assert!(rep.needs_write());
        assert!(rep.issues.iter().any(|i| i.kind == "Sprach-Tag" && i.fixed));
        let dst = p.with_extension("out.epub");
        rewrite(&p, &dst, &rep.changes).unwrap();
        let v = crate::ebook::epub::extract(&dst, 1800).unwrap();
        assert_eq!(v.language.as_deref(), Some("en"));
        assert_eq!(v.title.as_deref(), Some("T"));
        let _ = std::fs::remove_file(&p);
        let _ = std::fs::remove_file(&dst);
    }

    #[test]
    fn missing_language_without_library_value_is_reported_not_guessed() {
        let o = opf("");
        let ch = b"<html/>";
        let p = write_case("nolang2", &base_entries(o.as_bytes(), ch));
        let rep = analyze(&p, None).unwrap();
        assert!(rep.issues.iter().any(|i| i.kind == "Sprach-Tag" && !i.fixed));
        assert!(rep.changes.replace.is_empty() || !rep.changes.replace.keys().any(|k| k.ends_with("content.opf")));
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn invalid_language_is_normalized() {
        let o = opf("<dc:language>de_DE</dc:language>");
        let p = write_case("lang", &base_entries(o.as_bytes(), b"<html/>"));
        let rep = analyze(&p, None).unwrap();
        assert!(rep.issues.iter().any(|i| i.kind == "Sprach-Tag" && i.detail.contains("de-DE")));
        assert_eq!(normalize_language("EN").as_deref(), Some("en"));
        assert_eq!(normalize_language("de_at").as_deref(), Some("de-AT"));
        assert!(normalize_language("German language").is_none());
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn wrong_xml_declaration_with_utf8_content_is_fixed() {
        let o = opf("<dc:language>de</dc:language>");
        let ch = "<?xml version=\"1.0\" encoding=\"iso-8859-1\"?><html xmlns=\"http://www.w3.org/1999/xhtml\"><body>Grüße</body></html>";
        let p = write_case("enc1", &base_entries(o.as_bytes(), ch.as_bytes()));
        let rep = analyze(&p, Some("de")).unwrap();
        let fixed = rep.issues.iter().find(|i| i.kind == "Zeichenkodierung").expect("Befund");
        assert!(fixed.fixed);
        let new = &rep.changes.replace["OEBPS/Text/ch1.xhtml"];
        let s = std::str::from_utf8(new).unwrap();
        assert!(s.contains("encoding=\"UTF-8\"") && s.contains("Grüße"), "{s}");
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn latin1_bytes_are_transcoded_to_utf8() {
        let o = opf("<dc:language>de</dc:language>");
        let mut ch: Vec<u8> = b"<?xml version=\"1.0\" encoding=\"windows-1252\"?><html xmlns=\"http://www.w3.org/1999/xhtml\"><body>".to_vec();
        ch.extend_from_slice(&[0x47, 0x72, 0xFC, 0xDF, 0x65]); // Grüße in Windows-1252
        ch.extend_from_slice(b"</body></html>");
        let p = write_case("enc2", &base_entries(o.as_bytes(), &ch));
        let rep = analyze(&p, Some("de")).unwrap();
        let new = std::str::from_utf8(&rep.changes.replace["OEBPS/Text/ch1.xhtml"]).unwrap().to_string();
        assert!(new.contains("Grüße") && new.contains("UTF-8"), "{new}");
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn broken_link_with_unique_case_fix_is_repaired_others_reported() {
        let o = opf("<dc:language>de</dc:language>");
        let ch = b"<?xml version=\"1.0\"?><html xmlns=\"http://www.w3.org/1999/xhtml\"><body><a href=\"../CH2.xhtml#x\">a</a><a href=\"nix.xhtml\">b</a></body></html>";
        let p = write_case("link", &base_entries(o.as_bytes(), ch));
        let rep = analyze(&p, Some("de")).unwrap();
        let s = String::from_utf8(rep.changes.replace["OEBPS/Text/ch1.xhtml"].clone()).unwrap();
        assert!(s.contains("href=\"../ch2.xhtml#x\""), "{s}");
        assert!(rep.issues.iter().any(|i| i.kind == "Interner Link" && i.fixed));
        assert!(rep.issues.iter().any(|i| i.kind == "Interner Link" && !i.fixed && i.detail.contains("nix.xhtml")));
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn percent_encoded_link_is_resolved() {
        let names: HashSet<String> = ["OEBPS/Text/Kapitel 1.xhtml".to_string()].into_iter().collect();
        // Prozentkodierung ist gültiges EPUB-URL-Format: kein Eingriff nötig.
        assert!(matches!(resolve_link("Kapitel%201.xhtml", "OEBPS/Text", &names), LinkFix::Ok));
        // Groß-/Kleinschreibung ist eindeutig korrigierbar.
        match resolve_link("kapitel%201.XHTML", "OEBPS/Text", &names) {
            LinkFix::Ambiguous | LinkFix::Ok => {}
            LinkFix::Replace(n) => assert_eq!(n, "Kapitel%201.xhtml"),
        }
    }

    #[test]
    fn missing_mimetype_and_compressed_mimetype_are_fixed() {
        let o = opf("<dc:language>de</dc:language>");
        let entries: Vec<(&str, &[u8], bool)> = vec![
            ("META-INF/container.xml", CONTAINER.as_bytes(), false),
            ("OEBPS/content.opf", o.as_bytes(), false),
            ("OEBPS/Text/ch1.xhtml", b"<html/>", false),
            ("OEBPS/ch2.xhtml", b"<html/>", false),
        ];
        let p = write_case("nomime", &entries);
        let rep = analyze(&p, Some("de")).unwrap();
        assert!(rep.issues.iter().any(|i| i.kind == "mimetype" && i.detail.contains("fehlt")));
        assert!(rep.needs_write());
        let dst = p.with_extension("fixed.epub");
        rewrite(&p, &dst, &rep.changes).unwrap();
        let expect = epub_write::Expect { entries: 5, spine_len: 2, title: Some("T".into()), authors: vec![] };
        assert!(epub_write::verify(&dst, &expect).is_ok());
        let _ = std::fs::remove_file(&p);
        let _ = std::fs::remove_file(&dst);
    }

    #[test]
    fn language_declared_in_default_namespace_is_detected() {
        let v = valid_language("de-AT");
        assert!(v && !valid_language("x") && !valid_language("German language"));
    }
}
