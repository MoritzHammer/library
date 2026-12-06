//! Small helpers shared across modules: ISBN handling, text cleanup, dates.

use chrono::{NaiveDate, Utc};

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

/// Makes an uploaded file name safe for the file system.
pub fn sanitize_filename(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ' | '(' | ')') { c } else { '_' })
        .collect();
    let cleaned = cleaned.trim().trim_start_matches('.').to_string();
    let cleaned: String = cleaned.chars().take(150).collect();
    if cleaned.is_empty() { "buch".into() } else { cleaned }
}

/// Turns "hesse_steppenwolf-v2" into "hesse steppenwolf v2" as a title fallback.
pub fn title_from_filename(name: &str) -> String {
    let stem = std::path::Path::new(name).file_stem().and_then(|s| s.to_str()).unwrap_or(name);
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
}
