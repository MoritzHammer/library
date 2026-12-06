//! OPDS 1.2 Atom catalog feed (inspired by Stump, BookLore and Tome).
//!
//! Lets KOReader, Panels, Moon+ Reader and other OPDS clients browse and
//! download books directly from this container.
//!
//! Authentication:
//! - If `OPDS_TOKEN` is set, clients can pass `?token=<token>` (propagated in all
//!   feed links automatically) or HTTP Basic Auth with the token as password.
//! - Otherwise, falls back to Authelia `Remote-User` (or open in `AUTH_MODE=none`).

use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::Response,
    routing::get,
    Router,
};
use serde::Deserialize;
use sqlx::FromRow;
use tokio_util::io::ReaderStream;

use crate::{
    books::parse_authors,
    config::AuthMode,
    covers,
    ebook::Format,
    error::{AppError, AppResult},
    state::AppState,
    util::{encode_rfc5987, now_iso},
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(root_feed))
        .route("/all", get(all_books_feed))
        .route("/recent", get(recent_books_feed))
        .route("/search", get(search_books_feed))
        .route("/download/{book_id}/{file_id}", get(download_file))
        .route("/cover/{book_id}", get(get_cover))
}

#[derive(Deserialize, Default)]
pub struct OpdsQuery {
    pub token: Option<String>,
    pub q: Option<String>,
}

fn check_opds_auth(state: &AppState, headers: &HeaderMap, q: &OpdsQuery) -> AppResult<Option<String>> {
    if let Some(expected) = &state.config.opds_token {
        if q.token.as_deref() == Some(expected.as_str()) {
            return Ok(Some(expected.clone()));
        }
        if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
            if let Some(b64) = auth.strip_prefix("Basic ").or_else(|| auth.strip_prefix("basic ")) {
                if let Some(decoded) = decode_basic(b64.trim()) {
                    if decoded.split_once(':').is_some_and(|(_, pass)| pass == expected.as_str()) {
                        return Ok(None);
                    }
                }
            }
        }
        // Also accept Authelia header if user visits /opds from a logged-in browser.
        if headers.get(&state.config.header_user).is_some() {
            return Ok(None);
        }
        return Err(AppError::Unauthorized("OPDS-Zugriff erfordert OPDS_TOKEN oder Authelia-Anmeldung.".into()));
    }

    match state.config.auth_mode {
        AuthMode::None => Ok(None),
        AuthMode::Authelia => {
            if headers.get(&state.config.header_user).is_some() {
                Ok(None)
            } else {
                Err(AppError::Unauthorized("OPDS erfordert Authelia-Header oder konfiguriertes OPDS_TOKEN.".into()))
            }
        }
    }
}

fn decode_basic(input: &str) -> Option<String> {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = Vec::new();
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for b in input.bytes() {
        if b == b'=' {
            break;
        }
        let val = TABLE.iter().position(|&c| c == b)? as u32;
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    String::from_utf8(out).ok()
}

fn xml_esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn with_token(path: &str, token: Option<&str>) -> String {
    match token {
        Some(t) => {
            let sep = if path.contains('?') { '&' } else { '?' };
            format!("{path}{sep}token={}", encode_rfc5987(t))
        }
        None => path.to_string(),
    }
}

fn xml_response(xml: String, kind: &str) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, format!("application/atom+xml;profile=opds-catalog;kind={kind};charset=utf-8"))
        .body(Body::from(xml))
        .unwrap()
}

async fn root_feed(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<OpdsQuery>,
) -> AppResult<Response> {
    let tok = check_opds_auth(&state, &headers, &q)?;
    let t = tok.as_deref();
    let updated = now_iso();
    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>urn:mh-bibliothek:root</id>
  <title>Bibliothek · OPDS-Katalog</title>
  <updated>{updated}</updated>
  <link rel="self" href="{self_href}" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <link rel="start" href="{self_href}" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <entry>
    <title>Zuletzt hinzugefügt</title>
    <id>urn:mh-bibliothek:recent</id>
    <updated>{updated}</updated>
    <content type="text">Die neuesten E-Books in deiner Bibliothek.</content>
    <link rel="http://opds-spec.org/sort/new" href="{recent_href}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  </entry>
  <entry>
    <title>Alle Bücher (A–Z)</title>
    <id>urn:mh-bibliothek:all</id>
    <updated>{updated}</updated>
    <content type="text">Alle E-Books mit herunterladbarer EPUB- oder MOBI-Datei.</content>
    <link rel="subsection" href="{all_href}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  </entry>
</feed>"#,
        self_href = xml_esc(&with_token("/opds", t)),
        recent_href = xml_esc(&with_token("/opds/recent", t)),
        all_href = xml_esc(&with_token("/opds/all", t)),
    );
    Ok(xml_response(xml, "navigation"))
}

#[derive(FromRow)]
struct OpdsBookRow {
    id: String,
    title: String,
    authors: String,
    description: Option<String>,
    language: Option<String>,
    publisher: Option<String>,
    has_cover: bool,
    updated_at: String,
}

#[derive(FromRow)]
struct OpdsFileRow {
    id: String,
    book_id: String,
    format: String,
}

async fn acquisition_feed(
    state: &AppState,
    title: &str,
    feed_id: &str,
    self_path: &str,
    token: Option<&str>,
    order_sql: &str,
    search_like: Option<String>,
) -> AppResult<Response> {
    let books: Vec<OpdsBookRow> = if let Some(like) = search_like {
        let sql = format!(
            "SELECT b.id, b.title, b.authors, b.description, b.language, b.publisher, b.has_cover, b.updated_at
             FROM books b
             WHERE EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id)
               AND (b.title LIKE ? OR b.authors LIKE ? OR COALESCE(b.isbn13, '') LIKE ?)
             ORDER BY {order_sql} LIMIT 200"
        );
        sqlx::query_as(&sql).bind(&like).bind(&like).bind(&like).fetch_all(&state.db).await?
    } else {
        let sql = format!(
            "SELECT b.id, b.title, b.authors, b.description, b.language, b.publisher, b.has_cover, b.updated_at
             FROM books b
             WHERE EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id)
             ORDER BY {order_sql} LIMIT 200"
        );
        sqlx::query_as(&sql).fetch_all(&state.db).await?
    };

    let files: Vec<OpdsFileRow> = sqlx::query_as("SELECT id, book_id, format FROM book_files")
        .fetch_all(&state.db)
        .await?;

    let updated = now_iso();
    let mut xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/" xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>{feed_id}</id>
  <title>{title}</title>
  <updated>{updated}</updated>
  <link rel="self" href="{self_href}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  <link rel="start" href="{start_href}" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
"#,
        feed_id = xml_esc(feed_id),
        title = xml_esc(title),
        self_href = xml_esc(&with_token(self_path, token)),
        start_href = xml_esc(&with_token("/opds", token)),
    );

    for b in books {
        xml.push_str("  <entry>\n");
        xml.push_str(&format!("    <id>urn:mh-bibliothek:book:{}</id>\n", xml_esc(&b.id)));
        xml.push_str(&format!("    <title>{}</title>\n", xml_esc(&b.title)));
        xml.push_str(&format!("    <updated>{}</updated>\n", xml_esc(&b.updated_at)));
        for a in parse_authors(&b.authors) {
            xml.push_str(&format!("    <author><name>{}</name></author>\n", xml_esc(&a)));
        }
        if let Some(lang) = b.language {
            xml.push_str(&format!("    <dc:language>{}</dc:language>\n", xml_esc(&lang)));
        }
        if let Some(pub_name) = b.publisher {
            xml.push_str(&format!("    <dc:publisher>{}</dc:publisher>\n", xml_esc(&pub_name)));
        }
        if let Some(desc) = b.description {
            xml.push_str(&format!("    <summary type=\"text\">{}</summary>\n", xml_esc(&desc)));
        }
        if b.has_cover {
            let cov = with_token(&format!("/opds/cover/{}", b.id), token);
            let thumb = with_token(&format!("/opds/cover/{}?size=thumb", b.id), token);
            xml.push_str(&format!(
                "    <link rel=\"http://opds-spec.org/image\" href=\"{}\" type=\"image/jpeg\"/>\n",
                xml_esc(&cov)
            ));
            xml.push_str(&format!(
                "    <link rel=\"http://opds-spec.org/image/thumbnail\" href=\"{}\" type=\"image/jpeg\"/>\n",
                xml_esc(&thumb)
            ));
        }
        for f in files.iter().filter(|f| f.book_id == b.id) {
            let mime = match f.format.as_str() {
                "epub" => Format::Epub.mime(),
                "mobi" => Format::Mobi.mime(),
                "azw3" => Format::Azw3.mime(),
                _ => "application/octet-stream",
            };
            let dl = with_token(&format!("/opds/download/{}/{}", b.id, f.id), token);
            xml.push_str(&format!(
                "    <link rel=\"http://opds-spec.org/acquisition\" href=\"{}\" type=\"{}\"/>\n",
                xml_esc(&dl),
                mime
            ));
        }
        xml.push_str("  </entry>\n");
    }
    xml.push_str("</feed>");
    Ok(xml_response(xml, "acquisition"))
}

async fn all_books_feed(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<OpdsQuery>,
) -> AppResult<Response> {
    let tok = check_opds_auth(&state, &headers, &q)?;
    acquisition_feed(&state, "Alle Bücher", "urn:mh-bibliothek:all", "/opds/all", tok.as_deref(), "b.title COLLATE NOCASE", None).await
}

async fn recent_books_feed(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<OpdsQuery>,
) -> AppResult<Response> {
    let tok = check_opds_auth(&state, &headers, &q)?;
    acquisition_feed(&state, "Zuletzt hinzugefügt", "urn:mh-bibliothek:recent", "/opds/recent", tok.as_deref(), "b.created_at DESC", None).await
}

async fn search_books_feed(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<OpdsQuery>,
) -> AppResult<Response> {
    let tok = check_opds_auth(&state, &headers, &q)?;
    let term = q.q.clone().unwrap_or_default();
    let like = format!("%{}%", term.trim());
    acquisition_feed(
        &state,
        &format!("Suche: {term}"),
        "urn:mh-bibliothek:search",
        "/opds/search",
        tok.as_deref(),
        "b.title COLLATE NOCASE",
        Some(like),
    )
    .await
}

async fn download_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((book_id, file_id)): Path<(String, String)>,
    Query(q): Query<OpdsQuery>,
) -> AppResult<Response> {
    let _ = check_opds_auth(&state, &headers, &q)?;
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT format, file_path, original_name FROM book_files WHERE id = ? AND book_id = ?",
    )
    .bind(&file_id)
    .bind(&book_id)
    .fetch_optional(&state.db)
    .await?;
    let (format_str, rel_path, original_name) = row.ok_or(AppError::NotFound)?;
    let file = tokio::fs::File::open(state.config.books_dir().join(&rel_path))
        .await
        .map_err(|_| AppError::NotFound)?;
    let size = file.metadata().await?.len();
    let mime = match format_str.as_str() {
        "epub" => Format::Epub.mime(),
        "mobi" => Format::Mobi.mime(),
        "azw3" => Format::Azw3.mime(),
        _ => "application/octet-stream",
    };
    let disp = format!("attachment; filename*=UTF-8''{}", encode_rfc5987(&original_name));
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, size)
        .header(header::CONTENT_DISPOSITION, disp)
        .body(Body::from_stream(ReaderStream::new(file)))
        .unwrap())
}

#[derive(Deserialize)]
struct CoverQ {
    token: Option<String>,
    size: Option<String>,
}

async fn get_cover(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(book_id): Path<String>,
    Query(q): Query<CoverQ>,
) -> AppResult<Response> {
    let _ = check_opds_auth(&state, &headers, &OpdsQuery { token: q.token, q: None })?;
    let thumb = q.size.as_deref() == Some("thumb");
    let bytes = tokio::fs::read(covers::cover_path(&state, &book_id, thumb))
        .await
        .map_err(|_| AppError::NotFound)?;
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "public, max-age=86400")
        .body(Body::from(bytes))
        .unwrap())
}
