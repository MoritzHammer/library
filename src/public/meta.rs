use axum::{
    body::Body,
    extract::{Path, State},
    http::{header, HeaderMap, StatusCode},
    response::Response,
};

use crate::state::AppState;

use super::*;

const META_HEAD_START: &str = "<!-- META_HEAD_START -->";

const META_HEAD_END: &str = "<!-- META_HEAD_END -->";

fn valid_host(raw: &str) -> Option<&str> {
    let host = raw.trim();
    if host.is_empty() || host.len() > 253 {
        return None;
    }
    if !host
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
    {
        return None;
    }
    if host.starts_with(['.', ':', '-']) || host.ends_with(['.', ':']) || host.contains("..") {
        return None;
    }
    if let Some((name, port)) = host.split_once(':') {
        if name.is_empty() || port.is_empty() || !port.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
    }
    Some(host)
}

pub(crate) fn derive_origin_with_trust(headers: &HeaderMap, trust_forwarded: bool) -> Option<String> {
    let raw_host = if let Some(host_hdr) = headers.get(header::HOST) {
        host_hdr.to_str().ok()?
    } else if trust_forwarded {
        headers.get("x-forwarded-host")?.to_str().ok()?
    } else {
        return None;
    };
    let host = valid_host(raw_host)?;
    let proto = if trust_forwarded {
        headers
            .get("x-forwarded-proto")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(',').next())
            .map(str::trim)
            .map(str::to_ascii_lowercase)
    } else {
        None
    };
    let scheme = match proto.as_deref() {
        Some("https") => "https",
        _ => "http",
    };
    Some(format!("{scheme}://{host}"))
}

pub(crate) fn derive_origin_trusted(
    state: &AppState,
    peer: Option<std::net::SocketAddr>,
    headers: &HeaderMap,
) -> Option<String> {
    let trust = match peer {
        Some(addr) => crate::net::trusts_forwarded_headers(state, addr),
        None => state.config.trusted_proxies.is_empty(),
    };
    derive_origin_with_trust(headers, trust)
}

pub(crate) fn derive_origin(headers: &HeaderMap) -> Option<String> {
    derive_origin_with_trust(headers, true)
}

use crate::util::escape_html;

fn encode_path_segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn truncate_meta_text(raw: &str, max_chars: usize) -> String {
    if raw.chars().count() <= max_chars {
        return raw.to_string();
    }
    let target = max_chars.saturating_sub(3);
    let mut end_byte = raw.len();
    for (idx, (byte_idx, _)) in raw.char_indices().enumerate() {
        if idx == target {
            end_byte = byte_idx;
            break;
        }
    }
    let slice = &raw[..end_byte];
    let cut = match slice.rfind(char::is_whitespace) {
        Some(ws) if ws >= end_byte / 2 => slice[..ws].trim_end(),
        _ => slice.trim_end(),
    };
    format!("{cut}...")
}

fn build_book_meta_head(book: &PublicBookDetail, origin: Option<&str>) -> String {
    let authors = book
        .authors
        .iter()
        .map(|a| a.trim())
        .filter(|a| !a.is_empty())
        .collect::<Vec<_>>()
        .join(", ");

    let title_tag = if authors.is_empty() {
        format!("{} · {} · Bibliothek", book.title, book.user.display_name)
    } else {
        format!(
            "{} · {} · {} · Bibliothek",
            book.title, authors, book.user.display_name
        )
    };

    let og_title = if authors.is_empty() {
        book.title.clone()
    } else {
        format!("{} · {}", book.title, authors)
    };

    let fallback_desc = if authors.is_empty() {
        format!(
            "{} in der öffentlichen Bibliothek von {}.",
            book.title, book.user.display_name
        )
    } else {
        format!(
            "{} von {} in der öffentlichen Bibliothek von {}.",
            book.title, authors, book.user.display_name
        )
    };

    let clean_desc = book
        .description
        .as_deref()
        .map(crate::util::strip_html)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_meta_text(&s, 200))
        .unwrap_or_else(|| truncate_meta_text(&fallback_desc, 200));

    let encoded_user = encode_path_segment(&book.user.username);
    let encoded_book = encode_path_segment(&book.id);
    let prefix = origin.unwrap_or("");
    let canonical_url = format!("{prefix}/u/{encoded_user}/book/{encoded_book}");
    let og_image_url = if book.has_cover {
        format!(
            "{prefix}/api/public/covers/{encoded_book}?v={}&size=full",
            book.cover_version
        )
    } else {
        format!("{prefix}/icons/icon-512.png")
    };
    let twitter_card = if book.has_cover {
        "summary_large_image"
    } else {
        "summary"
    };
    let image_alt = format!("Cover von {}", book.title);

    [
        format!("  <title>{}</title>", escape_html(&title_tag)),
        format!(
            "  <meta name=\"description\" content=\"{}\" />",
            escape_html(&clean_desc)
        ),
        format!(
            "  <link rel=\"canonical\" href=\"{}\" />",
            escape_html(&canonical_url)
        ),
        "  <meta property=\"og:type\" content=\"book\" />".to_string(),
        "  <meta property=\"og:site_name\" content=\"Bibliothek\" />".to_string(),
        format!(
            "  <meta property=\"og:title\" content=\"{}\" />",
            escape_html(&og_title)
        ),
        format!(
            "  <meta property=\"og:description\" content=\"{}\" />",
            escape_html(&clean_desc)
        ),
        format!(
            "  <meta property=\"og:url\" content=\"{}\" />",
            escape_html(&canonical_url)
        ),
        format!(
            "  <meta property=\"og:image\" content=\"{}\" />",
            escape_html(&og_image_url)
        ),
        format!(
            "  <meta property=\"og:image:alt\" content=\"{}\" />",
            escape_html(&image_alt)
        ),
        format!(
            "  <meta name=\"twitter:card\" content=\"{}\" />",
            twitter_card
        ),
    ]
    .join("\n")
}

fn render_html_with_meta(template: &str, replacement: Option<&str>) -> String {
    if let (Some(start), Some(end)) = (template.find(META_HEAD_START), template.find(META_HEAD_END)) {
        if start < end {
            let after_end = end + META_HEAD_END.len();
            match replacement {
                Some(meta_html) => {
                    let line_start = template[..start]
                        .rfind('\n')
                        .map(|idx| idx + 1)
                        .unwrap_or(start);
                    return format!(
                        "{}{}{}",
                        &template[..line_start],
                        meta_html,
                        &template[after_end..]
                    );
                }
                None => {
                    return template
                        .replace("  <!-- META_HEAD_START -->\r\n", "")
                        .replace("  <!-- META_HEAD_END -->\r\n", "")
                        .replace("  <!-- META_HEAD_START -->\n", "")
                        .replace("  <!-- META_HEAD_END -->\n", "")
                        .replace(META_HEAD_START, "")
                        .replace(META_HEAD_END, "");
                }
            }
        }
    }
    template.to_string()
}

pub async fn serve_public_book_page(
    State(state): State<AppState>,
    Path((username, book_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let Some(template) = crate::assets::index_html_template() else {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .body(Body::from("Not Found"))
            .unwrap();
    };

    let html = match load_public_book_detail(&state.db, &username, &book_id).await {
        Ok(book) => {
            let origin = derive_origin(&headers);
            let meta_head = build_book_meta_head(&book, origin.as_deref());
            render_html_with_meta(&template, Some(&meta_head))
        }
        Err(_) => render_html_with_meta(&template, None),
    };

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-cache")
        .body(Body::from(html))
        .unwrap()
}
