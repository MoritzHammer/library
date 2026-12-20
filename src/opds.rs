//! User-scoped OPDS 1.2 Atom catalog feed.
//!
//! Supports:
//! - Personal user URLs: `/opds/u/<user_sync_token>` (works cleanly with KOReader, Panels, Moon+ Reader)
//! - Legacy `/opds` with `?token=<user_sync_token|OPDS_TOKEN>`, HTTP Basic Auth (`user:sync_token`),
//!   or Authelia `Remote-User` header.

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
    activity,
    books::parse_authors,
    config::AuthMode,
    covers,
    ebook::Format,
    error::{AppError, AppResult},
    state::AppState,
    util::{content_disposition_attachment, encode_rfc5987, ensure_filename_ext, now_iso},
};

pub fn router() -> Router<AppState> {
    Router::new()
        // Legacy / global or header-authenticated routes
        .route("/", get(root_feed))
        .route("/all", get(all_books_feed))
        .route("/recent", get(recent_books_feed))
        .route("/next", get(next_books_feed))
        .route("/reading", get(reading_books_feed))
        .route("/search", get(search_books_feed))
        .route("/download/{book_id}/{file_id}", get(download_file))
        .route("/download/{book_id}/{file_id}/{filename}", get(download_file_named))
        .route("/cover/{book_id}", get(get_cover))
        // User-scoped path-token routes (ideal for multi-user e-readers behind Authelia)
        .route("/u/{token}", get(u_root_feed))
        .route("/u/{token}/", get(u_root_feed))
        .route("/u/{token}/all", get(u_all_books_feed))
        .route("/u/{token}/recent", get(u_recent_books_feed))
        .route("/u/{token}/next", get(u_next_books_feed))
        .route("/u/{token}/reading", get(u_reading_books_feed))
        .route("/u/{token}/search", get(u_search_books_feed))
        .route("/u/{token}/download/{book_id}/{file_id}", get(u_download_file))
        .route("/u/{token}/download/{book_id}/{file_id}/{filename}", get(u_download_file_named))
        .route("/u/{token}/cover/{book_id}", get(u_get_cover))
}

#[derive(Deserialize, Default)]
pub struct OpdsQuery {
    pub token: Option<String>,
    pub q: Option<String>,
}

struct OpdsCtx {
    user_id: Option<i64>,
    user_label: Option<String>,
    prefix: String,
    query_token: Option<String>,
}

impl OpdsCtx {
    fn href(&self, sub: &str) -> String {
        let base = if sub.is_empty() || sub == "/" {
            self.prefix.clone()
        } else {
            format!("{}{}", self.prefix, sub)
        };
        match &self.query_token {
            Some(t) => {
                let sep = if base.contains('?') { '&' } else { '?' };
                format!("{base}{sep}token={}", encode_rfc5987(t))
            }
            None => base,
        }
    }
}

fn parse_opds_client(headers: &HeaderMap) -> String {
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim();
    let lc = ua.to_lowercase();
    if lc.contains("koreader") || lc.contains("luasocket") {
        "KOReader".into()
    } else if lc.contains("panels") {
        "Panels".into()
    } else if lc.contains("moon+") || lc.contains("moonreader") {
        "Moon+ Reader".into()
    } else if lc.contains("readera") {
        "ReadEra".into()
    } else if lc.contains("kindle") {
        "Kindle".into()
    } else if lc.contains("calibre") {
        "Calibre".into()
    } else if ua.is_empty() {
        "OPDS-Client".into()
    } else {
        ua.split('/').next().unwrap_or("OPDS-Client").chars().take(40).collect()
    }
}

async fn record_opds_ping(state: &AppState, user_id: i64, headers: &HeaderMap) {
    let client = parse_opds_client(headers);
    let _ = sqlx::query("UPDATE users SET last_opds_at = ?, last_opds_client = ? WHERE id = ?")
        .bind(now_iso())
        .bind(client)
        .bind(user_id)
        .execute(&state.db)
        .await;
}

async fn ctx_from_path_token(state: &AppState, headers: &HeaderMap, token: &str) -> AppResult<OpdsCtx> {
    let Some((uid, username, display_name)) = activity::find_user_by_sync_token(&state.db, token).await? else {
        return Err(AppError::Unauthorized("Ungültiger persönlicher OPDS-Token.".into()));
    };
    record_opds_ping(state, uid, headers).await;
    let label = display_name.filter(|s| !s.trim().is_empty()).unwrap_or(username);
    Ok(OpdsCtx {
        user_id: Some(uid),
        user_label: Some(label),
        prefix: format!("/opds/u/{}", encode_rfc5987(token.trim())),
        query_token: None,
    })
}

async fn resolve_fallback_user(
    state: &AppState,
    hint_username: Option<&str>,
) -> AppResult<(Option<i64>, Option<String>)> {
    if let Some(uname) = hint_username.map(str::trim).filter(|s| !s.is_empty()) {
        let row: Option<(i64, String, Option<String>)> = sqlx::query_as(
            "SELECT id, username, display_name FROM users WHERE username = ? COLLATE NOCASE LIMIT 1",
        )
        .bind(uname)
        .fetch_optional(&state.db)
        .await?;
        if let Some((id, u, dn)) = row {
            let label = dn.filter(|s| !s.trim().is_empty()).unwrap_or(u);
            return Ok((Some(id), Some(label)));
        }
    }
    // In single-user setups (most self-hosted instances), safely attribute legacy global OPDS_TOKEN pings.
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&state.db)
        .await
        .unwrap_or(0);
    if count == 1 {
        let row: Option<(i64, String, Option<String>)> =
            sqlx::query_as("SELECT id, username, display_name FROM users ORDER BY id ASC LIMIT 1")
                .fetch_optional(&state.db)
                .await?;
        if let Some((id, u, dn)) = row {
            let label = dn.filter(|s| !s.trim().is_empty()).unwrap_or(u);
            return Ok((Some(id), Some(label)));
        }
    }
    Ok((None, None))
}

async fn allow_global_user_impersonation(state: &AppState) -> AppResult<bool> {
    if state.config.auth_mode == AuthMode::Authelia {
        return Ok(false);
    }
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&state.db)
        .await?;
    Ok(count <= 1)
}

async fn resolve_opds_ctx(state: &AppState, headers: &HeaderMap, q: &OpdsQuery) -> AppResult<OpdsCtx> {
    // 1. Query `?token=...` matching a per-user sync_token
    if let Some(tok) = q.token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((uid, username, display_name)) = activity::find_user_by_sync_token(&state.db, tok).await? {
            record_opds_ping(state, uid, headers).await;
            let label = display_name.filter(|s| !s.trim().is_empty()).unwrap_or(username);
            return Ok(OpdsCtx {
                user_id: Some(uid),
                user_label: Some(label),
                prefix: "/opds".into(),
                query_token: Some(tok.to_string()),
            });
        }
    }

    // 2. HTTP Basic Auth password matching a per-user sync_token or global OPDS_TOKEN
    if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(b64) = auth.strip_prefix("Basic ").or_else(|| auth.strip_prefix("basic ")) {
            if let Some(decoded) = decode_basic(b64.trim()) {
                if let Some((basic_user, pass)) = decoded.split_once(':') {
                    if let Some((uid, username, display_name)) = activity::find_user_by_sync_token(&state.db, pass).await? {
                        record_opds_ping(state, uid, headers).await;
                        let label = display_name.filter(|s| !s.trim().is_empty()).unwrap_or(username);
                        return Ok(OpdsCtx {
                            user_id: Some(uid),
                            user_label: Some(label),
                            prefix: "/opds".into(),
                            query_token: None,
                        });
                    }
                    if let Some(expected) = &state.config.opds_token {
                        if crate::util::constant_time_eq(pass.as_bytes(), expected.as_bytes()) {
                            if !allow_global_user_impersonation(state).await? {
                                if !basic_user.trim().is_empty() {
                                    return Err(AppError::Forbidden(
                                        "Benutzer-Zuordnung über den globalen OPDS_TOKEN ist im Multi-User-/Authelia-Betrieb deaktiviert. Bitte persönlichen Sync-Token verwenden.".into(),
                                    ));
                                }
                                return Ok(OpdsCtx {
                                    user_id: None,
                                    user_label: None,
                                    prefix: "/opds".into(),
                                    query_token: None,
                                });
                            }
                            let hint = if !basic_user.trim().is_empty() {
                                Some(basic_user)
                            } else {
                                None
                            };
                            let (uid, label) = resolve_fallback_user(state, hint).await?;
                            if let Some(id) = uid {
                                record_opds_ping(state, id, headers).await;
                            }
                            return Ok(OpdsCtx {
                                user_id: uid,
                                user_label: label,
                                prefix: "/opds".into(),
                                query_token: None,
                            });
                        }
                    }
                }
            }
        }
    }

    // 3. Global OPDS_TOKEN via query param (backwards compatibility; shared books only in Authelia/multi-user)
    if let Some(expected) = &state.config.opds_token {
        if q.token
            .as_deref()
            .is_some_and(|t| crate::util::constant_time_eq(t.as_bytes(), expected.as_bytes()))
        {
            if !allow_global_user_impersonation(state).await? {
                return Ok(OpdsCtx {
                    user_id: None,
                    user_label: None,
                    prefix: "/opds".into(),
                    query_token: Some(expected.clone()),
                });
            }
            let (uid, label) = resolve_fallback_user(state, None).await?;
            if let Some(id) = uid {
                record_opds_ping(state, id, headers).await;
            }
            return Ok(OpdsCtx {
                user_id: uid,
                user_label: label,
                prefix: "/opds".into(),
                query_token: Some(expected.clone()),
            });
        }
    }

    // Never trust Remote-User on /opds when AUTH_MODE=authelia because reverse proxies
    // intentionally route /opds outside Authelia ForwardAuth so e-readers can use tokens.
    if state.config.auth_mode == AuthMode::None {
        let row: Option<(i64, String, Option<String>)> = sqlx::query_as(
            "SELECT id, username, display_name FROM users ORDER BY id ASC LIMIT 1",
        )
        .fetch_optional(&state.db)
        .await?;
        let (uid, label) = match row {
            Some((id, u, dn)) => (Some(id), Some(dn.filter(|s| !s.trim().is_empty()).unwrap_or(u))),
            None => (None, None),
        };
        if let Some(id) = uid {
            record_opds_ping(state, id, headers).await;
        }
        return Ok(OpdsCtx {
            user_id: uid,
            user_label: label,
            prefix: "/opds".into(),
            query_token: None,
        });
    }

    Err(AppError::Unauthorized(
        "OPDS-Zugriff erfordert persönlichen Sync-Token (/opds/u/<token>) oder OPDS_TOKEN.".into(),
    ))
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

fn xml_response(xml: String, kind: &str) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, format!("application/atom+xml;profile=opds-catalog;kind={kind};charset=utf-8"))
        .body(Body::from(xml))
        .unwrap()
}

fn render_root_feed(ctx: &OpdsCtx) -> Response {
    let updated = now_iso();
    let title = match &ctx.user_label {
        Some(lbl) => format!("Bibliothek · {lbl}"),
        None => "Bibliothek · OPDS-Katalog".into(),
    };
    let xml = format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>urn:mh-bibliothek:root</id>
  <title>{title}</title>
  <updated>{updated}</updated>
  <link rel="self" href="{self_href}" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <link rel="start" href="{self_href}" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <entry>
    <title>Aktuell am Lesen</title>
    <id>urn:mh-bibliothek:reading</id>
    <updated>{updated}</updated>
    <content type="text">Bücher, die du gerade liest.</content>
    <link rel="subsection" href="{reading_href}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  </entry>
  <entry>
    <title>Als Nächstes (Lesepriorität)</title>
    <id>urn:mh-bibliothek:next</id>
    <updated>{updated}</updated>
    <content type="text">Ungelesene E-Books sortiert nach deiner Lesepriorität.</content>
    <link rel="subsection" href="{next_href}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  </entry>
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
        title = xml_esc(&title),
        self_href = xml_esc(&ctx.href("")),
        reading_href = xml_esc(&ctx.href("/reading")),
        next_href = xml_esc(&ctx.href("/next")),
        recent_href = xml_esc(&ctx.href("/recent")),
        all_href = xml_esc(&ctx.href("/all")),
    );
    xml_response(xml, "navigation")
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

enum OpdsMode {
    All,
    Recent,
    Next,
    Reading,
    Search(String),
}

async fn acquisition_feed(
    state: &AppState,
    ctx: &OpdsCtx,
    title: &str,
    feed_id: &str,
    sub_path: &str,
    mode: OpdsMode,
) -> AppResult<Response> {
    let uid = ctx.user_id.unwrap_or(0);
    // Strikte Isolation: Mit Nutzer-Token nur eigene Bücher; der globale Token (ohne Nutzer) sieht nur freigegebene.
    let vis = match ctx.user_id {
        Some(u) => crate::visibility::own("b", u),
        None => "b.shared = 1".to_string(),
    };
    let books: Vec<OpdsBookRow> = match mode {
        OpdsMode::All => {
            sqlx::query_as(sqlx::AssertSqlSafe(format!(
                "SELECT b.id, b.title, b.authors, b.description, b.language, b.publisher, b.has_cover, b.updated_at
                 FROM books b
                 WHERE EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id) AND {vis}
                 ORDER BY b.title COLLATE NOCASE LIMIT 250",
            )))
            .fetch_all(&state.db)
            .await?
        }
        OpdsMode::Recent => {
            sqlx::query_as(sqlx::AssertSqlSafe(format!(
                "SELECT b.id, b.title, b.authors, b.description, b.language, b.publisher, b.has_cover, b.updated_at
                 FROM books b
                 WHERE EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id) AND {vis}
                 ORDER BY b.created_at DESC LIMIT 200",
            )))
            .fetch_all(&state.db)
            .await?
        }
        OpdsMode::Next => {
            sqlx::query_as(sqlx::AssertSqlSafe(format!(
                "SELECT b.id, b.title, b.authors, b.description, b.language, b.publisher, b.has_cover, b.updated_at
                 FROM books b
                 JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
                 WHERE EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id)
                   AND rs.status NOT IN ('read', 'reading')
                   AND rs.wishlist_rank IS NOT NULL AND {vis}
                 ORDER BY rs.wishlist_rank DESC, b.added_at DESC LIMIT 100",
            )))
            .bind(uid)
            .fetch_all(&state.db)
            .await?
        }
        OpdsMode::Reading => {
            sqlx::query_as(sqlx::AssertSqlSafe(format!(
                "SELECT b.id, b.title, b.authors, b.description, b.language, b.publisher, b.has_cover, b.updated_at
                 FROM books b
                 JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
                 WHERE EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id)
                   AND rs.status = 'reading' AND {vis}
                 ORDER BY rs.updated_at DESC LIMIT 100",
            )))
            .bind(uid)
            .fetch_all(&state.db)
            .await?
        }
        OpdsMode::Search(like) => {
            sqlx::query_as(sqlx::AssertSqlSafe(format!(
                "SELECT b.id, b.title, b.authors, b.description, b.language, b.publisher, b.has_cover, b.updated_at
                 FROM books b
                 WHERE EXISTS (SELECT 1 FROM book_files f WHERE f.book_id = b.id)
                   AND (b.title LIKE ? OR b.authors LIKE ? OR COALESCE(b.isbn13, '') LIKE ?) AND {vis}
                 ORDER BY b.title COLLATE NOCASE LIMIT 200",
            )))
            .bind(&like)
            .bind(&like)
            .bind(&like)
            .fetch_all(&state.db)
            .await?
        }
    };

    let mut files_by_book: std::collections::HashMap<String, Vec<OpdsFileRow>> =
        std::collections::HashMap::new();
    if !books.is_empty() {
        let placeholders = vec!["?"; books.len()].join(", ");
        let sql = format!("SELECT id, book_id, format FROM book_files WHERE book_id IN ({placeholders})");
        let mut q = sqlx::query_as::<_, OpdsFileRow>(sqlx::AssertSqlSafe(sql.as_str()));
        for b in &books {
            q = q.bind(&b.id);
        }
        for f in q.fetch_all(&state.db).await? {
            files_by_book.entry(f.book_id.clone()).or_default().push(f);
        }
    }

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
        self_href = xml_esc(&ctx.href(sub_path)),
        start_href = xml_esc(&ctx.href("")),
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
            let cov = ctx.href(&format!("/cover/{}", b.id));
            let thumb = ctx.href(&format!("/cover/{}?size=thumb", b.id));
            xml.push_str(&format!(
                "    <link rel=\"http://opds-spec.org/image\" href=\"{}\" type=\"image/jpeg\"/>\n",
                xml_esc(&cov)
            ));
            xml.push_str(&format!(
                "    <link rel=\"http://opds-spec.org/image/thumbnail\" href=\"{}\" type=\"image/jpeg\"/>\n",
                xml_esc(&thumb)
            ));
        }
        if let Some(book_files) = files_by_book.get(&b.id) {
            for f in book_files {
            let mime = match f.format.as_str() {
                "epub" => Format::Epub.mime(),
                "mobi" => Format::Mobi.mime(),
                "azw3" => Format::Azw3.mime(),
                _ => "application/octet-stream",
            };
            let fname = ensure_filename_ext(&b.title, &f.format);
            let dl = ctx.href(&format!("/download/{}/{}/{}", b.id, f.id, encode_rfc5987(&fname)));
                xml.push_str(&format!(
                    "    <link rel=\"http://opds-spec.org/acquisition\" href=\"{}\" type=\"{}\"/>\n",
                    xml_esc(&dl),
                    mime
                ));
            }
        }
        xml.push_str("  </entry>\n");
    }
    xml.push_str("</feed>");
    Ok(xml_response(xml, "acquisition"))
}

// ─── LEGACY / HEADER HANDLERS ───

async fn root_feed(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<OpdsQuery>) -> AppResult<Response> {
    let ctx = resolve_opds_ctx(&state, &headers, &q).await?;
    Ok(render_root_feed(&ctx))
}

async fn all_books_feed(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<OpdsQuery>) -> AppResult<Response> {
    let ctx = resolve_opds_ctx(&state, &headers, &q).await?;
    acquisition_feed(&state, &ctx, "Alle Bücher", "urn:mh-bibliothek:all", "/all", OpdsMode::All).await
}

async fn recent_books_feed(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<OpdsQuery>) -> AppResult<Response> {
    let ctx = resolve_opds_ctx(&state, &headers, &q).await?;
    acquisition_feed(&state, &ctx, "Zuletzt hinzugefügt", "urn:mh-bibliothek:recent", "/recent", OpdsMode::Recent).await
}

async fn next_books_feed(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<OpdsQuery>) -> AppResult<Response> {
    let ctx = resolve_opds_ctx(&state, &headers, &q).await?;
    acquisition_feed(&state, &ctx, "Als Nächstes", "urn:mh-bibliothek:next", "/next", OpdsMode::Next).await
}

async fn reading_books_feed(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<OpdsQuery>) -> AppResult<Response> {
    let ctx = resolve_opds_ctx(&state, &headers, &q).await?;
    acquisition_feed(&state, &ctx, "Aktuell am Lesen", "urn:mh-bibliothek:reading", "/reading", OpdsMode::Reading).await
}

async fn search_books_feed(State(state): State<AppState>, headers: HeaderMap, Query(q): Query<OpdsQuery>) -> AppResult<Response> {
    let ctx = resolve_opds_ctx(&state, &headers, &q).await?;
    let term = q.q.clone().unwrap_or_default();
    let like = format!("%{}%", term.trim());
    acquisition_feed(&state, &ctx, &format!("Suche: {term}"), "urn:mh-bibliothek:search", "/search", OpdsMode::Search(like)).await
}

// ─── USER-SCOPED `/opds/u/{token}` HANDLERS ───

async fn u_root_feed(State(state): State<AppState>, headers: HeaderMap, Path(token): Path<String>) -> AppResult<Response> {
    let ctx = ctx_from_path_token(&state, &headers, &token).await?;
    Ok(render_root_feed(&ctx))
}

async fn u_all_books_feed(State(state): State<AppState>, headers: HeaderMap, Path(token): Path<String>) -> AppResult<Response> {
    let ctx = ctx_from_path_token(&state, &headers, &token).await?;
    acquisition_feed(&state, &ctx, "Alle Bücher", "urn:mh-bibliothek:all", "/all", OpdsMode::All).await
}

async fn u_recent_books_feed(State(state): State<AppState>, headers: HeaderMap, Path(token): Path<String>) -> AppResult<Response> {
    let ctx = ctx_from_path_token(&state, &headers, &token).await?;
    acquisition_feed(&state, &ctx, "Zuletzt hinzugefügt", "urn:mh-bibliothek:recent", "/recent", OpdsMode::Recent).await
}

async fn u_next_books_feed(State(state): State<AppState>, headers: HeaderMap, Path(token): Path<String>) -> AppResult<Response> {
    let ctx = ctx_from_path_token(&state, &headers, &token).await?;
    acquisition_feed(&state, &ctx, "Als Nächstes", "urn:mh-bibliothek:next", "/next", OpdsMode::Next).await
}

async fn u_reading_books_feed(State(state): State<AppState>, headers: HeaderMap, Path(token): Path<String>) -> AppResult<Response> {
    let ctx = ctx_from_path_token(&state, &headers, &token).await?;
    acquisition_feed(&state, &ctx, "Aktuell am Lesen", "urn:mh-bibliothek:reading", "/reading", OpdsMode::Reading).await
}

async fn u_search_books_feed(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(token): Path<String>,
    Query(q): Query<OpdsQuery>,
) -> AppResult<Response> {
    let ctx = ctx_from_path_token(&state, &headers, &token).await?;
    let term = q.q.clone().unwrap_or_default();
    let like = format!("%{}%", term.trim());
    acquisition_feed(&state, &ctx, &format!("Suche: {term}"), "urn:mh-bibliothek:search", "/search", OpdsMode::Search(like)).await
}

/// Darf der OPDS-Aufrufer das Buch laden? Mit Nutzer: eigene oder freigegebene Bücher;
/// ohne Nutzer (globaler Token): nur freigegebene. Sonst 404.
async fn opds_visible(state: &AppState, user_id: Option<i64>, book_id: &str) -> AppResult<()> {
    match user_id {
        Some(u) => crate::visibility::ensure_accessible(&state.db, u, book_id).await,
        None => {
            let hit: Option<i64> = sqlx::query_scalar("SELECT 1 FROM books WHERE id = ? AND shared = 1")
                .bind(book_id)
                .fetch_optional(&state.db)
                .await?;
            hit.map(|_| ()).ok_or(AppError::NotFound)
        }
    }
}

async fn stream_book_file(state: &AppState, book_id: &str, file_id: &str) -> AppResult<Response> {
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT format, file_path, original_name FROM book_files WHERE id = ? AND book_id = ?",
    )
    .bind(file_id)
    .bind(book_id)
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
    let disp = content_disposition_attachment(&original_name, &format_str);
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, size)
        .header(header::CONTENT_DISPOSITION, disp)
        .body(Body::from_stream(ReaderStream::new(file)))
        .unwrap())
}

async fn download_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((book_id, file_id)): Path<(String, String)>,
    Query(q): Query<OpdsQuery>,
) -> AppResult<Response> {
    let ctx = resolve_opds_ctx(&state, &headers, &q).await?;
    opds_visible(&state, ctx.user_id, &book_id).await?;
    if let Some(uid) = ctx.user_id {
        let _ = crate::shelves::ensure_and_attach(&state.db, uid, &book_id, "Kindle", "blue").await;
    }
    stream_book_file(&state, &book_id, &file_id).await
}

async fn download_file_named(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((book_id, file_id, _filename)): Path<(String, String, String)>,
    Query(q): Query<OpdsQuery>,
) -> AppResult<Response> {
    let ctx = resolve_opds_ctx(&state, &headers, &q).await?;
    opds_visible(&state, ctx.user_id, &book_id).await?;
    if let Some(uid) = ctx.user_id {
        let _ = crate::shelves::ensure_and_attach(&state.db, uid, &book_id, "Kindle", "blue").await;
    }
    stream_book_file(&state, &book_id, &file_id).await
}

async fn u_download_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((token, book_id, file_id)): Path<(String, String, String)>,
) -> AppResult<Response> {
    let ctx = ctx_from_path_token(&state, &headers, &token).await?;
    opds_visible(&state, ctx.user_id, &book_id).await?;
    if let Some(uid) = ctx.user_id {
        let _ = crate::shelves::ensure_and_attach(&state.db, uid, &book_id, "Kindle", "blue").await;
    }
    stream_book_file(&state, &book_id, &file_id).await
}

async fn u_download_file_named(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((token, book_id, file_id, _filename)): Path<(String, String, String, String)>,
) -> AppResult<Response> {
    let ctx = ctx_from_path_token(&state, &headers, &token).await?;
    opds_visible(&state, ctx.user_id, &book_id).await?;
    if let Some(uid) = ctx.user_id {
        let _ = crate::shelves::ensure_and_attach(&state.db, uid, &book_id, "Kindle", "blue").await;
    }
    stream_book_file(&state, &book_id, &file_id).await
}

#[derive(Deserialize)]
struct CoverQ {
    token: Option<String>,
    size: Option<String>,
}

async fn serve_cover(state: &AppState, book_id: &str, size: Option<&str>) -> AppResult<Response> {
    let thumb = size == Some("thumb");
    let bytes = tokio::fs::read(covers::cover_path(state, book_id, thumb))
        .await
        .map_err(|_| AppError::NotFound)?;
    Ok(Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "public, max-age=86400")
        .body(Body::from(bytes))
        .unwrap())
}

async fn get_cover(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(book_id): Path<String>,
    Query(q): Query<CoverQ>,
) -> AppResult<Response> {
    let ctx = resolve_opds_ctx(&state, &headers, &OpdsQuery { token: q.token, q: None }).await?;
    opds_visible(&state, ctx.user_id, &book_id).await?;
    serve_cover(&state, &book_id, q.size.as_deref()).await
}

async fn u_get_cover(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((token, book_id)): Path<(String, String)>,
    Query(q): Query<CoverQ>,
) -> AppResult<Response> {
    let ctx = ctx_from_path_token(&state, &headers, &token).await?;
    opds_visible(&state, ctx.user_id, &book_id).await?;
    serve_cover(&state, &book_id, q.size.as_deref()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::sync::Arc;
    use tokio::sync::Semaphore;

    #[tokio::test]
    async fn opds_rejects_spoofed_remote_user_header_in_authelia_mode() {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        sqlx::query("INSERT INTO users (username, display_name) VALUES ('moritz', 'Moritz')")
            .execute(&db)
            .await
            .unwrap();

        let cfg = crate::config::Config {
            bind_addr: "127.0.0.1:0".into(),
            data_dir: std::env::temp_dir().join("lib_opds_sec_test"),
            database_url: "sqlite::memory:".into(),
            auth_mode: AuthMode::Authelia,
            header_user: axum::http::HeaderName::from_static("remote-user"),
            header_name: axum::http::HeaderName::from_static("remote-name"),
            header_email: axum::http::HeaderName::from_static("remote-email"),
            default_user: "moritz".into(),
            admin_user: "moritz".into(),
            trusted_proxies: Vec::new(),
            google_api_key: None,
            max_upload_bytes: 1024 * 1024,
            page_chars: 1800,
            allow_private_urls: false,
            ingest_interval_secs: 0,
            opds_token: Some("secret-opds-token".into()),
            hardcover_api_key: None,
            koreader_sync_key: None,
            public_drops_pin: None,
            public_drops_allow_anonymous: false,
            ebook_convert_bin: None,
            logout_url: None,
        };
        let state = AppState {
            db,
            config: Arc::new(cfg),
            http: reqwest::Client::new(),
            user_cache: Arc::default(),
            suggestion_limiter: Arc::default(),
            cover_semaphore: Arc::new(Semaphore::new(2)),
            circle_tx: tokio::sync::broadcast::channel(16).0,
            circle_sse_counts: Arc::default(),
            fulltext: crate::fulltext::FullText::new(&std::env::temp_dir()),
        };

        // Spoofed Remote-User header without a valid OPDS token MUST be rejected!
        let mut headers = HeaderMap::new();
        headers.insert("remote-user", axum::http::HeaderValue::from_static("moritz"));
        let res = resolve_opds_ctx(&state, &headers, &OpdsQuery::default()).await;
        assert!(res.is_err(), "spoofed Remote-User must never authenticate OPDS");

        // Valid OPDS token succeeds (without private user impersonation in Authelia mode).
        let ok_res = resolve_opds_ctx(
            &state,
            &HeaderMap::new(),
            &OpdsQuery {
                token: Some("secret-opds-token".into()),
                q: None,
            },
        )
        .await;
        assert!(ok_res.is_ok());
        assert!(ok_res.unwrap().user_id.is_none());

        // HTTP Basic Auth with global OPDS_TOKEN + username MUST NOT impersonate any user in Authelia mode.
        // base64("moritz:secret-opds-token") = "bW9yaXR6OnNlY3JldC1vcGRzLXRva2Vu"
        let mut basic_hdrs = HeaderMap::new();
        basic_hdrs.insert(
            header::AUTHORIZATION,
            axum::http::HeaderValue::from_static("Basic bW9yaXR6OnNlY3JldC1vcGRzLXRva2Vu"),
        );
        let imp_res = resolve_opds_ctx(&state, &basic_hdrs, &OpdsQuery::default()).await;
        assert!(matches!(imp_res, Err(AppError::Forbidden(_))));

        // Multi-user AuthMode::None also rejects basic_user impersonation with global OPDS_TOKEN.
        sqlx::query("INSERT INTO users (username, display_name) VALUES ('ben', 'Ben')")
            .execute(&state.db)
            .await
            .unwrap();
        let mut cfg_none = (*state.config).clone();
        cfg_none.auth_mode = AuthMode::None;
        let state_multi = AppState { config: Arc::new(cfg_none), ..state };
        let imp_multi = resolve_opds_ctx(&state_multi, &basic_hdrs, &OpdsQuery::default()).await;
        assert!(matches!(imp_multi, Err(AppError::Forbidden(_))));
    }
}
