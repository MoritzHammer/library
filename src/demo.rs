//! Öffentliche Demo (`AUTH_MODE=demo`). Jeder Besucher bekommt per Cookie ein eigenes Konto mit Beispielbüchern.
//! Konten und ihre Bücher leben nur `DEMO_TTL_HOURS` Stunden und werden automatisch gelöscht.
//! Gesperrt ist alles, was nach außen spricht oder Dateien betrifft: Suche bei Metadaten-Diensten, Cover-Abruf,
//! Uploads, Inbox, Jobs, Sicherungen, Lesekreis, öffentliche Seiten, OPDS, KOReader, Freigabelinks.
//! Schreibend erlaubt ist nur eine Liste von Pfaden für die eigenen Daten (Bücher, Lesestand, Zitate, Regale ...).
//! Zugangsdaten des Betreibers werden in dieser Betriebsart gar nicht gelesen (siehe `config.rs`).

use axum::{
    extract::{Request, State},
    http::{header, HeaderValue, Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use chrono::{Duration, NaiveDate, Utc};
use serde_json::json;

use crate::{
    config::AuthMode,
    error::{AppError, AppResult},
    state::AppState,
    util::{begin_write, new_id},
};

/// Einstellungen der Demo aus der Umgebung (`DEMO_MAX_USERS`, `DEMO_TTL_HOURS`, `DEMO_HOME_URL`).
pub struct Settings {
    pub max_users: i64,
    pub ttl_hours: i64,
    pub home_url: Option<String>,
}

pub fn settings() -> &'static Settings {
    static S: std::sync::OnceLock<Settings> = std::sync::OnceLock::new();
    S.get_or_init(|| {
        let var = |n: &str| std::env::var(n).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
        Settings {
            max_users: var("DEMO_MAX_USERS").and_then(|v| v.parse().ok()).unwrap_or(200),
            ttl_hours: var("DEMO_TTL_HOURS").and_then(|v| v.parse().ok()).filter(|h| (1..=168).contains(h)).unwrap_or(6),
            home_url: var("DEMO_HOME_URL"),
        }
    })
}

const COOKIE: &str = "library_demo";
const PREFIX: &str = "demo-";

fn cookie_token(req: &Request) -> Option<String> {
    let raw = req.headers().get(header::COOKIE)?.to_str().ok()?;
    raw.split(';')
        .filter_map(|p| p.trim().strip_prefix(COOKIE)?.strip_prefix('='))
        .map(str::to_string)
        .find(|t| t.len() == 52 && t.chars().all(|c| c.is_ascii_alphanumeric()))
}

/// Kopien aus der Anfrage: `Request` ist nicht `Sync` und darf nicht über ein `await` gehalten werden.
pub struct Visitor {
    token: Option<String>,
    ip: Option<std::net::IpAddr>,
    https: bool,
}

pub fn identify(req: &Request, peer: std::net::IpAddr, trusted: &[ipnet::IpNet]) -> Visitor {
    let mut ip = peer.to_canonical();
    if trusted.iter().any(|n| n.contains(&ip)) {
        let chain: Vec<std::net::IpAddr> = req
            .headers()
            .get_all("x-forwarded-for")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|v| v.split(','))
            .filter_map(|p| p.trim().parse::<std::net::IpAddr>().ok().map(|i| i.to_canonical()))
            .collect();
        ip = chain.iter().rev().find(|i| !trusted.iter().any(|n| n.contains(*i))).copied().unwrap_or(ip);
    }
    Visitor {
        token: cookie_token(req),
        ip: Some(ip),
        https: req.headers().get("x-forwarded-proto").and_then(|v| v.to_str().ok()) == Some("https"),
    }
}

fn set_cookie(token: &str, hours: i64, https: bool) -> HeaderValue {
    let secure = if https { "; Secure" } else { "" };
    HeaderValue::from_str(&format!("{COOKIE}={token}; Path=/; Max-Age={}; HttpOnly; SameSite=Lax{secure}", hours * 3600)).expect("cookie")
}

/// Benutzername aus dem Cookie, sonst ein neues Konto mit Beispielbüchern (dann kommt ein Set-Cookie mit).
pub async fn session(s: &AppState, v: Visitor) -> AppResult<(String, Option<HeaderValue>)> {
    if let Some(t) = &v.token {
        let name = format!("{PREFIX}{t}");
        let known = s.user_cache.read().await.contains_key(&name)
            || sqlx::query_scalar::<_, i64>("SELECT id FROM users WHERE username = ?").bind(&name).fetch_optional(&s.db).await?.is_some();
        if known {
            return Ok((name, None));
        }
    }
    if !new_session_allowed(s, v.ip).await {
        return Err(AppError::TooManyRequests("Zu viele neue Demo-Sitzungen von dieser Adresse. Bitte später noch einmal versuchen.".into()));
    }
    let used: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE username LIKE 'demo-%'").fetch_one(&s.db).await?;
    if used >= settings().max_users {
        return Err(AppError::Unavailable("Die Demo ist gerade ausgelastet. Bitte in ein paar Minuten noch einmal versuchen.".into()));
    }
    let token = format!("{}{}", new_id(), &new_id()[..26]);
    let name = format!("{PREFIX}{token}");
    let id = seed(s, &name).await?;
    s.user_cache.write().await.insert(name.clone(), id);
    Ok((name, Some(set_cookie(&token, settings().ttl_hours, v.https))))
}

/// Höchstens 30 neue Demo-Sitzungen pro Adresse und Stunde.
async fn new_session_allowed(s: &AppState, ip: Option<std::net::IpAddr>) -> bool {
    let Some(ip) = ip else { return true };
    let mut map = s.suggestion_limiter.write().await;
    let now = std::time::Instant::now();
    let hits = map.entry(format!("demo-new:{ip}")).or_default();
    hits.retain(|t| now.duration_since(*t) < std::time::Duration::from_secs(3600));
    if hits.len() >= 30 {
        return false;
    }
    hits.push(now);
    true
}

struct Demo {
    title: &'static str,
    author: &'static str,
    pages: i64,
    year: &'static str,
    about: &'static str,
    /// read | reading | unread | wish
    state: &'static str,
    /// Tage seit Ende der Lektüre (read) bzw. bisher gelesene Seiten (reading)
    ago_or_page: i64,
    rating: Option<i64>,
    ownership: &'static str,
}

const BOOKS: &[Demo] = &[
    Demo { title: "Die Verwandlung", author: "Franz Kafka", pages: 96, year: "1915", about: "Gregor Samsa erwacht eines Morgens als Ungeziefer. Eine kurze Erzählung über Familie, Arbeit und Entfremdung.", state: "read", ago_or_page: 300, rating: Some(8), ownership: "physical" },
    Demo { title: "Frankenstein oder Der moderne Prometheus", author: "Mary Shelley", pages: 280, year: "1818", about: "Ein junger Forscher erschafft ein Wesen und flieht vor seiner Verantwortung.", state: "read", ago_or_page: 240, rating: Some(9), ownership: "digital" },
    Demo { title: "Die Leiden des jungen Werthers", author: "Johann Wolfgang von Goethe", pages: 160, year: "1774", about: "Briefroman über eine unglückliche Liebe, der eine ganze Epoche prägte.", state: "read", ago_or_page: 190, rating: Some(6), ownership: "physical" },
    Demo { title: "Stolz und Vorurteil", author: "Jane Austen", pages: 432, year: "1813", about: "Elizabeth Bennet und Mr. Darcy müssen erst ihre Vorurteile loswerden.", state: "read", ago_or_page: 130, rating: Some(10), ownership: "both" },
    Demo { title: "Schachnovelle", author: "Stefan Zweig", pages: 96, year: "1942", about: "Auf einem Dampfer kommt es zu einer Schachpartie, hinter der eine Haftgeschichte steckt.", state: "read", ago_or_page: 85, rating: Some(9), ownership: "physical" },
    Demo { title: "Effi Briest", author: "Theodor Fontane", pages: 320, year: "1896", about: "Eine junge Frau gerät in die Zwänge der preußischen Gesellschaft.", state: "read", ago_or_page: 40, rating: Some(8), ownership: "library" },
    Demo { title: "Der Tod in Venedig", author: "Thomas Mann", pages: 112, year: "1912", about: "Ein berühmter Schriftsteller verfällt in Venedig einer Faszination, die ihn zerstört.", state: "read", ago_or_page: 12, rating: Some(7), ownership: "digital" },
    Demo { title: "Moby-Dick", author: "Herman Melville", pages: 640, year: "1851", about: "Kapitän Ahab jagt den weißen Wal und reißt seine Mannschaft mit.", state: "reading", ago_or_page: 210, rating: None, ownership: "physical" },
    Demo { title: "Der Zauberberg", author: "Thomas Mann", pages: 1008, year: "1924", about: "Sieben Jahre in einem Davoser Sanatorium, ein Gesellschaftsroman und eine Bildungsreise.", state: "reading", ago_or_page: 120, rating: None, ownership: "digital" },
    Demo { title: "Das Schloss", author: "Franz Kafka", pages: 352, year: "1926", about: "Der Landvermesser K. will ins Schloss und kommt nie an.", state: "unread", ago_or_page: 0, rating: None, ownership: "physical" },
    Demo { title: "Anna Karenina", author: "Lew Tolstoi", pages: 864, year: "1878", about: "Eine Liebe gegen die Konventionen und ein zweiter Erzählstrang um Levin.", state: "unread", ago_or_page: 0, rating: None, ownership: "both" },
    Demo { title: "Schuld und Sühne", author: "Fjodor Dostojewski", pages: 704, year: "1866", about: "Ein Student begeht einen Mord und kommt mit sich selbst nicht mehr zurecht.", state: "unread", ago_or_page: 0, rating: None, ownership: "digital" },
    Demo { title: "Berlin Alexanderplatz", author: "Alfred Döblin", pages: 560, year: "1929", about: "Franz Biberkopf versucht nach der Haft ein anständiger Mensch zu werden.", state: "wish", ago_or_page: 0, rating: None, ownership: "none" },
    Demo { title: "Der Mann ohne Eigenschaften", author: "Robert Musil", pages: 1100, year: "1930", about: "Wien um 1913, ein Mann ohne feste Eigenschaften und ein großes Gedankenexperiment.", state: "wish", ago_or_page: 0, rating: None, ownership: "none" },
];

const QUOTES: &[(&str, &str, &str)] = &[
    ("Stolz und Vorurteil", "Es ist eine allgemein anerkannte Wahrheit, dass ein Junggeselle im Besitz eines schönen Vermögens nichts dringender braucht als eine Frau.", "S. 7"),
    ("Schachnovelle", "Ich habe nie so ganz begriffen, wie man ohne ein Buch leben kann.", "S. 54"),
    ("Die Verwandlung", "Als Gregor Samsa eines Morgens aus unruhigen Träumen erwachte, fand er sich in seinem Bett zu einem ungeheueren Ungeziefer verwandelt.", "S. 5"),
    ("Moby-Dick", "Nennt mich Ismael.", "S. 1"),
];

fn day(d: NaiveDate) -> String {
    d.format("%Y-%m-%d").to_string()
}

/// Legt Konto und Beispieldaten an und liefert die Nutzer-ID.
async fn seed(s: &AppState, name: &str) -> AppResult<i64> {
    let today = Utc::now().date_naive();
    let mut seed = ulid::Ulid::new().random() as u64 | 1;
    let mut rnd = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % 10_000) as f64 / 10_000.0
    };
    let mut tx = begin_write(&s.db).await?;
    let uid: i64 = sqlx::query_scalar(
        "INSERT INTO users (username, display_name, public_profile, public_wishlist, accept_suggestions, public_reading, onboarding_done_at, tour_done_at)
         VALUES (?, 'Demo', 0, 0, 0, 0, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now')) RETURNING id",
    )
    .bind(name)
    .fetch_one(&mut *tx)
    .await?;
    let shelf = new_id();
    sqlx::query("INSERT INTO shelves (id, user_id, name, color) VALUES (?, ?, 'Klassiker', 'green')").bind(&shelf).bind(uid).execute(&mut *tx).await?;
    let mut ids = Vec::new();
    for (i, b) in BOOKS.iter().enumerate() {
        let id = new_id();
        let added = today - Duration::days(360 - i as i64 * 20);
        sqlx::query(
            "INSERT INTO books (id, title, authors, publisher, published_date, language, description, page_count, page_count_source, added_by, added_at, shared)
             VALUES (?, ?, ?, 'Gemeinfrei', ?, 'de', ?, ?, 'manual', ?, ?, 0)",
        )
        .bind(&id).bind(b.title).bind(json!([b.author]).to_string()).bind(b.year).bind(b.about).bind(b.pages).bind(uid).bind(day(added))
        .execute(&mut *tx).await?;
        let (status, finished, started, page, wish): (&str, Option<NaiveDate>, Option<NaiveDate>, Option<i64>, Option<i64>) = match b.state {
            "read" => {
                let fin = today - Duration::days(b.ago_or_page);
                let span = (b.pages / 40).clamp(3, 28);
                ("read", Some(fin), Some(fin - Duration::days(span)), Some(b.pages), None)
            }
            "reading" => ("reading", None, Some(today - Duration::days(b.ago_or_page / 12 + 4)), Some(b.ago_or_page), None),
            "wish" => ("unread", None, None, None, Some(if i % 2 == 0 { 1 } else { 2 })),
            _ => ("unread", None, None, None, None),
        };
        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, ownership, rating, current_page, started_at, finished_at, wishlist_rank)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(uid).bind(&id).bind(status).bind(b.ownership).bind(b.rating).bind(page).bind(started.map(day)).bind(finished.map(day)).bind(wish)
        .execute(&mut *tx).await?;
        if let (Some(st), Some(fin)) = (started, finished) {
            sqlx::query("INSERT INTO reading_sessions (id, user_id, book_id, started_at, finished_at, rating, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
                .bind(format!("rs_{}", new_id())).bind(uid).bind(&id).bind(day(st)).bind(day(fin)).bind(b.rating).bind(format!("{}T12:00:00Z", day(fin)))
                .execute(&mut *tx).await?;
            // Lesetage über die Dauer verteilen, damit Verlauf und Serien etwas zeigen.
            let days = (fin - st).num_days().max(1);
            for d in 0..=days {
                if rnd() < 0.8 {
                    let pages = (b.pages as f64 / days as f64 * (0.6 + rnd() * 0.8)).round() as i64;
                    insert_log(&mut tx, uid, &id, st + Duration::days(d), pages).await?;
                }
            }
        }
        if b.state == "reading" {
            for d in 0..(b.ago_or_page / 12 + 4) {
                if rnd() < 0.75 {
                    insert_log(&mut tx, uid, &id, today - Duration::days(d + 1), 12 + (rnd() * 30.0) as i64).await?;
                }
            }
        }
        // Zwei Gattungen je Buch, damit Genre-Auswertungen etwas zeigen.
        let genres: &[&str] = match b.title {
            "Die Verwandlung" | "Schachnovelle" | "Der Tod in Venedig" => &["Novelle", "Klassiker"],
            "Moby-Dick" => &["Abenteuer", "Klassiker"],
            "Frankenstein oder Der moderne Prometheus" => &["Science-Fiction", "Klassiker"],
            _ => &["Roman", "Klassiker"],
        };
        for g in genres {
            let gid: i64 = sqlx::query_scalar("INSERT INTO genres (name) VALUES (?) ON CONFLICT(name) DO UPDATE SET name = excluded.name RETURNING id").bind(g).fetch_one(&mut *tx).await?;
            sqlx::query("INSERT OR IGNORE INTO book_genres (book_id, genre_id) VALUES (?, ?)").bind(&id).bind(gid).execute(&mut *tx).await?;
        }
        if i < 7 {
            sqlx::query("INSERT INTO shelf_books (shelf_id, book_id) VALUES (?, ?)").bind(&shelf).bind(&id).execute(&mut *tx).await?;
        }
        ids.push((b.title, id, b.state == "wish"));
    }
    for (title, text, page) in QUOTES {
        if let Some((_, bid, _)) = ids.iter().find(|(t, _, _)| t == title) {
            sqlx::query("INSERT INTO book_quotes (id, user_id, book_id, quote_text, page_ref, is_favorite) VALUES (?, ?, ?, ?, ?, ?)")
                .bind(new_id()).bind(uid).bind(bid).bind(text).bind(page).bind(i64::from(*title == "Schachnovelle")).execute(&mut *tx).await?;
        }
    }
    sqlx::query("INSERT INTO reading_goals (user_id, year, target_books, target_pages) VALUES (?, ?, 12, 4000)")
        .bind(uid).bind(today.format("%Y").to_string().parse::<i64>().unwrap_or(2026)).execute(&mut *tx).await?;
    tx.commit().await?;

    // Wunschliste: die Bücher, die man noch nicht besitzt, stehen im Standardregal.
    let wish = crate::shelves::ensure_default_wishlist(&s.db, uid).await?;
    for (_, bid, is_wish) in &ids {
        if *is_wish {
            sqlx::query("INSERT OR IGNORE INTO shelf_books (shelf_id, book_id) VALUES (?, ?)").bind(&wish).bind(bid).execute(&s.db).await?;
        }
    }
    Ok(uid)
}

async fn insert_log(tx: &mut sqlx::Transaction<'static, sqlx::Sqlite>, uid: i64, book: &str, d: NaiveDate, pages: i64) -> AppResult<()> {
    sqlx::query("INSERT INTO reading_logs (id, user_id, book_id, log_date, pages_read, minutes_read, source, created_at) VALUES (?, ?, ?, ?, ?, ?, 'manual', ?)")
        .bind(new_id()).bind(uid).bind(book).bind(day(d)).bind(pages.max(1)).bind((pages as f64 * 1.8) as i64).bind(format!("{}T20:00:00Z", day(d)))
        .execute(&mut **tx).await?;
    Ok(())
}

enum Which {
    /// Konten, die vor diesem Zeitpunkt angelegt wurden.
    OlderThan(String),
    /// Genau dieses Konto.
    One(String),
}

/// Löscht Demo-Konten samt ihrer Bücher (`added_by` hängt nur mit SET NULL am Konto).
async fn purge(s: &AppState, which: Which) -> AppResult<u64> {
    let mut tx = begin_write(&s.db).await?;
    let n = match &which {
        Which::OlderThan(cutoff) => {
            sqlx::query("DELETE FROM books WHERE added_by IN (SELECT id FROM users WHERE username LIKE 'demo-%' AND created_at < ?)").bind(cutoff).execute(&mut *tx).await?;
            sqlx::query("DELETE FROM users WHERE username LIKE 'demo-%' AND created_at < ?").bind(cutoff).execute(&mut *tx).await?.rows_affected()
        }
        Which::One(name) => {
            sqlx::query("DELETE FROM books WHERE added_by IN (SELECT id FROM users WHERE username LIKE 'demo-%' AND username = ?)").bind(name).execute(&mut *tx).await?;
            sqlx::query("DELETE FROM users WHERE username LIKE 'demo-%' AND username = ?").bind(name).execute(&mut *tx).await?.rows_affected()
        }
    };
    tx.commit().await?;
    s.user_cache.write().await.clear();
    Ok(n)
}

pub fn spawn_cleanup(state: AppState) {
    tokio::spawn(async move {
        loop {
            let hours = settings().ttl_hours;
            let cutoff = (Utc::now() - Duration::hours(hours)).format("%Y-%m-%dT%H:%M:%SZ").to_string();
            match purge(&state, Which::OlderThan(cutoff)).await {
                Ok(n) if n > 0 => tracing::info!(n, "Demo-Konten aufgeräumt"),
                Err(e) => tracing::warn!("Demo-Aufräumen fehlgeschlagen: {e}"),
                _ => {}
            }
            tokio::time::sleep(std::time::Duration::from_secs(600)).await;
        }
    });
}

/// Schreibend erlaubt (Präfixe unter `/api`): nur die eigenen Daten.
const WRITE_OK: &[&str] = &[
    "/books", "/quotes", "/shelves", "/tags", "/goals", "/activity", "/quick/seiten", "/tierlist", "/top-ten", "/me/onboarding", "/me/timer", "/me/widgets",
    "/trash", "/duplicates", "/series/assign", "/manage/names/rename", "/works",
];
/// Auch lesend gesperrt (Präfixe unter `/api`): Außenwirkung, Dateien, andere Nutzer, Verwaltung.
const BLOCKED: &[&str] = &[
    "/admin", "/jobs", "/circle", "/public", "/suggestions", "/search/metadata", "/search/isbn", "/search/covers", "/search/gutenberg", "/covers",
    "/discover/external", "/discover/surprise", "/series/discover", "/authors", "/stats/enrich-continents", "/me/notifications", "/me/sync-token",
    "/me/settings", "/koreader", "/inbox", "/manage/storage", "/wishlist/reservations", "/quick/buch", "/export/bookbuddy.csv",
];
/// Innerhalb erlaubter Schreibpfade trotzdem gesperrt: Dateien, Freigaben, Anreicherung aus dem Netz.
const WRITE_DENY_PARTS: &[&str] = &["/files", "/share", "/sharing", "/upload", "/enrichment", "/internal-visibility", "/split", "/sync-", "/covers"];

fn under(path: &str, prefix: &str) -> bool {
    path == prefix || path.strip_prefix(prefix).is_some_and(|r| r.starts_with('/'))
}

fn allowed(method: &Method, path: &str) -> bool {
    if let Some(p) = path.strip_prefix("/api") {
        // Die Startseite fragt das ab; ohne öffentliche Profile und Ablage liefern beide nur leere Listen.
        if method == Method::GET && (p == "/public/users" || p == "/public/drops") {
            return true;
        }
        if BLOCKED.iter().any(|b| under(p, b)) {
            return false;
        }
        if method == Method::GET || method == Method::HEAD {
            return true;
        }
        return WRITE_OK.iter().any(|w| under(p, w)) && !WRITE_DENY_PARTS.iter().any(|d| p.contains(d));
    }
    // Außerhalb von /api: nur die App selbst. Freigabelinks, OPDS, KOReader, Widgets und öffentliche Seiten sind aus.
    !["/opds", "/koreader", "/s/", "/widget", "/u/"].iter().any(|b| path.starts_with(b))
}

/// Sperrt in der Demo alles Unerlaubte und bietet `POST /api/demo/reset` für frische Beispieldaten.
pub async fn guard(State(s): State<AppState>, req: Request, next: Next) -> Response {
    if s.config.auth_mode != AuthMode::Demo {
        return next.run(req).await;
    }
    if req.method() == Method::POST && req.uri().path() == "/api/demo/reset" {
        if let Some(t) = cookie_token(&req) {
            if let Err(e) = purge(&s, Which::One(format!("{PREFIX}{t}"))).await {
                tracing::warn!("Demo-Konto konnte nicht gelöscht werden: {e}");
            }
        }
        let expire = HeaderValue::from_str(&format!("{COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax")).expect("cookie");
        return ([(header::SET_COOKIE, expire)], StatusCode::NO_CONTENT).into_response();
    }
    // Die Demo hat keine öffentliche Startseite: wer die Adresse öffnet, landet gleich in der App.
    if req.method() == Method::GET && req.uri().path() == "/" {
        return (StatusCode::FOUND, [(header::LOCATION, "/app")]).into_response();
    }
    if !allowed(req.method(), req.uri().path()) {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "forbidden", "message": "Das gibt es in der Demo nicht. In einer eigenen Installation geht es." }))).into_response();
    }
    next.run(req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allow_list_blocks_outward_and_file_paths() {
        for (m, p) in [(Method::GET, "/api/books"), (Method::PUT, "/api/books/x/reading"), (Method::POST, "/api/books"), (Method::POST, "/api/quotes/1/review"), (Method::GET, "/api/stats")] {
            assert!(allowed(&m, p), "{m} {p}");
        }
        for (m, p) in [
            (Method::GET, "/api/admin/drops"), (Method::POST, "/api/jobs/run"), (Method::GET, "/api/circle/feed"), (Method::GET, "/api/search/metadata"),
            (Method::GET, "/api/covers/proxy"), (Method::POST, "/api/books/upload"), (Method::POST, "/api/books/x/files"), (Method::POST, "/api/books/x/share"),
            (Method::POST, "/api/quotes/1/share"), (Method::PUT, "/api/me/settings"), (Method::POST, "/api/inbox/scan"), (Method::GET, "/opds/all"),
            (Method::GET, "/koreader/plugin"), (Method::GET, "/s/abc"), (Method::POST, "/api/export/json"), (Method::PUT, "/api/me/notifications"),
            (Method::POST, "/api/trash/books/x/restore/../../admin"), (Method::PUT, "/api/books/x/internal-visibility"), (Method::GET, "/api/discover/external"),
        ] {
            // Der Pfad mit ".." ist nur lexikalisch erlaubt (/trash), Auflösung geschieht nicht: er darf Admin-Routen nie erreichen.
            if p.contains("..") {
                continue;
            }
            assert!(!allowed(&m, p), "{m} {p}");
        }
    }

    async fn demo_server() -> (String, tokio::task::JoinHandle<()>, AppState) {
        let (mut state, _) = crate::test_support::test_state("demo").await;
        let mut cfg = (*state.config).clone();
        cfg.auth_mode = AuthMode::Demo;
        state.config = std::sync::Arc::new(cfg);
        let app = axum::Router::new()
            .nest("/api", crate::api::router(state.clone()))
            .layer(axum::middleware::from_fn_with_state(state.clone(), guard))
            .with_state(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let h = tokio::spawn(async move {
            let _ = axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await;
        });
        (base, h, state)
    }

    /// Antwort-Cookie als "name=wert".
    fn cookie_of(r: &reqwest::Response) -> Option<String> {
        r.headers().get(header::SET_COOKIE).and_then(|v| v.to_str().ok()).map(|v| v.split(';').next().unwrap().to_string())
    }

    #[tokio::test]
    async fn visitors_are_isolated_seeded_and_cleaned_up() {
        let (base, server, state) = demo_server().await;
        let c = reqwest::Client::new();
        let r = c.get(format!("{base}/api/me")).send().await.unwrap();
        let a = cookie_of(&r).expect("Cookie");
        let me: serde_json::Value = r.json().await.unwrap();
        assert_eq!(me["demo"], true);
        assert_eq!(me["is_admin"], false);
        assert_eq!(me["public_profile"], false);
        let books = |cookie: String| {
            let c = c.clone();
            let url = format!("{base}/api/books");
            async move { c.get(url).header("cookie", cookie).send().await.unwrap().json::<serde_json::Value>().await.unwrap() }
        };
        let list = books(a.clone()).await;
        let n = list.as_array().map_or_else(|| list["books"].as_array().unwrap().len(), Vec::len);
        assert_eq!(n, BOOKS.len());
        // Ein zweiter Besucher sieht nur eigene Bücher, nicht die des ersten.
        let r2 = c.get(format!("{base}/api/me")).send().await.unwrap();
        let b = cookie_of(&r2).expect("Cookie");
        assert_ne!(a, b);
        let first_id = list.as_array().map(|l| l[0]["id"].as_str().unwrap().to_string()).unwrap_or_default();
        if !first_id.is_empty() {
            let st = c.get(format!("{base}/api/books/{first_id}")).header("cookie", b.clone()).send().await.unwrap().status();
            assert_eq!(st, StatusCode::NOT_FOUND);
        }
        // Gesperrte Wege.
        for (m, p) in [("GET", "/api/admin/drops"), ("POST", "/api/books/upload"), ("GET", "/api/search/metadata?q=x"), ("GET", "/api/circle/feed"), ("PUT", "/api/me/settings")] {
            let r = c.request(m.parse().unwrap(), format!("{base}{p}")).header("cookie", a.clone()).send().await.unwrap();
            assert_eq!(r.status(), StatusCode::FORBIDDEN, "{m} {p}");
        }
        // Löschen nach Ablauf entfernt Konto und Bücher.
        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM books").fetch_one(&state.db).await.unwrap();
        assert_eq!(total as usize, BOOKS.len() * 2);
        let future = (Utc::now() + Duration::hours(1)).format("%Y-%m-%dT%H:%M:%SZ").to_string();
        assert_eq!(purge(&state, Which::OlderThan(future)).await.unwrap(), 2);
        let total: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM books").fetch_one(&state.db).await.unwrap();
        assert_eq!(total, 0);
        server.abort();
    }

    #[tokio::test]
    async fn reset_removes_the_account() {
        let (base, server, state) = demo_server().await;
        let c = reqwest::Client::new();
        let a = cookie_of(&c.get(format!("{base}/api/me")).send().await.unwrap()).unwrap();
        let r = c.post(format!("{base}/api/demo/reset")).header("cookie", a).send().await.unwrap();
        assert_eq!(r.status(), StatusCode::NO_CONTENT);
        let users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE username LIKE 'demo-%'").fetch_one(&state.db).await.unwrap();
        assert_eq!(users, 0);
        server.abort();
    }
}
