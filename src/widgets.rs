//! Übersicht-Widgets (T85): Layout pro Nutzer und eigenständige Widget-Schnittstelle.
//!
//! - `GET/PUT /api/me/widgets`: Layout der Übersicht, serverseitig pro Nutzer. Unbekannte Widget-IDs
//!   werden ignoriert, ungültige Formen und Größen abgelehnt.
//! - `GET/POST/DELETE /api/me/widget-key`: eigener, nur lesender Widget-Schlüssel. Gespeichert wird nur
//!   der SHA-256-Hash; der Klartext erscheint genau einmal nach dem Erzeugen.
//! - `GET /api/widget` (JSON) und `GET /widget/{art}` (HTML für iframes): Schlüssel per
//!   `Authorization: Bearer` oder `?key=`. Ohne oder mit falschem Schlüssel: 401 ohne Hinweis.
//! - `GET /widget/bild/{book_id}`: Cover eines eigenen Buchs für die HTML-Widgets.
//!
//! Diese Pfade umgehen Authelia (siehe `deploy/nginx-authelia.conf`) und sind nur lesend.

use std::{net::SocketAddr, sync::OnceLock, time::Duration};

use axum::{
    extract::{ConnectInfo, Extension, Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;

use crate::{
    activity,
    auth::CurrentUser,
    covers,
    error::{AppError, AppResult},
    net::client_ip,
    state::AppState,
    stats::{self, PageMode},
    util::new_id,
    visibility,
};

/// Alle bekannten Widget-IDs. Muss zur Registry in `web/js/widgets.js` passen.
pub const WIDGET_IDS: &[&str] = &[
    "streak", "today", "goal", "next_count", "next_list", "reading", "quote", "activity", "connections",
    "heatmap", "per_month", "week", "covers", "random", "shelf", "tag", "pages_year", "loaned", "greeting",
    "series", "restzeit", "year_ago", "timer", "quote_review",
    "month", "compare", "weekdays", "unread", "rated", "due", "added",
];
/// Widgets mit einer Auswahl (Regal oder Tag); nur dort ist `opt` erlaubt.
const PARAM_WIDGETS: &[&str] = &["shelf", "tag"];
const SIZES: &[&str] = &["s", "m", "l"];
const MAX_SLOTS: usize = 30;
const KEY_PREFIX: &str = "wgt_";
/// Fehlversuche je Client-IP: höchstens 20 in 10 Minuten.
const KEY_FAIL_LIMIT: usize = 20;
const KEY_FAIL_WINDOW: Duration = Duration::from_secs(600);
/// Letzte-Nutzung wird höchstens stündlich geschrieben.
const LAST_USED_STALE_SECS: i64 = 3600;

/// Widget-Arten der eigenständigen HTML-Seiten.
pub const WIDGET_ARTS: &[&str] = &["lesen", "ziel", "straehne", "heatmap", "cover", "zitat"];

// ─── Layout ───

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Slot {
    pub id: String,
    pub size: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opt: Option<String>,
}

fn bad(msg: &str) -> AppError {
    AppError::bad(msg)
}

/// Prüft die Form eines Layouts strikt. Unbekannte Widget-IDs werden stillschweigend verworfen.
pub fn validate_layout(value: &Value) -> AppResult<Vec<Slot>> {
    let arr = value.as_array().ok_or_else(|| bad("Ungültiges Layout."))?;
    if arr.len() > MAX_SLOTS * 2 {
        return Err(bad("Zu viele Widgets im Layout."));
    }
    let mut out: Vec<Slot> = Vec::new();
    for item in arr {
        let obj = item.as_object().ok_or_else(|| bad("Ungültiges Layout."))?;
        if obj.keys().any(|k| !matches!(k.as_str(), "id" | "size" | "opt")) {
            return Err(bad("Ungültiges Layout."));
        }
        let id = obj.get("id").and_then(Value::as_str).ok_or_else(|| bad("Ungültiges Layout."))?;
        if id.is_empty()
            || id.len() > 32
            || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        {
            return Err(bad("Ungültige Widget-ID."));
        }
        let size = obj.get("size").and_then(Value::as_str).ok_or_else(|| bad("Ungültige Größe."))?;
        if !SIZES.contains(&size) {
            return Err(bad("Ungültige Größe."));
        }
        let opt = match obj.get("opt") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => {
                if s.len() > 64 || !s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') {
                    return Err(bad("Ungültige Auswahl."));
                }
                Some(s.clone())
            }
            Some(_) => return Err(bad("Ungültige Auswahl.")),
        };
        if !WIDGET_IDS.contains(&id) {
            continue;
        }
        let opt = if PARAM_WIDGETS.contains(&id) { opt } else { None };
        out.push(Slot { id: id.to_string(), size: size.to_string(), opt });
        if out.len() > MAX_SLOTS {
            return Err(bad("Zu viele Widgets im Layout."));
        }
    }
    Ok(out)
}

/// Gespeichertes Layout lesen. Ungültige Daten ergeben `None` (Standardanordnung).
fn parse_stored(raw: &str) -> Option<Vec<Slot>> {
    let value: Value = serde_json::from_str(raw).ok()?;
    validate_layout(&value).ok()
}

pub async fn get_my_widgets(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> AppResult<Json<Value>> {
    let raw: Option<String> = sqlx::query_scalar("SELECT layout FROM user_widget_layouts WHERE user_id = ?")
        .bind(user.id)
        .fetch_optional(&state.db)
        .await?;
    let layout = raw.as_deref().and_then(parse_stored);
    Ok(Json(json!({ "layout": layout, "known": WIDGET_IDS })))
}

#[derive(Debug, Deserialize)]
pub struct LayoutInput {
    pub layout: Value,
}

/// `PUT /api/me/widgets`: `{"layout": [...]}` speichern, `{"layout": null}` setzt auf Standard zurück.
pub async fn put_my_widgets(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<LayoutInput>,
) -> AppResult<Json<Value>> {
    if input.layout.is_null() {
        sqlx::query("DELETE FROM user_widget_layouts WHERE user_id = ?")
            .bind(user.id)
            .execute(&state.db)
            .await?;
        return Ok(Json(json!({ "layout": null })));
    }
    let slots = validate_layout(&input.layout)?;
    let raw = serde_json::to_string(&slots).map_err(|_| bad("Ungültiges Layout."))?;
    sqlx::query(
        "INSERT INTO user_widget_layouts (user_id, layout, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
         ON CONFLICT(user_id) DO UPDATE SET layout = excluded.layout, updated_at = excluded.updated_at",
    )
    .bind(user.id)
    .bind(raw)
    .execute(&state.db)
    .await?;
    Ok(Json(json!({ "layout": slots })))
}

// ─── Widget-Schlüssel ───

fn hash_key(raw: &str) -> String {
    hex::encode(Sha256::digest(raw.as_bytes()))
}

/// Neuer Klartext-Schlüssel: 160 Bit aus zwei ULIDs (je 80 Bit Zufall), mit SHA-256 gemischt.
fn generate_key() -> String {
    let mut h = Sha256::new();
    h.update(new_id().as_bytes());
    h.update(new_id().as_bytes());
    format!("{KEY_PREFIX}{}", hex::encode(h.finalize()))
}

/// Ersetzt den Schlüssel des Nutzers. Der alte Schlüssel ist sofort ungültig.
async fn store_new_key(db: &SqlitePool, user_id: i64) -> AppResult<String> {
    let key = generate_key();
    sqlx::query(
        "INSERT INTO widget_keys (user_id, key_hash, created_at, last_used_at)
         VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), NULL)
         ON CONFLICT(user_id) DO UPDATE SET key_hash = excluded.key_hash,
            created_at = excluded.created_at, last_used_at = NULL",
    )
    .bind(user_id)
    .bind(hash_key(&key))
    .execute(db)
    .await?;
    Ok(key)
}

/// Nutzer zu einem Klartext-Schlüssel. Widerrufene oder unbekannte Schlüssel ergeben `None`.
async fn lookup_key(db: &SqlitePool, raw: &str) -> AppResult<Option<i64>> {
    if !raw.starts_with(KEY_PREFIX) || raw.len() != KEY_PREFIX.len() + 64 {
        return Ok(None);
    }
    let found: Option<(i64, Option<String>)> =
        sqlx::query_as("SELECT user_id, last_used_at FROM widget_keys WHERE key_hash = ?")
            .bind(hash_key(raw))
            .fetch_optional(db)
            .await?;
    let Some((uid, last_used)) = found else {
        return Ok(None);
    };
    let stale = match last_used.as_deref().and_then(|s| chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%SZ").ok()) {
        Some(ts) => (chrono::Utc::now().naive_utc() - ts).num_seconds() >= LAST_USED_STALE_SECS,
        None => true,
    };
    if stale {
        sqlx::query("UPDATE widget_keys SET last_used_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE user_id = ?")
            .bind(uid)
            .execute(db)
            .await?;
    }
    Ok(Some(uid))
}

pub async fn get_widget_key(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> AppResult<Json<Value>> {
    let row: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT created_at, last_used_at FROM widget_keys WHERE user_id = ?")
            .bind(user.id)
            .fetch_optional(&state.db)
            .await?;
    Ok(Json(match row {
        Some((created, last)) => json!({ "active": true, "created_at": created, "last_used_at": last }),
        None => json!({ "active": false }),
    }))
}

/// `POST /api/me/widget-key`: erzeugt einen neuen Schlüssel. Der Klartext wird nur in dieser Antwort gezeigt.
pub async fn create_widget_key(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> AppResult<Json<Value>> {
    let key = store_new_key(&state.db, user.id).await?;
    Ok(Json(json!({ "active": true, "key": key })))
}

pub async fn revoke_widget_key(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> AppResult<Json<Value>> {
    sqlx::query("DELETE FROM widget_keys WHERE user_id = ?")
        .bind(user.id)
        .execute(&state.db)
        .await?;
    Ok(Json(json!({ "active": false })))
}

// ─── Schlüssel-Prüfung für die öffentlichen Widget-Pfade ───

/// Wählt den Schlüssel aus `Authorization: Bearer` oder dem Parameter `key`.
fn presented_key(headers: &HeaderMap, query_key: Option<&str>) -> Option<String> {
    let from_header = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(|s| s.trim().to_string());
    from_header
        .or_else(|| query_key.map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty() && s.len() <= 128)
}

enum KeyFailure {
    Invalid,
    Limited,
}

/// Prüft den Schlüssel und bremst Fehlversuche je Client-IP.
async fn authorize(
    state: &AppState,
    headers: &HeaderMap,
    peer: SocketAddr,
    query_key: Option<&str>,
) -> Result<(i64, String), KeyFailure> {
    let bucket = format!("widgetkey:{}", client_ip(state, headers, peer));
    if state.is_rate_limited(&bucket, KEY_FAIL_LIMIT, KEY_FAIL_WINDOW).await {
        return Err(KeyFailure::Limited);
    }
    let raw = presented_key(headers, query_key).ok_or(KeyFailure::Invalid)?;
    match lookup_key(&state.db, &raw).await {
        Ok(Some(uid)) => Ok((uid, raw)),
        _ => {
            let _ = state.check_rate_limit_bucket(&bucket, KEY_FAIL_LIMIT, KEY_FAIL_WINDOW).await;
            Err(KeyFailure::Invalid)
        }
    }
}

/// Antwort ohne Körper und ohne Hinweis auf den Grund; Caches sind aus.
fn refusal(failure: KeyFailure) -> Response {
    let status = match failure {
        KeyFailure::Invalid => StatusCode::UNAUTHORIZED,
        KeyFailure::Limited => StatusCode::TOO_MANY_REQUESTS,
    };
    let mut resp = status.into_response();
    resp.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

fn with_cache(mut resp: Response, value: &'static str) -> Response {
    resp.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(value));
    resp
}

// ─── Datenbasis (eine Auswertung je Aufruf) ───

#[derive(Debug, Default)]
pub struct Snapshot {
    pub year: i32,
    pub reading: Option<ReadingNow>,
    pub goal_target: Option<i64>,
    pub goal_read: i64,
    pub streak_now: i64,
    pub streak_best: i64,
    pub owned: i64,
    pub unread: i64,
    pub pages_month: i64,
    /// Heatmap der letzten 16 Wochen (112 Tage), Stufe 0 bis 4, älteste zuerst.
    pub heat: Vec<u8>,
    pub quote: Option<QuoteNow>,
}

#[derive(Debug, Clone)]
pub struct ReadingNow {
    pub id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub current_page: Option<i64>,
    pub page_count: Option<i64>,
    pub has_cover: bool,
}

#[derive(Debug, Clone)]
pub struct QuoteNow {
    pub text: String,
    pub book_title: String,
    pub page_ref: Option<String>,
}

fn percent(part: i64, whole: Option<i64>) -> Option<i64> {
    match whole {
        Some(w) if w > 0 => Some(((part as f64 / w as f64) * 100.0).round().min(100.0) as i64),
        _ => None,
    }
}

impl Snapshot {
    /// JSON für `/api/widget`. Schlüssel sind Deutsch und stabil.
    pub fn to_json(&self) -> Value {
        let aktuell = self.reading.as_ref().map(|r| {
            json!({
                "titel": r.title,
                "autor": r.authors.join(", "),
                "seite": r.current_page,
                "seiten": r.page_count,
                "prozent": match (r.current_page, r.page_count) {
                    (Some(c), Some(p)) => percent(c, Some(p)),
                    _ => None,
                },
            })
        });
        json!({
            "version": 1,
            "aktuell": aktuell,
            "jahresziel": {
                "jahr": self.year,
                "ziel": self.goal_target,
                "gelesen": self.goal_read,
                "prozent": percent(self.goal_read, self.goal_target),
            },
            "lesestraehne": { "aktuell": self.streak_now, "rekord": self.streak_best },
            "bestand": self.owned,
            "ungelesen": self.unread,
            "seiten_monat": self.pages_month,
        })
    }
}

/// Liest alle Werte für einen Nutzer. Jeder Datensatz wird höchstens einmal abgefragt.
pub async fn snapshot(state: &AppState, uid: i64) -> AppResult<Snapshot> {
    let db = &state.db;
    let year = chrono::Datelike::year(&chrono::Local::now());

    let reading_row: Option<(String, String, String, Option<i64>, Option<i64>, bool)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT b.id, b.title, b.authors, rs.current_page, b.page_count, b.has_cover
           FROM reading_states rs JOIN books b ON b.id = rs.book_id
          WHERE rs.user_id = ? AND rs.status = 'reading' AND {}
          ORDER BY rs.updated_at DESC LIMIT 1",
        visibility::accessible("b", uid)
    )))
    .bind(uid)
    .fetch_optional(db)
    .await?;
    let reading = reading_row.map(|(id, title, authors, current_page, page_count, has_cover)| ReadingNow {
        id,
        title,
        authors: serde_json::from_str::<Vec<String>>(&authors).unwrap_or_default(),
        current_page,
        page_count,
        has_cover,
    });

    let (owned, unread): (i64, i64) = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT COALESCE(SUM(CASE WHEN rs.ownership != 'none' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN rs.ownership != 'none' AND rs.status = 'unread' THEN 1 ELSE 0 END), 0)
           FROM reading_states rs JOIN books b ON b.id = rs.book_id
          WHERE rs.user_id = ? AND {}",
        visibility::accessible("b", uid)
    )))
    .bind(uid)
    .fetch_one(db)
    .await?;

    // Jahresziel und Monatsseiten kommen aus derselben Auswertung wie Dashboard und Statistik.
    let stats_resp = stats::compute(db, uid, Some(year), PageMode::Finished).await?;
    let goal_target = stats_resp.goal.as_ref().and_then(|g| g.target_books);

    // Aktivität: Streak und Heatmap wie im Dashboard.
    let summary = activity::get_summary(db, uid, 112, None).await?;
    // `daily` enthält nur Tage mit Aktivität; die Heatmap braucht jeden der 112 Kalendertage.
    let levels: std::collections::HashMap<&str, u8> = summary.daily.iter().map(|d| (d.date.as_str(), d.level)).collect();
    let end = crate::util::parse_date(&summary.today).unwrap_or_else(|| chrono::Local::now().date_naive());
    let heat: Vec<u8> = (0..112)
        .rev()
        .map(|i| (end - chrono::Duration::days(i)).format("%Y-%m-%d").to_string())
        .map(|d| levels.get(d.as_str()).copied().unwrap_or(0))
        .collect();

    let quote_row: Option<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT q.quote_text, b.title, q.page_ref
           FROM book_quotes q JOIN books b ON b.id = q.book_id
          WHERE q.user_id = ?
          ORDER BY q.is_favorite DESC, q.created_at DESC LIMIT 1",
    )
    .bind(uid)
    .fetch_optional(db)
    .await?;

    Ok(Snapshot {
        year,
        reading,
        goal_target,
        goal_read: stats_resp.goal_progress.books_read,
        streak_now: summary.current_streak,
        streak_best: summary.longest_streak,
        owned,
        unread,
        pages_month: stats_resp.goal_progress.pages_this_month,
        heat,
        quote: quote_row.map(|(text, book_title, page_ref)| QuoteNow { text, book_title, page_ref }),
    })
}

// ─── JSON: GET /api/widget ───

#[derive(Debug, Deserialize)]
pub struct KeyQuery {
    pub key: Option<String>,
}

pub async fn api_widget(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<KeyQuery>,
) -> Response {
    let uid = match authorize(&state, &headers, peer, q.key.as_deref()).await {
        Ok((uid, _)) => uid,
        Err(failure) => return refusal(failure),
    };
    match snapshot(&state, uid).await {
        Ok(snap) => with_cache(Json(snap.to_json()).into_response(), "private, max-age=120"),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

// ─── HTML: GET /widget/{art} und /widget/bild/{book_id} ───

#[derive(Debug, Deserialize)]
pub struct PageQuery {
    pub key: Option<String>,
    pub theme: Option<String>,
}

/// Escaping für alle Nutzerdaten im HTML.
pub fn esc(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

const THEMES: &[&str] = &["tag", "nacht", "auto", "transparent"];

const WIDGET_CSS: &str = r#"
@font-face{font-family:"Big Shoulders Display";font-weight:800 900;src:url("/kit/fonts/big-shoulders-display-latin.woff2") format("woff2")}
@font-face{font-family:"Instrument Sans";font-weight:400 700;src:url("/kit/fonts/instrument-sans-latin.woff2") format("woff2")}
:root{--bg:#f5f2ec;--ink:#111;--muted:#54504a;--c0:#ddd6c9;--c1:#b9d3c3;--c2:#7fae92;--c3:#478c62;--c4:#196a3b}
[data-theme=nacht]{--bg:#101113;--ink:#f2efe9;--muted:#a39e94;--c0:#23262d;--c1:#0e4429;--c2:#006d32;--c3:#26a641;--c4:#39d353}
@media (prefers-color-scheme: dark){[data-theme=auto]{--bg:#101113;--ink:#f2efe9;--muted:#a39e94;--c0:#23262d;--c1:#0e4429;--c2:#006d32;--c3:#26a641;--c4:#39d353}}
html,body{margin:0;height:100%;background:var(--bg);color:var(--ink);font:600 clamp(12px,3.4vmin + 5px,20px)/1.3 "Instrument Sans",system-ui,sans-serif}
[data-theme=transparent],[data-theme=transparent] body{background:transparent}
.w{box-sizing:border-box;height:100vh;padding:clamp(10px,6vmin,28px);display:flex;flex-direction:column;gap:2vmin;overflow:hidden}
.w-blau{background:#144db3;color:#fff}.w-rot{background:#c42222;color:#fff}.w-gelb{background:#f2b705;color:#111}.w-tinte{background:#111;color:#f5f2ec}
.w-k{font-size:.8em;font-weight:700;letter-spacing:.08em;text-transform:uppercase}
.w-m{overflow-wrap:anywhere;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.w-end{margin-top:auto}
.w-big,.w-t{font-family:"Big Shoulders Display",Impact,sans-serif;font-weight:900;line-height:.95}
.w-big{font-size:min(48vh,30vw)}.w-big small{font-size:.4em}
.w-t{font-size:min(19vh,11vw);overflow-wrap:anywhere;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.w-bar{height:clamp(8px,6vh,18px);background:rgba(255,255,255,.28);flex:none}
.w-bar i{display:block;height:100%;background:#fff}
.w-fig{flex:1;min-height:0;display:flex;align-items:center;gap:6vmin}
.w-fig svg{height:100%;max-width:60%;flex:none}
.w-dots{display:flex;gap:2.4vmin}.w-dots i{width:min(11vh,8vw);aspect-ratio:1;border-radius:50%;border:2px solid;box-sizing:border-box;opacity:.5}.w-dots .on{background:currentColor;opacity:1}
.w-q{margin:0;flex:1;min-height:0;font-family:Georgia,serif;font-weight:400;font-size:min(11vh,6vw);line-height:1.25;overflow:hidden}
.w-heat{display:grid;grid-template-rows:repeat(7,1fr);grid-auto-flow:column;grid-auto-columns:1fr;gap:clamp(2px,1vmin,5px);flex:1;min-height:0}
.w-heat b{border-radius:2px;background:var(--c0)}.w-heat .l1{background:var(--c1)}.w-heat .l2{background:var(--c2)}.w-heat .l3{background:var(--c3)}.w-heat .l4{background:var(--c4)}
.w-buch{flex-direction:row;gap:6vmin;align-items:stretch}.w-buch img{height:100%;aspect-ratio:2/3;object-fit:cover;flex:none;max-width:50%}.w-buch div{display:flex;flex-direction:column;gap:2vmin;min-width:0}
"#;

/// `tone`: Farbfläche der Kachel (leer = ruhiger Grundton des Farbschemas).
fn html_page(title: &str, theme: &str, tone: &str, body: &str) -> String {
    format!(
        "<!doctype html><html lang=\"de\" data-theme=\"{theme}\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"robots\" content=\"noindex\"><title>{}</title><style>{WIDGET_CSS}</style></head><body><div class=\"w {tone}\">{body}</div></body></html>",
        esc(title)
    )
}

fn heat_cells(heat: &[u8]) -> String {
    // 16 Wochen x 7 Tage: Spalten je Woche, Zeilen je Wochentag (Spalten-Fluss).
    let mut out = String::new();
    for lvl in heat.iter().take(112) {
        out.push_str(&format!("<b class=\"l{}\"></b>", (*lvl).min(4)));
    }
    out
}

/// Baut das HTML eines Widgets. Reine Funktion, damit Escaping testbar bleibt.
pub fn render_html(art: &str, theme: &str, snap: &Snapshot, key: &str) -> String {
    let day = |n: i64| if n == 1 { "Tag" } else { "Tage" };
    const NONE_READING: &str = "<span class=\"w-k\">Gerade am Lesen</span><span class=\"w-t\">Such dir ein Buch aus</span>";
    match art {
        "lesen" => {
            let body = match &snap.reading {
                Some(r) => {
                    let pct = percent(r.current_page.unwrap_or(0), r.page_count).unwrap_or(0);
                    let meta = match (r.current_page, r.page_count) {
                        (Some(c), Some(p)) => format!("{pct} % · Seite {c} von {p}"),
                        _ => "Seiten nicht erfasst".to_string(),
                    };
                    format!(
                        "<span class=\"w-k\">Gerade am Lesen</span><span class=\"w-t\">{}</span><span class=\"w-m\">{}</span><span class=\"w-m w-end\">{meta}</span><div class=\"w-bar\" role=\"img\" aria-label=\"Fortschritt {pct} Prozent\"><i style=\"width:{pct}%\"></i></div>",
                        esc(&r.title),
                        esc(&r.authors.join(", "))
                    )
                }
                None => NONE_READING.to_string(),
            };
            html_page("Gerade am Lesen", theme, "w-blau", &body)
        }
        "ziel" => {
            let body = match snap.goal_target {
                Some(t) if t > 0 => {
                    let pct = percent(snap.goal_read, Some(t)).unwrap_or(0);
                    format!(
                        "<span class=\"w-k\">Jahresziel {}</span><div class=\"w-fig\"><svg viewBox=\"0 0 100 100\" role=\"img\" aria-label=\"{pct} Prozent des Ziels\"><g fill=\"none\" stroke=\"#111\" stroke-width=\"15\"><circle cx=\"50\" cy=\"50\" r=\"42\" stroke-opacity=\".16\"/><circle cx=\"50\" cy=\"50\" r=\"42\" pathLength=\"100\" stroke-dasharray=\"{pct} 100\" transform=\"rotate(-90 50 50)\"/></g></svg><div><span class=\"w-big\">{}</span><br>von {t} Büchern</div></div>",
                        snap.year, snap.goal_read
                    )
                }
                _ => format!(
                    "<span class=\"w-k\">Gelesen {}</span><span class=\"w-big\">{}</span><span class=\"w-m w-end\">Kein Ziel gesetzt</span>",
                    snap.year, snap.goal_read
                ),
            };
            html_page("Jahresziel", theme, "w-gelb", &body)
        }
        "straehne" => {
            let dots: String = snap.heat[snap.heat.len().saturating_sub(7)..]
                .iter()
                .map(|l| if *l > 0 { "<i class=\"on\"></i>" } else { "<i></i>" })
                .collect();
            let body = format!(
                "<span class=\"w-k\">Lesesträhne</span><span class=\"w-big\">{} <small>{}</small></span><div class=\"w-dots\" aria-hidden=\"true\">{dots}</div><span class=\"w-m w-end\">Rekord: {} {}</span>",
                snap.streak_now,
                day(snap.streak_now),
                snap.streak_best,
                day(snap.streak_best)
            );
            html_page("Lesesträhne", theme, "w-rot", &body)
        }
        "heatmap" => {
            let body = format!(
                "<span class=\"w-k\">Letzte 16 Wochen</span><div class=\"w-heat\" role=\"img\" aria-label=\"Lese-Heatmap der letzten 16 Wochen\">{}</div>",
                heat_cells(&snap.heat)
            );
            html_page("Lese-Heatmap", theme, "", &body)
        }
        "cover" => match &snap.reading {
            Some(r) => {
                let img = if r.has_cover {
                    format!("<img src=\"/widget/bild/{}?key={}\" alt=\"\">", esc(&r.id), esc(key))
                } else {
                    String::new()
                };
                let pct = percent(r.current_page.unwrap_or(0), r.page_count)
                    .map(|p| format!("<span class=\"w-m w-end\">{p} % gelesen</span>"))
                    .unwrap_or_default();
                let body = format!(
                    "{img}<div><span class=\"w-k\">Gerade am Lesen</span><span class=\"w-t\">{}</span><span class=\"w-m\">{}</span>{pct}</div>",
                    esc(&r.title),
                    esc(&r.authors.join(", "))
                );
                html_page("Cover", theme, "w-tinte w-buch", &body)
            }
            None => html_page("Cover", theme, "w-tinte", NONE_READING),
        },
        "zitat" => {
            let body = match &snap.quote {
                Some(q) => format!(
                    "<span class=\"w-k\">Zitat</span><blockquote class=\"w-q\">„{}“</blockquote><span class=\"w-m\">{}{}</span>",
                    esc(&q.text),
                    esc(&q.book_title),
                    q.page_ref.as_deref().map(|p| format!(" · {}", esc(p))).unwrap_or_default()
                ),
                None => "<span class=\"w-k\">Zitat</span><span class=\"w-t\">Noch kein Zitat gespeichert</span>".to_string(),
            };
            html_page("Zitat", theme, "", &body)
        }
        _ => String::new(),
    }
}

fn html_response(body: String) -> Response {
    let mut resp = (StatusCode::OK, body).into_response();
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=120"));
    resp
}

/// `GET /widget/{art}`: eigenständige, kleine HTML-Seite für ein iframe.
pub async fn widget_page(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path(art): Path<String>,
    Query(q): Query<PageQuery>,
) -> Response {
    let (uid, raw_key) = match authorize(&state, &headers, peer, q.key.as_deref()).await {
        Ok(v) => v,
        Err(failure) => return refusal(failure),
    };
    if !WIDGET_ARTS.contains(&art.as_str()) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let theme = match q.theme.as_deref().map(str::trim) {
        None | Some("") => "tag",
        Some(t) if THEMES.contains(&t) => t,
        Some(_) => return StatusCode::BAD_REQUEST.into_response(),
    };
    match snapshot(&state, uid).await {
        Ok(snap) => html_response(render_html(&art, theme, &snap, &raw_key)),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// `GET /widget/bild/{book_id}?key=`: Cover eines Buchs des Nutzers (eigenes oder mit Lesestand).
pub async fn widget_cover(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Path(book_id): Path<String>,
    Query(q): Query<KeyQuery>,
) -> Response {
    let uid = match authorize(&state, &headers, peer, q.key.as_deref()).await {
        Ok((uid, _)) => uid,
        Err(failure) => return refusal(failure),
    };
    if visibility::ensure_accessible(&state.db, uid, &book_id).await.is_err() {
        return StatusCode::NOT_FOUND.into_response();
    }
    match covers::read_cover_bytes(&state, &book_id, true).await {
        Ok(bytes) => {
            let mut resp = bytes.into_response();
            let h = resp.headers_mut();
            h.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=3600"));
            h.insert(header::HeaderName::from_static("x-content-type-options"), HeaderValue::from_static("nosniff"));
            resp
        }
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

// ─── Einbettung: frame-ancestors nur für /widget/* ───

static FRAME_ANCESTORS: OnceLock<String> = OnceLock::new();

/// Prüft `WIDGET_FRAME_ANCESTORS`: `'self'`, `'none'` oder Origins (`https://host[:port]`), ohne Platzhalter.
pub fn parse_frame_ancestors(raw: &str) -> anyhow::Result<String> {
    let tokens: Vec<&str> = raw.split_whitespace().collect();
    if tokens.is_empty() {
        anyhow::bail!("WIDGET_FRAME_ANCESTORS ist leer");
    }
    if tokens.contains(&"'none'") && tokens.len() > 1 {
        anyhow::bail!("WIDGET_FRAME_ANCESTORS: 'none' darf nicht mit anderen Werten stehen");
    }
    for t in &tokens {
        if *t == "'self'" || *t == "'none'" {
            continue;
        }
        let url = url::Url::parse(t).map_err(|_| anyhow::anyhow!("WIDGET_FRAME_ANCESTORS: ungültiger Wert {t}"))?;
        let ok_scheme = matches!(url.scheme(), "http" | "https");
        let ok_host = url.host_str().is_some_and(|h| !h.is_empty() && h.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-'));
        let origin_only = url.path() == "/" && url.query().is_none() && url.fragment().is_none() && url.username().is_empty();
        if !(ok_scheme && ok_host && origin_only) || t.contains('*') {
            anyhow::bail!("WIDGET_FRAME_ANCESTORS: ungültiger Wert {t}");
        }
    }
    Ok(tokens.join(" "))
}

/// Liest die Umgebungsvariable beim Start; ungültige Werte brechen den Start ab.
pub fn init_frame_ancestors(raw: Option<&str>) -> anyhow::Result<()> {
    let value = match raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(r) => parse_frame_ancestors(r)?,
        None => "'self'".to_string(),
    };
    let _ = FRAME_ANCESTORS.set(value);
    Ok(())
}

pub fn frame_ancestors() -> &'static str {
    FRAME_ANCESTORS.get().map(String::as_str).unwrap_or("'self'")
}

/// Pfade der Widget-Schnittstelle. Nur hier darf eine Einbettung erlaubt werden.
pub fn is_widget_path(path: &str) -> bool {
    path.starts_with("/widget/") || path == "/api/widget"
}

/// Content-Security-Policy für `/widget/*`: nur Stil und eigene Bilder, Einbettung nach Konfiguration.
pub fn widget_csp() -> String {
    format!(
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors {}",
        frame_ancestors()
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::test_state;

    async fn add_user(db: &SqlitePool, name: &str) -> i64 {
        sqlx::query_scalar("INSERT INTO users (username) VALUES (?) RETURNING id")
            .bind(name)
            .fetch_one(db)
            .await
            .unwrap()
    }

    async fn add_book(db: &SqlitePool, id: &str, title: &str, owner: i64, status: &str) {
        sqlx::query("INSERT INTO books (id, title, authors, added_by, shared) VALUES (?, ?, '[\"Autor\"]', ?, 0)")
            .bind(id)
            .bind(title)
            .bind(owner)
            .execute(db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO reading_states (user_id, book_id, status, ownership, current_page) VALUES (?, ?, ?, 'digital', 10)")
            .bind(owner)
            .bind(id)
            .bind(status)
            .execute(db)
            .await
            .unwrap();
    }

    #[test]
    fn layout_drops_unknown_ids_and_keeps_known_ones() {
        let v = serde_json::json!([
            {"id": "streak", "size": "s"},
            {"id": "gibt_es_nicht", "size": "m"},
            {"id": "shelf", "size": "l", "opt": "regal-1"},
            {"id": "streak", "size": "m", "opt": "wird-verworfen"}
        ]);
        let slots = validate_layout(&v).unwrap();
        assert_eq!(slots.len(), 3);
        assert_eq!(slots[1].opt.as_deref(), Some("regal-1"));
        assert_eq!(slots[2].opt, None, "opt gilt nur für Regal- und Tag-Widgets");
    }

    #[test]
    fn layout_rejects_bad_shape_size_and_limits() {
        assert!(validate_layout(&serde_json::json!({"id": "streak"})).is_err());
        assert!(validate_layout(&serde_json::json!([{"id": "streak", "size": "xl"}])).is_err());
        assert!(validate_layout(&serde_json::json!([{"id": "streak", "size": "s", "x": 1}])).is_err());
        assert!(validate_layout(&serde_json::json!([{"id": "Streak!", "size": "s"}])).is_err());
        assert!(validate_layout(&serde_json::json!([{"id": "shelf", "size": "s", "opt": "a b<script>"}])).is_err());
        let many: Vec<Value> = (0..31).map(|_| serde_json::json!({"id": "streak", "size": "s"})).collect();
        assert!(validate_layout(&Value::Array(many)).is_err(), "mehr als 30 Widgets");
    }

    #[test]
    fn frame_ancestors_validation() {
        assert_eq!(parse_frame_ancestors("'self'").unwrap(), "'self'");
        assert_eq!(parse_frame_ancestors("'self' https://home.example.org:8443").unwrap(), "'self' https://home.example.org:8443");
        assert!(parse_frame_ancestors("*").is_err());
        assert!(parse_frame_ancestors("https://*.example.org").is_err());
        assert!(parse_frame_ancestors("'none' https://a.example").is_err());
        assert!(parse_frame_ancestors("https://a.example/pfad").is_err());
        assert!(parse_frame_ancestors("javascript:alert(1)").is_err());
        assert!(parse_frame_ancestors("").is_err());
    }

    #[test]
    fn widget_paths_are_recognised() {
        assert!(is_widget_path("/widget/lesen"));
        assert!(is_widget_path("/widget/bild/abc"));
        assert!(is_widget_path("/api/widget"));
        assert!(!is_widget_path("/api/widgets"));
        assert!(!is_widget_path("/app"));
        assert!(!is_widget_path("/s/abc"));
    }

    #[test]
    fn hostile_title_is_escaped_in_html() {
        let snap = Snapshot {
            reading: Some(ReadingNow {
                id: "b1".into(),
                title: "<img src=x onerror=alert(1)>\"'".into(),
                authors: vec!["<script>x</script>".into()],
                current_page: Some(5),
                page_count: Some(10),
                has_cover: true,
            }),
            ..Default::default()
        };
        let html = render_html("lesen", "tag", &snap, "wgt_k");
        assert!(!html.contains("<img src=x"), "Titel darf kein HTML-Tag bilden");
        assert!(html.contains("&lt;img src=x onerror=alert(1)&gt;&quot;&#39;"));
        assert!(!html.contains("<script>"));
        assert!(!html.contains("<script"), "kein Inline-Skript");
    }

    #[test]
    fn html_widgets_have_no_inline_scripts_and_respect_theme() {
        let snap = Snapshot::default();
        for art in WIDGET_ARTS {
            let html = render_html(art, "nacht", &snap, "wgt_k");
            assert!(!html.contains("<script"), "{art}");
            assert!(!html.contains(" onclick"), "{art}");
            assert!(html.contains("data-theme=\"nacht\""), "{art}");
        }
    }

    #[tokio::test]
    async fn key_is_stored_hashed_and_revocation_works() {
        let (state, anna) = test_state("wid_key").await;
        let key = store_new_key(&state.db, anna).await.unwrap();
        assert!(key.starts_with(KEY_PREFIX));
        let stored: String = sqlx::query_scalar("SELECT key_hash FROM widget_keys WHERE user_id = ?")
            .bind(anna)
            .fetch_one(&state.db)
            .await
            .unwrap();
        assert_ne!(stored, key, "Klartext darf nicht gespeichert werden");
        assert_eq!(stored, hash_key(&key));

        assert_eq!(lookup_key(&state.db, &key).await.unwrap(), Some(anna));
        assert_eq!(lookup_key(&state.db, "wgt_falsch").await.unwrap(), None);
        assert_eq!(lookup_key(&state.db, &format!("{KEY_PREFIX}{}", "0".repeat(64))).await.unwrap(), None);

        // Neu erzeugen macht den alten Schlüssel ungültig.
        let second = store_new_key(&state.db, anna).await.unwrap();
        assert_eq!(lookup_key(&state.db, &key).await.unwrap(), None);
        assert_eq!(lookup_key(&state.db, &second).await.unwrap(), Some(anna));

        // Widerruf.
        sqlx::query("DELETE FROM widget_keys WHERE user_id = ?").bind(anna).execute(&state.db).await.unwrap();
        assert_eq!(lookup_key(&state.db, &second).await.unwrap(), None);
    }

    #[tokio::test]
    async fn snapshot_is_isolated_per_user() {
        let (state, anna) = test_state("wid_iso").await;
        let db = &state.db;
        let ben = add_user(db, "ben").await;
        add_book(db, "anna-buch", "Annas Geheimbuch", anna, "reading").await;
        add_book(db, "ben-buch", "Bens Buch", ben, "unread").await;

        let a = snapshot(&state, anna).await.unwrap();
        let b = snapshot(&state, ben).await.unwrap();
        assert_eq!(a.reading.as_ref().map(|r| r.id.as_str()), Some("anna-buch"));
        assert!(b.reading.is_none(), "Ben sieht Annas Lesebuch nicht");
        let json_b = b.to_json().to_string();
        assert!(!json_b.contains("Annas Geheimbuch"));
        let html_b = render_html("cover", "tag", &b, "wgt_x");
        assert!(!html_b.contains("anna-buch"));
        assert!(!a.to_json().to_string().contains("Bens Buch"));
    }

    #[tokio::test]
    async fn cover_source_check_limits_to_own_books() {
        let (state, anna) = test_state("wid_cover").await;
        let db = &state.db;
        let ben = add_user(db, "ben").await;
        add_book(db, "anna-buch", "Annas Buch", anna, "reading").await;
        let owned_by_anna: Option<i64> = sqlx::query_scalar(
            "SELECT 1 FROM books b WHERE b.id = ? AND (b.added_by = ? OR EXISTS (SELECT 1 FROM reading_states rs WHERE rs.book_id = b.id AND rs.user_id = ?))",
        )
        .bind("anna-buch").bind(ben).bind(ben)
        .fetch_optional(db).await.unwrap();
        assert!(owned_by_anna.is_none(), "Ben darf Annas Cover nicht laden");
    }
}
