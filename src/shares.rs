//! One-Click-Share (T69): unratbarer Link auf eine Buchseite ohne Anmeldung.
//!
//! Die Seite zeigt nur Buchdaten, Cover, optional Download und den QR-Code der Seiten-URL.
//! Geteilte Zitate liegen unter `/s/q/{token}` mit eigener Buchseite, immer ohne Download.
//! Keine Nutzer-, Lese- oder Notizdaten. Widerruf setzt `revoked_at`; widerrufene Links sind 404.

use axum::{
    body::Body,
    extract::{Extension, Path, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use tokio_util::io::ReaderStream;

use crate::{
    auth::CurrentUser,
    covers,
    error::{AppError, AppResult},
    public::derive_origin,
    qr,
    state::AppState,
    util::{encode_rfc5987, now_iso, new_id, strip_html},
    visibility,
};

const B64URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// 128 Bit zufällig, base64url-kodiert (22 Zeichen). Quelle: ULID-Zufall, mit SHA-256 gemischt.
fn new_token() -> String {
    let mut h = Sha256::new();
    h.update(new_id().as_bytes());
    h.update(b":");
    h.update(new_id().as_bytes());
    h.update(now_iso().as_bytes());
    let digest = h.finalize();
    base64url(&digest[..16])
}

fn base64url(bytes: &[u8]) -> String {
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        for i in 0..=chunk.len() {
            out.push(B64URL[((n >> (18 - 6 * i)) & 63) as usize] as char);
        }
    }
    out
}

#[derive(Deserialize, Default)]
pub struct ShareCreateIn {
    /// Optionale Gültigkeit in Tagen: `0` = unbegrenzt, `1..=365` = Ablauf nach N Tagen.
    #[serde(default)]
    pub expires_days: Option<i64>,
}

#[derive(Serialize)]
pub struct ShareOut {
    pub token: String,
    /// Pfad der öffentlichen Seite, relativ zum Server.
    pub path: String,
    /// Optionaler Ablaufzeitpunkt (UTC ISO-8601), `None` = unbegrenzt gültig.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
}

fn compute_expires_at(expires_days: i64) -> AppResult<Option<String>> {
    if expires_days == 0 {
        return Ok(None);
    }
    if !(1..=365).contains(&expires_days) {
        return Err(AppError::bad("Gültigkeit muss zwischen 0 (unbegrenzt) und 365 Tagen liegen."));
    }
    let dt = chrono::Utc::now() + chrono::Duration::days(expires_days);
    Ok(Some(dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()))
}

/// Gibt den aktiven Link des eigenen Buchs zurück oder legt einen neuen an.
#[cfg(test)]
pub async fn create_share_db(state: &AppState, user: &CurrentUser, book_id: &str) -> AppResult<String> {
    let (token, _) = create_share_with_expiry_db(state, user, book_id, None).await?;
    Ok(token)
}

/// Wie `create_share_db`, unterstützt aber optional ein Ablaufdatum (`expires_days`: 0 = unbegrenzt, 1..=365).
pub async fn create_share_with_expiry_db(
    state: &AppState,
    user: &CurrentUser,
    book_id: &str,
    expires_days: Option<i64>,
) -> AppResult<(String, Option<String>)> {
    visibility::ensure_owner(&state.db, &state.config, user, book_id).await?;
    let now = now_iso();
    let requested_expiry = match expires_days {
        Some(days) => Some(compute_expires_at(days)?),
        None => None,
    };
    let existing: Option<(String, Option<String>)> = sqlx::query_as(
        "SELECT token, expires_at FROM book_shares
         WHERE book_id = ? AND user_id = ? AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > ?)
         LIMIT 1",
    )
    .bind(book_id)
    .bind(user.id)
    .bind(&now)
    .fetch_optional(&state.db)
    .await?;
    if let Some((token, current_expiry)) = existing {
        if let Some(new_expiry) = requested_expiry {
            sqlx::query("UPDATE book_shares SET expires_at = ? WHERE token = ?")
                .bind(&new_expiry)
                .bind(&token)
                .execute(&state.db)
                .await?;
            return Ok((token, new_expiry));
        }
        return Ok((token, current_expiry));
    }
    let token = new_token();
    let expires_at = requested_expiry.flatten();
    sqlx::query("INSERT INTO book_shares (token, book_id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
        .bind(&token)
        .bind(book_id)
        .bind(user.id)
        .bind(&now)
        .bind(&expires_at)
        .execute(&state.db)
        .await?;
    Ok((token, expires_at))
}

/// Widerruft alle aktiven Links des eigenen Buchs. Gibt die Anzahl widerrufener Links zurück.
pub async fn revoke_share_db(state: &AppState, user: &CurrentUser, book_id: &str) -> AppResult<u64> {
    visibility::ensure_owner(&state.db, &state.config, user, book_id).await?;
    let res = sqlx::query(
        "UPDATE book_shares SET revoked_at = ? WHERE book_id = ? AND user_id = ? AND revoked_at IS NULL",
    )
    .bind(now_iso())
    .bind(book_id)
    .bind(user.id)
    .execute(&state.db)
    .await?;
    Ok(res.rows_affected())
}

pub async fn create_share(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
    body: Option<Json<ShareCreateIn>>,
) -> AppResult<Json<ShareOut>> {
    let expires_days = body.and_then(|Json(b)| b.expires_days);
    let (token, expires_at) = create_share_with_expiry_db(&state, &user, &book_id, expires_days).await?;
    Ok(Json(ShareOut {
        path: format!("/s/{token}"),
        token,
        expires_at,
    }))
}

pub async fn revoke_share(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    let revoked = revoke_share_db(&state, &user, &book_id).await?;
    Ok(Json(serde_json::json!({ "revoked": revoked })))
}

/// Aktiver Link des eigenen Zitats oder ein neuer. Das Buch muss für den Nutzer sichtbar sein.
#[cfg(test)]
pub async fn create_quote_share_db(state: &AppState, user: &CurrentUser, quote_id: &str) -> AppResult<String> {
    let (token, _) = create_quote_share_with_expiry_db(state, user, quote_id, None).await?;
    Ok(token)
}

pub async fn create_quote_share_with_expiry_db(
    state: &AppState,
    user: &CurrentUser,
    quote_id: &str,
    expires_days: Option<i64>,
) -> AppResult<(String, Option<String>)> {
    crate::quotes::get_quote(&state.db, user.id, quote_id).await?;
    let now = now_iso();
    let requested_expiry = match expires_days {
        Some(days) => Some(compute_expires_at(days)?),
        None => None,
    };
    let existing: Option<(String, Option<String>)> = sqlx::query_as(
        "SELECT token, expires_at FROM quote_shares
         WHERE quote_id = ? AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > ?)
         LIMIT 1",
    )
    .bind(quote_id)
    .bind(&now)
    .fetch_optional(&state.db)
    .await?;
    if let Some((token, current_expiry)) = existing {
        if let Some(new_expiry) = requested_expiry {
            sqlx::query("UPDATE quote_shares SET expires_at = ? WHERE token = ?")
                .bind(&new_expiry)
                .bind(&token)
                .execute(&state.db)
                .await?;
            return Ok((token, new_expiry));
        }
        return Ok((token, current_expiry));
    }
    let token = new_token();
    let expires_at = requested_expiry.flatten();
    sqlx::query("INSERT INTO quote_shares (token, quote_id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
        .bind(&token)
        .bind(quote_id)
        .bind(user.id)
        .bind(&now)
        .bind(&expires_at)
        .execute(&state.db)
        .await?;
    Ok((token, expires_at))
}

pub async fn create_quote_share(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(quote_id): Path<String>,
    body: Option<Json<ShareCreateIn>>,
) -> AppResult<Json<ShareOut>> {
    let expires_days = body.and_then(|Json(b)| b.expires_days);
    let (token, expires_at) = create_quote_share_with_expiry_db(&state, &user, &quote_id, expires_days).await?;
    Ok(Json(ShareOut { path: format!("/s/q/{token}"), token, expires_at }))
}

pub async fn revoke_quote_share(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(quote_id): Path<String>,
) -> AppResult<Json<serde_json::Value>> {
    let res = sqlx::query("UPDATE quote_shares SET revoked_at = ? WHERE quote_id = ? AND user_id = ? AND revoked_at IS NULL")
        .bind(now_iso())
        .bind(&quote_id)
        .bind(user.id)
        .execute(&state.db)
        .await?;
    Ok(Json(serde_json::json!({ "revoked": res.rows_affected() })))
}

// ─── ÖFFENTLICHE SEITE ───

/// Nur die Felder, die die Seite zeigt.
pub struct SharedBook {
    pub book_id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub published_date: Option<String>,
    pub page_count: Option<i64>,
    pub description: Option<String>,
    pub has_cover: bool,
    /// Datei zum Download: (Dateiname im Speicher, Format, Originalname), nur wenn die Datei vorhanden ist.
    pub file: Option<(String, String, String)>,
}

/// Löst den Link auf. Unbekannt, widerrufen oder abgelaufen ergibt `NotFound`.
pub async fn load_shared(db: &SqlitePool, state: &AppState, token: &str) -> AppResult<SharedBook> {
    let now = now_iso();
    let book_id: String = sqlx::query_scalar(
        "SELECT book_id FROM book_shares
         WHERE token = ? AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > ?)",
    )
    .bind(token)
    .bind(&now)
    .fetch_optional(db)
    .await?
    .ok_or(AppError::NotFound)?;
    let mut book = load_book(db, book_id).await?;
    book.file = load_file(db, state, &book.book_id).await?;
    Ok(book)
}

type BookRow = (String, String, Option<String>, Option<f64>, Option<String>, Option<i64>, Option<String>, i64);

/// Buchdaten ohne Datei.
async fn load_book(db: &SqlitePool, book_id: String) -> AppResult<SharedBook> {
    let row: Option<BookRow> = sqlx::query_as(
        "SELECT title, authors, series, series_index, published_date, page_count, description, has_cover
         FROM books WHERE id = ?",
    )
    .bind(&book_id)
    .fetch_optional(db)
    .await?;
    let (title, authors, series, series_index, published_date, page_count, description, has_cover) =
        row.ok_or(AppError::NotFound)?;
    Ok(SharedBook {
        book_id,
        title,
        authors: serde_json::from_str(&authors).unwrap_or_default(),
        series,
        series_index,
        published_date,
        page_count,
        description,
        has_cover: has_cover != 0,
        file: None,
    })
}

async fn load_file(db: &SqlitePool, state: &AppState, book_id: &str) -> AppResult<Option<(String, String, String)>> {
    let file_row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT file_path, format, original_name FROM book_files WHERE book_id = ? ORDER BY rowid LIMIT 1",
    )
    .bind(book_id)
    .fetch_optional(db)
    .await?;
    if let Some((path, format, original)) = file_row {
        if tokio::fs::try_exists(state.config.books_dir().join(&path)).await.unwrap_or(false) {
            return Ok(Some((path, format, original)));
        }
    }

    Ok(None)
}

/// Öffentlich gezeigtes Zitat. Notiz, Bewertung und Kategorien bleiben privat.
pub struct SharedQuote {
    pub text: String,
    pub page_ref: Option<String>,
    /// Buchdaten ohne Datei: ein geteiltes Zitat gibt nie einen Download frei.
    pub book: SharedBook,
}

/// Wie `load_shared`. Sieht der Besitzer das Buch selbst nicht mehr, ist auch der Link ungültig.
pub async fn load_shared_quote(db: &SqlitePool, token: &str) -> AppResult<SharedQuote> {
    let now = now_iso();
    let row: Option<(String, i64)> = sqlx::query_as(
        "SELECT quote_id, user_id FROM quote_shares
         WHERE token = ? AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > ?)",
    )
    .bind(token)
    .bind(&now)
    .fetch_optional(db)
    .await?;
    let (quote_id, user_id) = row.ok_or(AppError::NotFound)?;
    let quote = crate::quotes::get_quote(db, user_id, &quote_id).await?;
    Ok(SharedQuote { text: quote.quote_text, page_ref: quote.page_ref, book: load_book(db, quote.book_id).await? })
}

fn escape(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn html_response(status: StatusCode, body: String) -> Response {
    (
        status,
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8".to_string()),
            (header::REFERRER_POLICY, "no-referrer".to_string()),
            (header::CACHE_CONTROL, "private, no-cache".to_string()),
            (header::HeaderName::from_static("x-robots-tag"), "noindex, nofollow".to_string()),
        ],
        body,
    )
        .into_response()
}

fn not_found_page() -> Response {
    let body = r#"<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Nicht gefunden</title><link rel="stylesheet" href="/css/style.css"></head><body><main class="share-page"><h1>Nicht gefunden</h1><p class="meta-label">Dieser Link ist nicht mehr gültig.</p></main></body></html>"#;
    html_response(StatusCode::NOT_FOUND, body.to_string())
}

/// Seiten-HTML: Bauhaus-Layout aus der vorhandenen Stylesheet-Datei, keine Skripte, keine Drittanbieter.
///
/// `base` ist der Pfad des Links, `page` der Pfad dieser Seite (beim Zitat liegt die Buchseite darunter).
pub fn render_share_page(book: &SharedBook, base: &str, page: &str, origin: &str) -> String {
    let page_url = format!("{origin}{page}");
    let qr_svg = qr::encode(page_url.as_bytes())
        .map(|code| qr::to_svg(&code, "QR-Code zur Buchseite"))
        .unwrap_or_default();
    let back = if page == base {
        String::new()
    } else {
        format!(r#"<a class="btn btn--outline" href="{base}" title="Zurück zum geteilten Zitat">Zum Zitat</a>"#)
    };
    let title = escape(&book.title);
    let authors = if book.authors.is_empty() {
        "Unbekannt".to_string()
    } else {
        escape(&book.authors.join(", "))
    };

    let cover = if book.has_cover {
        format!(
            r#"<img class="share-cover-img" src="{base}/cover" alt="Cover von {title}" width="300" height="450" loading="lazy" decoding="async" />"#
        )
    } else {
        format!(r#"<div class="cover-fallback share-cover-fallback"><span class="cover-fallback-title">{title}</span></div>"#)
    };

    let mut facts = String::new();
    if let Some(series) = book.series.as_deref().filter(|s| !s.trim().is_empty()) {
        let idx = book
            .series_index
            .map(|i| format!(" {}", if i.fract() == 0.0 { format!("{}", i as i64) } else { i.to_string() }))
            .unwrap_or_default();
        facts.push_str(&format!("<div><dt>Reihe</dt><dd>{}{}</dd></div>", escape(series), escape(&idx)));
    }
    if let Some(year) = book.published_date.as_deref().and_then(|d| d.get(0..4)) {
        facts.push_str(&format!("<div><dt>Jahr</dt><dd>{}</dd></div>", escape(year)));
    }
    if let Some(pages) = book.page_count {
        facts.push_str(&format!("<div><dt>Seiten</dt><dd>{pages}</dd></div>"));
    }
    let facts = if facts.is_empty() { String::new() } else { format!("<dl class=\"share-facts\">{facts}</dl>") };

    let description = book
        .description
        .as_deref()
        .map(strip_html)
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty())
        .map(|d| format!("<p class=\"share-desc\">{}</p>", escape(&d).replace('\n', "<br>")))
        .unwrap_or_default();

    let download = match &book.file {
        Some((_, format, original)) => format!(
            r#"<a class="btn btn--primary" href="{base}/download" download="{}" title="{} herunterladen">{} herunterladen</a>"#,
            escape(original),
            escape(format),
            escape(&format.to_uppercase())
        ),
        None => String::new(),
    };

    format!(
        r#"<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>{title} · Bibliothek</title>
<link rel="stylesheet" href="/css/style.css">
<style>
.share-page {{ box-sizing: border-box; width: 100%; max-width: 980px; margin: 0 auto; padding: 24px 16px 48px; }}
.share-head {{ display: flex; align-items: center; gap: 10px; margin-bottom: 24px; }}
.share-head .meta-label {{ margin: 0; }}
.share-grid {{ display: grid; grid-template-columns: minmax(0, 300px) minmax(0, 1fr); gap: 28px; align-items: start; }}
.share-cover-img, .share-cover-fallback {{ width: 100%; max-width: 300px; aspect-ratio: 2 / 3; height: auto; border-radius: var(--radius-sm); display: block; }}
.share-cover-img {{ object-fit: cover; background: var(--surface); }}
.share-title {{ font-family: "Instrument Serif", serif; font-weight: 400; font-size: clamp(30px, 6vw, 44px); line-height: 1.1; margin: 0 0 8px; color: var(--ink); overflow-wrap: anywhere; }}
.share-authors {{ font-size: 17px; color: var(--ink-2); margin: 0 0 16px; }}
.share-facts {{ display: flex; flex-wrap: wrap; gap: 8px 22px; margin: 0 0 16px; }}
.share-facts dt {{ font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: .06em; }}
.share-facts dd {{ margin: 2px 0 0; font-variant-numeric: tabular-nums; color: var(--ink); }}
.share-desc {{ color: var(--ink-2); line-height: 1.55; max-width: 62ch; }}
.share-actions {{ display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin: 20px 0; }}
.share-actions .btn {{ min-height: 44px; display: inline-flex; align-items: center; padding: 0 16px; text-decoration: none; }}
.share-qr {{ margin-top: 28px; display: inline-flex; flex-direction: column; gap: 8px; }}
.share-qr svg {{ width: 180px; height: 180px; display: block; border-radius: var(--radius-sm); }}
@media (max-width: 640px) {{ .share-grid {{ grid-template-columns: 1fr; }} .share-cover-img, .share-cover-fallback {{ max-width: 220px; }} }}
</style>
</head>
<body>
<main class="share-page">
  <header class="share-head">
    <p class="meta-label">Bibliothek · Geteiltes Buch</p>
  </header>
  <div class="share-grid">
    <div>{cover}</div>
    <article>
      <h1 class="share-title">{title}</h1>
      <p class="share-authors">{authors}</p>
      {facts}
      {description}
      <div class="share-actions">{download}{back}</div>
      <figure class="share-qr" style="margin:0">{qr_svg}<figcaption class="meta-label">QR-Code zu dieser Seite</figcaption></figure>
    </article>
  </div>
</main>
</body>
</html>"#
    )
}

pub async fn serve_share_page(
    State(state): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Ok(book) = load_shared(&state.db, &state, &token).await else {
        return not_found_page();
    };
    let origin = derive_origin(&headers).unwrap_or_default();
    let base = format!("/s/{token}");
    html_response(StatusCode::OK, render_share_page(&book, &base, &base, &origin))
}

/// Seite des geteilten Zitats, mit Link auf die Buchseite darunter.
pub fn render_quote_page(quote: &SharedQuote, token: &str, origin: &str) -> String {
    let base = format!("/s/q/{token}");
    let qr_svg = qr::encode(format!("{origin}{base}").as_bytes())
        .map(|code| qr::to_svg(&code, "QR-Code zum Zitat"))
        .unwrap_or_default();
    let title = escape(&quote.book.title);
    let authors = if quote.book.authors.is_empty() { "Unbekannt".to_string() } else { escape(&quote.book.authors.join(", ")) };
    let text = escape(quote.text.trim()).replace('\n', "<br>");
    let page_ref = quote
        .page_ref
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(|p| format!(r#"<p class="meta-label">{}</p>"#, escape(p)))
        .unwrap_or_default();
    let cover = if quote.book.has_cover {
        format!(r#"<img class="sq-cover" src="{base}/cover" alt="" width="96" height="144" decoding="async" />"#)
    } else {
        String::new()
    };
    // Vorschau in Messengern.
    let mut excerpt: String = quote.text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(201).collect();
    if excerpt.chars().count() > 200 {
        excerpt.pop();
        excerpt.push('…');
    }
    let og_image = if quote.book.has_cover && !origin.is_empty() {
        format!(r#"<meta property="og:image" content="{}{base}/cover">"#, escape(origin))
    } else {
        String::new()
    };
    let size = match quote.text.chars().count() {
        0..=160 => "clamp(30px, 6vw, 46px)",
        161..=500 => "clamp(24px, 4.5vw, 34px)",
        _ => "clamp(19px, 3vw, 23px)",
    };

    format!(
        r#"<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Zitat aus {title} · Bibliothek</title>
<meta property="og:title" content="{title}, {authors}">
<meta property="og:description" content="„{excerpt}“">
{og_image}
<link rel="stylesheet" href="/css/style.css">
<style>
.sq-page {{ box-sizing: border-box; width: 100%; max-width: 820px; margin: 0 auto; padding: 24px 16px 48px; }}
.sq-text {{ font-family: "Instrument Serif", serif; font-weight: 400; font-size: {size}; line-height: 1.3; color: var(--ink); margin: 28px 0 12px; padding: 0; border: 0; overflow-wrap: anywhere; }}
.sq-book {{ display: flex; gap: 16px; align-items: center; margin-top: 28px; padding-top: 20px; border-top: 1px solid var(--line); }}
.sq-cover {{ width: 96px; height: 144px; object-fit: cover; border-radius: var(--radius-sm); flex: none; background: var(--surface); }}
.sq-title {{ font-weight: 700; font-size: 18px; margin: 0 0 4px; color: var(--ink); overflow-wrap: anywhere; }}
.sq-authors {{ margin: 0 0 12px; color: var(--ink-2); }}
.sq-book .btn {{ min-height: 44px; display: inline-flex; align-items: center; padding: 0 16px; text-decoration: none; }}
.sq-qr {{ margin: 32px 0 0; display: inline-flex; flex-direction: column; gap: 8px; }}
.sq-qr svg {{ width: 150px; height: 150px; display: block; border-radius: var(--radius-sm); }}
</style>
</head>
<body>
<main class="sq-page">
  <p class="meta-label">Bibliothek · Geteiltes Zitat</p>
  <h1 class="visually-hidden" style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);">Zitat aus {title}</h1>
  <blockquote class="sq-text">„{text}“</blockquote>
  {page_ref}
  <div class="sq-book">
    {cover}
    <div>
      <p class="sq-title">{title}</p>
      <p class="sq-authors">{authors}</p>
      <a class="btn btn--primary" href="{base}/buch" title="Seite zum Buch öffnen">Zum Buch</a>
    </div>
  </div>
  <figure class="sq-qr">{qr_svg}<figcaption class="meta-label">QR-Code zu diesem Zitat</figcaption></figure>
</main>
</body>
</html>"#,
        excerpt = escape(&excerpt),
    )
}

pub async fn serve_quote_page(State(state): State<AppState>, Path(token): Path<String>, headers: HeaderMap) -> Response {
    let Ok(quote) = load_shared_quote(&state.db, &token).await else {
        return not_found_page();
    };
    let origin = derive_origin(&headers).unwrap_or_default();
    html_response(StatusCode::OK, render_quote_page(&quote, &token, &origin))
}

pub async fn serve_quote_book_page(
    State(state): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Response {
    let Ok(quote) = load_shared_quote(&state.db, &token).await else {
        return not_found_page();
    };
    let origin = derive_origin(&headers).unwrap_or_default();
    let base = format!("/s/q/{token}");
    html_response(StatusCode::OK, render_share_page(&quote.book, &base, &format!("{base}/buch"), &origin))
}

pub async fn quote_cover(State(state): State<AppState>, Path(token): Path<String>) -> AppResult<Response> {
    let quote = load_shared_quote(&state.db, &token).await?;
    cover_response(&state, &quote.book).await
}

pub async fn quote_qr_svg(
    State(state): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> AppResult<Response> {
    load_shared_quote(&state.db, &token).await?;
    qr_response(&headers, &format!("/s/q/{token}"), "QR-Code zum Zitat")
}

pub async fn share_cover(State(state): State<AppState>, Path(token): Path<String>) -> AppResult<Response> {
    let book = load_shared(&state.db, &state, &token).await?;
    cover_response(&state, &book).await
}

async fn cover_response(state: &AppState, book: &SharedBook) -> AppResult<Response> {
    if !book.has_cover {
        return Err(AppError::NotFound);
    }
    let bytes = covers::read_cover_bytes(state, &book.book_id, false).await?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "private, max-age=3600"),
        ],
        bytes,
    )
        .into_response())
}

/// Download nur, wenn eine Datei vorhanden ist (sonst 404).
pub async fn share_download(State(state): State<AppState>, Path(token): Path<String>) -> AppResult<Response> {
    let book = load_shared(&state.db, &state, &token).await?;
    let (rel_path, format, original_name) = book.file.clone().ok_or(AppError::NotFound)?;
    let file = tokio::fs::File::open(state.config.books_dir().join(&rel_path))
        .await
        .map_err(|_| AppError::NotFound)?;
    let size = file.metadata().await?.len();
    let mime = match format.as_str() {
        "epub" => "application/epub+zip",
        "mobi" => "application/x-mobipocket-ebook",
        "azw3" => "application/vnd.amazon.ebook",
        _ => "application/octet-stream",
    };
    let ascii_name: String = original_name
        .chars()
        .map(|c| if c.is_ascii() && c != '"' && c != '\\' { c } else { '_' })
        .collect();
    let disp = format!(
        "attachment; filename=\"{}\"; filename*=UTF-8''{}",
        ascii_name,
        encode_rfc5987(&original_name)
    );
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, size)
        .header(header::CONTENT_DISPOSITION, disp)
        .header(header::REFERRER_POLICY, "no-referrer")
        .header(header::CACHE_CONTROL, "private, no-cache")
        .body(Body::from_stream(ReaderStream::new(file)))
        .map_err(|e| AppError::Internal(e.into()))
}

pub async fn share_qr_svg(
    State(state): State<AppState>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> AppResult<Response> {
    load_shared(&state.db, &state, &token).await?;
    qr_response(&headers, &format!("/s/{token}"), "QR-Code zur Buchseite")
}

fn qr_response(headers: &HeaderMap, path: &str, label: &str) -> AppResult<Response> {
    let origin = derive_origin(headers).ok_or_else(|| AppError::bad("Die Adresse des Servers ist unbekannt."))?;
    let code = qr::encode(format!("{origin}{path}").as_bytes()).map_err(AppError::bad)?;
    let svg = qr::to_svg(&code, label);
    Ok((
        [
            (header::CONTENT_TYPE, "image/svg+xml"),
            (header::CACHE_CONTROL, "private, max-age=3600"),
        ],
        svg,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::test_state;

    async fn insert_book(state: &AppState, id: &str, owner: i64, has_file: Option<&str>) {
        let now = now_iso();
        sqlx::query(
            "INSERT INTO books (id, title, authors, added_by, shared, description, page_count, created_at, updated_at)
             VALUES (?, 'Testbuch Teilen', '[\"Max Muster\"]', ?, 0, '<b>Kurz</b> Text', 123, ?, ?)",
        )
        .bind(id)
        .bind(owner)
        .bind(&now)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();
        if let Some(path) = has_file {
            let full = state.config.books_dir().join(path);
            std::fs::create_dir_all(full.parent().unwrap()).unwrap();
            std::fs::write(&full, b"dummy epub bytes").unwrap();
            sqlx::query(
                "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256)
                 VALUES (?, ?, 'epub', ?, 'testbuch.epub', 16, 'x')",
            )
            .bind(format!("f_{id}"))
            .bind(id)
            .bind(path)
            .execute(&state.db)
            .await
            .unwrap();
        }
    }

    fn user(id: i64, name: &str) -> CurrentUser {
        CurrentUser {
            id,
            username: name.into(),
            display_name: None,
        }
    }

    #[test]
    fn token_is_22_url_safe_chars_and_unique() {
        let a = new_token();
        let b = new_token();
        assert_eq!(a.len(), 22);
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
        assert_ne!(a, b);
    }

    #[test]
    fn base64url_known_vector() {
        // "foobar" -> Zm9vYmFy (base64url ohne Auffüllung, gleiche Zeichen wie Standard-base64 hier)
        assert_eq!(base64url(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64url(&[0xfb, 0xff]), "-_8");
    }

    #[tokio::test]
    async fn stranger_cannot_share_and_revoked_link_is_404() {
        let (state, owner) = test_state("share_owner").await;
        let stranger: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('anna') RETURNING id")
            .fetch_one(&state.db)
            .await
            .unwrap();
        insert_book(&state, "bk_share", owner, None).await;

        // Fremder Nutzer: privates Buch ist unsichtbar (404), kein Link entsteht.
        let err = create_share_db(&state, &user(stranger, "anna"), "bk_share").await.unwrap_err();
        assert!(matches!(err, AppError::NotFound));
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM book_shares").fetch_one(&state.db).await.unwrap();
        assert_eq!(count, 0);

        // Eigentümer bekommt einen Link, ein zweiter Aufruf liefert denselben aktiven Link.
        let token = create_share_db(&state, &user(owner, "moritz"), "bk_share").await.unwrap();
        let again = create_share_db(&state, &user(owner, "moritz"), "bk_share").await.unwrap();
        assert_eq!(token, again);
        assert!(load_shared(&state.db, &state, &token).await.is_ok());

        // Widerruf: der Link ist danach 404, auch die Seite.
        let revoked = revoke_share_db(&state, &user(owner, "moritz"), "bk_share").await.unwrap();
        assert_eq!(revoked, 1);
        assert!(matches!(load_shared(&state.db, &state, &token).await, Err(AppError::NotFound)));
        let resp = not_found_page();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);

        // Nach Widerruf entsteht ein neuer, anderer Link.
        let fresh = create_share_db(&state, &user(owner, "moritz"), "bk_share").await.unwrap();
        assert_ne!(fresh, token);
        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn download_only_when_file_exists() {
        let (state, owner) = test_state("share_dl").await;
        insert_book(&state, "bk_nofile", owner, None).await;
        insert_book(&state, "bk_file", owner, Some("bk_file/f.epub")).await;
        let u = user(owner, "moritz");
        let t_nofile = create_share_db(&state, &u, "bk_nofile").await.unwrap();
        let t_file = create_share_db(&state, &u, "bk_file").await.unwrap();

        let no = load_shared(&state.db, &state, &t_nofile).await.unwrap();
        assert!(no.file.is_none());
        assert!(matches!(share_download(State(state.clone()), Path(t_nofile.clone())).await, Err(AppError::NotFound)));

        let yes = load_shared(&state.db, &state, &t_file).await.unwrap();
        assert!(yes.file.is_some());
        let resp = share_download(State(state.clone()), Path(t_file.clone())).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn public_page_shows_only_book_data_and_qr() {
        let (state, owner) = test_state("share_page").await;
        insert_book(&state, "bk_page", owner, None).await;
        let token = create_share_db(&state, &user(owner, "moritz"), "bk_page").await.unwrap();
        let book = load_shared(&state.db, &state, &token).await.unwrap();
        let html = render_share_page(&book, &format!("/s/{token}"), &format!("/s/{token}"), "https://bib.example.org");
        assert!(html.contains("noindex"));
        assert!(html.contains("Testbuch Teilen"));
        assert!(html.contains("<svg "), "QR-Code als Inline-SVG");
        assert!(!html.contains("<script"));
        assert!(!html.contains("moritz"), "keine Nutzerdaten auf der Seite");
        assert!(!html.contains("<b>"), "Beschreibung wird als Text ausgegeben");
        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn shared_quote_page_hides_private_data_and_never_offers_the_file() {
        let (state, owner) = test_state("share_quote").await;
        insert_book(&state, "bk_q", owner, Some("bk_q/f.epub")).await;
        let me = user(owner, "moritz");
        let anna: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('anna') RETURNING id")
            .fetch_one(&state.db)
            .await
            .unwrap();
        let quote = crate::quotes::create_quote(
            &state.db,
            owner,
            "bk_q",
            crate::quotes::QuoteInput {
                quote_text: "Ein <script>alert(1)</script> Satz".into(),
                page_ref: Some("S. 7".into()),
                note: Some("meine geheime Notiz".into()),
                is_favorite: false,
                is_shared: false,
                categories: vec!["Privatkram".into()],
                rating: Some(3),
            },
        )
        .await
        .unwrap();
        assert!(!quote.is_public);
        assert!(create_quote_share_db(&state, &user(anna, "anna"), &quote.id).await.is_err());

        let token = create_quote_share_db(&state, &me, &quote.id).await.unwrap();
        assert_eq!(token, create_quote_share_db(&state, &me, &quote.id).await.unwrap());
        assert!(crate::quotes::get_quote(&state.db, owner, &quote.id).await.unwrap().is_public);
        let shared = load_shared_quote(&state.db, &token).await.unwrap();
        let base = format!("/s/q/{token}");
        let page = render_quote_page(&shared, &token, "https://bib.example.org");
        let book = render_share_page(&shared.book, &base, &format!("{base}/buch"), "https://bib.example.org");
        assert!(page.contains("Testbuch Teilen") && page.contains("S. 7") && page.contains(&format!("{base}/buch")));
        assert!(book.contains("Zum Zitat"));
        for html in [&page, &book] {
            for private in ["<script", "Notiz", "Privatkram", "moritz", "herunterladen", "/download"] {
                assert!(!html.contains(private), "{private} steht auf der Seite");
            }
        }
        // Das Zitat macht das Buch nicht über den Buchlink erreichbar.
        assert!(load_shared(&state.db, &state, &token).await.is_err());

        let _ = revoke_quote_share(State(state.clone()), Extension(me.clone()), Path(quote.id.clone())).await.unwrap();
        assert!(load_shared_quote(&state.db, &token).await.is_err());
        let fresh = create_quote_share_db(&state, &me, &quote.id).await.unwrap();
        assert_ne!(fresh, token);
        crate::quotes::delete_quote(&state.db, owner, &quote.id).await.unwrap();
        assert!(load_shared_quote(&state.db, &fresh).await.is_err());
        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn share_link_expiry_is_enforced_and_updatable() {
        let (state, owner) = test_state("share_expiry").await;
        insert_book(&state, "bk_exp", owner, None).await;
        let me = user(owner, "moritz");

        // Mit 7 Tagen Ablaufdatum anlegen
        let (token, exp) = create_share_with_expiry_db(&state, &me, "bk_exp", Some(7)).await.unwrap();
        assert!(exp.is_some());
        assert!(load_shared(&state.db, &state, &token).await.is_ok());

        // Ablaufdatum auf unbegrenzt (0) ändern behält denselben Token
        let (same_token, exp_none) = create_share_with_expiry_db(&state, &me, "bk_exp", Some(0)).await.unwrap();
        assert_eq!(same_token, token);
        assert!(exp_none.is_none());

        // Ungültige Gültigkeit wird abgelehnt
        assert!(create_share_with_expiry_db(&state, &me, "bk_exp", Some(999)).await.is_err());

        // Abgelaufener Link liefert NotFound und ein neuer Aufruf erzeugt einen frischen Token
        sqlx::query("UPDATE book_shares SET expires_at = '2020-01-01T00:00:00Z' WHERE token = ?")
            .bind(&token)
            .execute(&state.db)
            .await
            .unwrap();
        assert!(load_shared(&state.db, &state, &token).await.is_err());

        let (fresh_token, fresh_exp) = create_share_with_expiry_db(&state, &me, "bk_exp", Some(30)).await.unwrap();
        assert_ne!(fresh_token, token);
        assert!(fresh_exp.is_some());
        assert!(load_shared(&state.db, &state, &fresh_token).await.is_ok());
        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}
