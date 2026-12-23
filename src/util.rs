//! Small helpers shared across modules: ISBN handling, text cleanup, dates.

use chrono::{NaiveDate, Utc};

/// Beginnt eine Schreibtransaktion und holt die Schreibsperre sofort (`BEGIN IMMEDIATE`).
/// Eine normale Transaktion, die erst liest und dann schreibt, scheitert in SQLite ohne Warten mit
/// „database is locked“, sobald dazwischen jemand anderes schreibt. So wartet sie bis zum `busy_timeout`.
pub async fn begin_write(db: &sqlx::SqlitePool) -> sqlx::Result<sqlx::Transaction<'static, sqlx::Sqlite>> {
    db.begin_with("BEGIN IMMEDIATE").await
}

pub fn now_iso() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

pub fn parse_date(value: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(value.trim(), "%Y-%m-%d").ok()
}

pub fn new_id() -> String {
    ulid::Ulid::new().to_string().to_ascii_lowercase()
}

/// Trims and drops empty strings.
pub fn clean(value: Option<String>) -> Option<String> {
    value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

pub fn escape_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

pub struct TempPathGuard {
    path: Option<std::path::PathBuf>,
}

impl TempPathGuard {
    pub fn new(path: std::path::PathBuf) -> Self {
        Self { path: Some(path) }
    }

    pub fn disarm(&mut self) {
        self.path = None;
    }
}

impl Drop for TempPathGuard {
    fn drop(&mut self) {
        if let Some(p) = self.path.take() {
            let _ = std::fs::remove_file(p);
        }
    }
}

// ─── ISBN ───

fn isbn_chars(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_digit() || *c == 'X' || *c == 'x')
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

pub fn is_valid_isbn13(isbn: &str) -> bool {
    if isbn.len() != 13 || !isbn.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let sum: u32 = isbn
        .bytes()
        .enumerate()
        .map(|(i, b)| (b - b'0') as u32 * if i % 2 == 0 { 1 } else { 3 })
        .sum();
    sum % 10 == 0
}

pub fn is_valid_isbn10(isbn: &str) -> bool {
    if isbn.len() != 10 {
        return false;
    }
    let mut sum = 0u32;
    for (i, c) in isbn.chars().enumerate() {
        let v = match c {
            '0'..='9' => c as u32 - '0' as u32,
            'X' if i == 9 => 10,
            _ => return false,
        };
        sum += v * (10 - i as u32);
    }
    sum % 11 == 0
}

pub fn isbn10_to_13(isbn10: &str) -> Option<String> {
    if !is_valid_isbn10(isbn10) {
        return None;
    }
    let base = format!("978{}", &isbn10[..9]);
    let sum: u32 = base
        .bytes()
        .enumerate()
        .map(|(i, b)| (b - b'0') as u32 * if i % 2 == 0 { 1 } else { 3 })
        .sum();
    let check = (10 - sum % 10) % 10;
    Some(format!("{base}{check}"))
}

/// Returns `(isbn13, isbn10)` if the input contains a valid ISBN.
pub fn normalize_isbn(raw: &str) -> Option<(String, Option<String>)> {
    let chars = isbn_chars(raw);
    if is_valid_isbn13(&chars) {
        return Some((chars, None));
    }
    if is_valid_isbn10(&chars) {
        return isbn10_to_13(&chars).map(|i13| (i13, Some(chars)));
    }
    None
}

// ─── TEXT ───

/// Removes HTML tags, drops <style>/<script> content, decodes common entities
/// and collapses whitespace.
pub fn strip_html(input: &str) -> String {
    let mut out = String::with_capacity(input.len() / 2);
    let mut chars = input.char_indices().peekable();
    let lower = input.to_ascii_lowercase();
    while let Some((i, c)) = chars.next() {
        if c == '<' {
            let rest = &lower[i..];
            let skip_until = if rest.starts_with("<style") {
                Some("</style>")
            } else if rest.starts_with("<script") {
                Some("</script>")
            } else if rest.starts_with("<head") {
                Some("</head>")
            } else {
                None
            };
            let end = match skip_until {
                Some(close) => rest.find(close).map(|p| i + p + close.len()),
                None => rest.find('>').map(|p| i + p + 1),
            };
            let Some(end) = end else { break };
            // Block-level tags become whitespace so words do not glue together.
            out.push(' ');
            while let Some(&(j, _)) = chars.peek() {
                if j >= end {
                    break;
                }
                chars.next();
            }
        } else {
            out.push(c);
        }
    }
    let decoded = decode_entities(&out);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn decode_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let tail = &rest[pos..];
        let limit = tail.len().min(12);
        if let Some(end) = tail.as_bytes()[..limit].iter().position(|&b| b == b';') {
            let entity = &tail[1..end];
            let decoded = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" | "#39" => Some('\''),
                "nbsp" | "#160" => Some(' '),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16).ok().and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => entity[1..].parse::<u32>().ok().and_then(char::from_u32),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
                rest = &tail[end + 1..];
                continue;
            }
        }
        out.push('&');
        rest = &tail[1..];
    }
    out.push_str(rest);
    out
}

/// Makes an uploaded file name safe for the file system while preserving its extension
/// and staying well below Linux's 255-byte filename limit (even with UTF-8 umlauts).
pub fn sanitize_filename(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name).trim();
    let (raw_stem, raw_ext) = match base.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && !e.is_empty() && e.len() <= 8 && e.chars().all(|c| c.is_ascii_alphanumeric()) => {
            (s, Some(e.to_ascii_lowercase()))
        }
        _ => (base, None),
    };
    let clean_stem: String = raw_stem
        .chars()
        .map(|c| if c.is_alphanumeric() || matches!(c, '-' | '_' | ' ' | '(' | ')' | '.') { c } else { '_' })
        .collect();
    let clean_stem = clean_stem.trim().trim_start_matches('.').trim();
    // Truncate stem safely by both char count (120) and UTF-8 byte length (160).
    let mut stem = String::new();
    for ch in clean_stem.chars().take(120) {
        if stem.len() + ch.len_utf8() > 160 {
            break;
        }
        stem.push(ch);
    }
    let stem = stem.trim().trim_end_matches('.');
    let final_stem = if stem.is_empty() { "buch" } else { stem };
    match raw_ext {
        Some(ext) => format!("{final_stem}.{ext}"),
        None => final_stem.to_string(),
    }
}

#[derive(Debug, Default, Clone)]
pub struct FilenameFallbackMeta {
    pub title: String,
    pub authors: Vec<String>,
    pub published_date: Option<String>,
    pub publisher: Option<String>,
    pub isbn: Option<String>,
}

/// Parses structured filenames with ` -- ` separators:
/// `005 - Die Dame vom See -- Andrzej Sapkowski -- 2012 -- Publisher -- 9783423406758 -- <Prüfsumme> -- <Quelle>.epub`
/// Everything from the checksum onwards is ignored.
/// Falls back cleanly to `title_from_filename` for normal filenames.
pub fn parse_filename_fallback(name: &str) -> FilenameFallbackMeta {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name).trim();
    let stem = match base.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && e.len() <= 8 && e.chars().all(|c| c.is_ascii_alphanumeric()) => s,
        _ => base,
    };
    if stem.contains(" -- ") {
        let parts: Vec<&str> = stem.split(" -- ").map(str::trim).filter(|s| !s.is_empty()).collect();
        if parts.len() >= 2 {
            let mut out = FilenameFallbackMeta::default();
            // Strip leading numeric index prefix like "005 - " from the title if present.
            let raw_title = parts[0];
            let cleaned_title = raw_title
                .split_once(" - ")
                .filter(|(prefix, rest)| !rest.trim().is_empty() && prefix.chars().all(|c| c.is_ascii_digit()))
                .map(|(_, rest)| rest.trim())
                .unwrap_or(raw_title);
            out.title = cleaned_title.to_string();

            let mut free_parts: Vec<&str> = Vec::new();
            for &p in &parts[1..] {
                if p.len() == 32 && p.chars().all(|c| c.is_ascii_hexdigit()) {
                    break;
                }
                if out.isbn.is_none() {
                    if let Some((i13, _)) = normalize_isbn(p) {
                        out.isbn = Some(i13);
                        continue;
                    }
                }
                if out.published_date.is_none()
                    && p.len() == 4
                    && p.chars().all(|c| c.is_ascii_digit())
                    && (p.starts_with("19") || p.starts_with("20"))
                {
                    out.published_date = Some(p.to_string());
                    continue;
                }
                free_parts.push(p);
            }
            if let Some(&author) = free_parts.first() {
                out.authors = author
                    .split([';', '&'])
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect();
            }
            if let Some(&publisher) = free_parts.get(1) {
                out.publisher = Some(publisher.to_string());
            }
            if !out.title.is_empty() {
                return out;
            }
        }
    }
    FilenameFallbackMeta {
        title: title_from_filename(name),
        ..Default::default()
    }
}

/// Turns "hesse_steppenwolf-v2" into "hesse steppenwolf v2" as a title fallback.
pub fn title_from_filename(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name).trim();
    let stem = match base.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() && e.len() <= 8 && e.chars().all(|c| c.is_ascii_alphanumeric()) => s,
        _ => base,
    };
    let t = stem.replace(['_', '.'], " ");
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.is_empty() { "Unbenanntes Buch".into() } else { t }
}

/// RFC 5987 encoding for Content-Disposition filename*.
pub fn encode_rfc5987(value: &str) -> String {
    let mut out = String::new();
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || b"!#$&+-.^_`|~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Ensures an e-book download filename is sanitized and ALWAYS ends with `.<format>`
/// (critical for KOReader and other OPDS clients that require a file extension).
pub fn ensure_filename_ext(name: &str, format: &str) -> String {
    let ext = format.trim().trim_start_matches('.').to_ascii_lowercase();
    let safe = sanitize_filename(name);
    if ext.is_empty() {
        return safe;
    }
    let suffix = format!(".{ext}");
    if safe.to_ascii_lowercase().ends_with(&suffix) {
        safe
    } else {
        let trimmed = safe.trim_end_matches('.');
        let stem = if trimmed.is_empty() { "buch" } else { trimmed };
        format!("{stem}{suffix}")
    }
}

/// Builds a standards-compliant `Content-Disposition` header with BOTH an ASCII
/// `filename="..."` fallback (needed by KOReader/LuaSocket) and RFC 5987 `filename*=UTF-8''...`.
pub fn content_disposition_attachment(name: &str, format: &str) -> String {
    let full = ensure_filename_ext(name, format);
    let mut ascii = String::with_capacity(full.len());
    for c in full.chars() {
        match c {
            'ä' => ascii.push_str("ae"),
            'ö' => ascii.push_str("oe"),
            'ü' => ascii.push_str("ue"),
            'Ä' => ascii.push_str("Ae"),
            'Ö' => ascii.push_str("Oe"),
            'Ü' => ascii.push_str("Ue"),
            'ß' => ascii.push_str("ss"),
            '"' | '\\' | '\r' | '\n' => ascii.push('_'),
            c if c.is_ascii() && !c.is_ascii_control() => ascii.push(c),
            _ => ascii.push('_'),
        }
    }
    let ascii = ensure_filename_ext(&ascii, format);
    format!(
        "attachment; filename=\"{ascii}\"; filename*=UTF-8''{}",
        encode_rfc5987(&full)
    )
}

/// Constant-time byte slice equality for comparing secret tokens without timing leaks.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// Splits subject strings like "Fiction / Fantasy / Epic" or "Roman; Krimi"
/// into short genre names.
pub fn split_subjects(subjects: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for s in subjects {
        for part in s.split([';', ',', '/', '|']) {
            let p = part.trim().trim_matches('"');
            if p.len() < 2 || p.chars().count() > 40 || p.chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
            if !out.iter().any(|g| g.eq_ignore_ascii_case(p)) {
                out.push(p.to_string());
            }
        }
    }
    out.truncate(6);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn isbn() {
        assert!(is_valid_isbn13("9780306406157"));
        assert_eq!(isbn10_to_13("0306406152").as_deref(), Some("9780306406157"));
        assert_eq!(normalize_isbn("978-0-306-40615-7").unwrap().0, "9780306406157");
        assert_eq!(normalize_isbn("0-306-40615-2").unwrap().1.as_deref(), Some("0306406152"));
        assert!(normalize_isbn("1234567890123").is_none());
    }

    #[test]
    fn html() {
        assert_eq!(strip_html("<p>Hallo&nbsp;<b>Welt</b> &amp; mehr</p><style>p{}</style>"), "Hallo Welt & mehr");
        // Regression test: '&' followed by multi-byte German umlauts crossing byte 12 must never panic.
        let tricky = "<p>H&auml;user &amp; B&uuml;cher &amp; 1234567890äöüß & 1234567890„Zitat“</p>";
        let stripped = strip_html(tricky);
        assert!(stripped.contains("Zitat"));
        let exact_boundary = "A & 123456789äöü";
        assert_eq!(strip_html(exact_boundary), "A & 123456789äöü");
    }

    #[test]
    fn subjects() {
        let s = split_subjects(&["Fiction / Fantasy".into(), "fantasy; Roman".into()]);
        assert_eq!(s, vec!["Fiction", "Fantasy", "Roman"]);
    }

    #[test]
    fn structured_filename_with_checksum() {
        let raw_no_ext = "005 - Die Dame vom See -- Andrzej Sapkowski -- 2012 -- Deutscher Taschenbuch Verlag GmbH & Co. -- 9783423406758 -- 0e4e3576769acc9e217b40fa8727c6e9 -- Quelle";
        let raw_with_ext = format!("{raw_no_ext}.epub");

        let safe_ext = sanitize_filename(&raw_with_ext);
        assert!(safe_ext.ends_with(".epub"), "extension must be preserved: {safe_ext}");
        assert!(safe_ext.len() <= 170, "must stay well below 255 bytes: {}", safe_ext.len());

        let safe_no_ext = sanitize_filename(raw_no_ext);
        assert!(safe_no_ext.len() <= 170);

        for name in [raw_no_ext, raw_with_ext.as_str()] {
            let meta = parse_filename_fallback(name);
            assert_eq!(meta.title, "Die Dame vom See");
            assert_eq!(meta.authors, vec!["Andrzej Sapkowski"]);
            assert_eq!(meta.published_date.as_deref(), Some("2012"));
            assert_eq!(meta.publisher.as_deref(), Some("Deutscher Taschenbuch Verlag GmbH & Co."));
            assert_eq!(meta.isbn.as_deref(), Some("9783423406758"));
        }
    }

    #[test]
    fn opds_filename_and_disposition_preserve_extension() {
        assert_eq!(ensure_filename_ext("Dune", "epub"), "Dune.epub");
        assert_eq!(ensure_filename_ext("Dune.epub", "epub"), "Dune.epub");
        let disp = content_disposition_attachment("Der große Gatsby", "epub");
        assert!(disp.contains("filename=\"Der grosse Gatsby.epub\""));
        assert!(disp.contains("filename*=UTF-8''"));
        assert!(disp.ends_with(".epub"));
    }
}
