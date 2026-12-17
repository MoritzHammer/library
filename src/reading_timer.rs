//! Lese-Timer: genau ein laufender Timer je Nutzer, auf dem Server gespeichert (Neuladen, zweites Gerät).
//! Stoppen schreibt genau einen Leselog (source `timer`) über `activity::log_reading`; das Tempo
//! für die Lesezeit-Schätzung kommt unverändert aus `stats::reading_pace`.

use axum::{extract::State, http::StatusCode, Extension, Json};
use chrono::{DateTime, NaiveDateTime, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    activity::{self, ReadingLogInput},
    auth::CurrentUser,
    error::{AppError, AppResult},
    state::AppState,
    util::{now_iso, today},
    visibility,
};

/// Ab dieser aktiven Dauer verlangt das Stoppen die tatsächlichen Minuten (vergessener Timer).
pub const LONG_RUNNING_SECS: i64 = 4 * 3600;
const MAX_MINUTES: i64 = 1440;
const TS_FORMAT: &str = "%Y-%m-%dT%H:%M:%SZ";

#[derive(Debug, Clone, FromRow)]
struct TimerRow {
    book_id: String,
    started_at: String,
    paused_secs: i64,
    paused_at: Option<String>,
    start_page: Option<i64>,
    log_date: String,
}

#[derive(Debug, FromRow)]
struct BookInfo {
    title: String,
    page_count: Option<i64>,
    current_page: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct TimerView {
    pub book_id: String,
    pub book_title: String,
    pub started_at: String,
    pub paused: bool,
    pub paused_at: Option<String>,
    pub paused_secs: i64,
    /// Aktive Sekunden ohne Pausen, gezählt bis `server_now`.
    pub elapsed_secs: i64,
    pub long_running: bool,
    pub start_page: Option<i64>,
    pub current_page: Option<i64>,
    pub page_count: Option<i64>,
    pub log_date: String,
    pub server_now: String,
}

#[derive(Debug, Serialize)]
pub struct TimerResponse {
    pub timer: Option<TimerView>,
}

#[derive(Debug, Deserialize)]
pub struct StartInput {
    pub book_id: String,
}

#[derive(Debug, Default, Deserialize)]
pub struct StopInput {
    /// Vom Nutzer bestätigte Minuten; ersetzen die gemessenen aktiven Minuten.
    #[serde(default)]
    pub minutes: Option<i64>,
    /// „Gelesen bis Seite“: die Differenz zur aktuellen Seite wird als gelesene Seiten gebucht.
    #[serde(default)]
    pub until_page: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct StopResult {
    pub book_id: String,
    pub book_title: String,
    pub minutes_read: i64,
    pub pages_read: i64,
    pub message: String,
}

fn parse_ts(raw: &str) -> AppResult<DateTime<Utc>> {
    let naive = NaiveDateTime::parse_from_str(raw, TS_FORMAT)
        .map_err(|err| AppError::Internal(anyhow::anyhow!("Zeitstempel des Timers ist ungültig: {err}")))?;
    Ok(Utc.from_utc_datetime(&naive))
}

/// Aktive Sekunden seit dem Start ohne Pausen. Eine laufende Pause zählt ab ihrem Beginn nicht mit.
pub fn active_secs(started: DateTime<Utc>, paused_secs: i64, paused_at: Option<DateTime<Utc>>, now: DateTime<Utc>) -> i64 {
    let end = paused_at.unwrap_or(now);
    ((end - started).num_seconds() - paused_secs).max(0)
}

async fn load_row(db: &SqlitePool, uid: i64) -> AppResult<Option<TimerRow>> {
    Ok(sqlx::query_as::<_, TimerRow>(
        "SELECT book_id, started_at, paused_secs, paused_at, start_page, log_date
         FROM reading_timers WHERE user_id = ?",
    )
    .bind(uid)
    .fetch_optional(db)
    .await?)
}

async fn require_row(db: &SqlitePool, uid: i64) -> AppResult<TimerRow> {
    load_row(db, uid)
        .await?
        .ok_or_else(|| AppError::bad("Es läuft gerade kein Lese-Timer."))
}

/// Buchdaten nur für Bücher, die der Nutzer öffnen darf (eigene oder freigegebene).
async fn book_info(db: &SqlitePool, uid: i64, book_id: &str) -> AppResult<Option<BookInfo>> {
    let sql = format!(
        "SELECT b.title, b.page_count, rs.current_page
         FROM books b
         LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
         WHERE b.id = ? AND {}",
        visibility::accessible("b", uid)
    );
    Ok(sqlx::query_as::<_, BookInfo>(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(uid)
        .bind(book_id)
        .fetch_optional(db)
        .await?)
}

fn build_view(row: &TimerRow, info: Option<&BookInfo>, now: DateTime<Utc>) -> AppResult<TimerView> {
    let started = parse_ts(&row.started_at)?;
    let paused_at = row.paused_at.as_deref().map(parse_ts).transpose()?;
    let elapsed = active_secs(started, row.paused_secs, paused_at, now);
    Ok(TimerView {
        book_id: row.book_id.clone(),
        book_title: info
            .map(|i| i.title.clone())
            .unwrap_or_else(|| "Buch nicht mehr verfügbar".into()),
        started_at: row.started_at.clone(),
        paused: paused_at.is_some(),
        paused_at: row.paused_at.clone(),
        paused_secs: row.paused_secs,
        elapsed_secs: elapsed,
        long_running: elapsed >= LONG_RUNNING_SECS,
        start_page: row.start_page,
        current_page: info.and_then(|i| i.current_page),
        page_count: info.and_then(|i| i.page_count),
        log_date: row.log_date.clone(),
        server_now: now.format(TS_FORMAT).to_string(),
    })
}

async fn current_response(db: &SqlitePool, uid: i64) -> AppResult<TimerResponse> {
    let timer = match load_row(db, uid).await? {
        Some(row) => {
            let info = book_info(db, uid, &row.book_id).await?;
            Some(build_view(&row, info.as_ref(), Utc::now())?)
        }
        None => None,
    };
    Ok(TimerResponse { timer })
}

/// Startet den Timer. Läuft schon ein Timer für dasselbe Buch, kommt er unverändert zurück.
pub async fn start(db: &SqlitePool, uid: i64, book_id: &str) -> AppResult<TimerResponse> {
    let book_id = book_id.trim();
    if book_id.is_empty() {
        return Err(AppError::bad("Bitte ein Buch angeben."));
    }
    visibility::ensure_accessible(db, uid, book_id).await?;
    if let Some(row) = load_row(db, uid).await? {
        return same_or_conflict(db, uid, row, book_id).await;
    }
    let start_page: Option<i64> = sqlx::query_scalar(
        "SELECT current_page FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(uid)
    .bind(book_id)
    .fetch_optional(db)
    .await?
    .flatten();
    let inserted = sqlx::query(
        "INSERT OR IGNORE INTO reading_timers (user_id, book_id, started_at, paused_secs, paused_at, start_page, log_date)
         VALUES (?, ?, ?, 0, NULL, ?, ?)",
    )
    .bind(uid)
    .bind(book_id)
    .bind(now_iso())
    .bind(start_page)
    .bind(today())
    .execute(db)
    .await?;
    if inserted.rows_affected() == 0 {
        // Ein zweiter Start (anderer Tab) war schneller: der bestehende Timer gilt.
        let row = require_row(db, uid).await?;
        return same_or_conflict(db, uid, row, book_id).await;
    }
    tracing::info!(user_id = uid, book_id, "reading timer started");
    current_response(db, uid).await
}

async fn same_or_conflict(db: &SqlitePool, uid: i64, row: TimerRow, book_id: &str) -> AppResult<TimerResponse> {
    if row.book_id == book_id {
        return current_response(db, uid).await;
    }
    let title = book_info(db, uid, &row.book_id).await?.map(|i| i.title);
    let message = match title {
        Some(t) => format!("Für „{t}“ läuft schon ein Lese-Timer. Stoppe oder verwirf ihn zuerst."),
        None => "Für ein anderes Buch läuft schon ein Lese-Timer. Stoppe oder verwirf ihn zuerst.".into(),
    };
    Err(AppError::Conflict {
        message,
        existing_id: Some(row.book_id),
    })
}

pub async fn pause(db: &SqlitePool, uid: i64) -> AppResult<TimerResponse> {
    let row = require_row(db, uid).await?;
    if row.paused_at.is_none() {
        sqlx::query(
            "UPDATE reading_timers SET paused_at = ?
             WHERE user_id = ? AND started_at = ? AND paused_at IS NULL",
        )
        .bind(now_iso())
        .bind(uid)
        .bind(&row.started_at)
        .execute(db)
        .await?;
    }
    current_response(db, uid).await
}

pub async fn resume(db: &SqlitePool, uid: i64) -> AppResult<TimerResponse> {
    let row = require_row(db, uid).await?;
    if let Some(paused_at) = row.paused_at.as_deref() {
        let since = parse_ts(paused_at)?;
        let add = (Utc::now() - since).num_seconds().max(0);
        sqlx::query(
            "UPDATE reading_timers SET paused_secs = paused_secs + ?, paused_at = NULL
             WHERE user_id = ? AND started_at = ? AND paused_at = ?",
        )
        .bind(add)
        .bind(uid)
        .bind(&row.started_at)
        .bind(paused_at)
        .execute(db)
        .await?;
    }
    current_response(db, uid).await
}

/// Stoppt den Timer und schreibt genau einen Leselog. Der Timer wird vor dem Schreiben atomar
/// gelöscht (DELETE ... mit Startzeit); ein zweites Stoppen findet keine Zeile mehr und schreibt nichts.
pub async fn stop(db: &SqlitePool, uid: i64, input: StopInput) -> AppResult<StopResult> {
    let row = require_row(db, uid).await?;
    let started = parse_ts(&row.started_at)?;
    let paused_at = row.paused_at.as_deref().map(parse_ts).transpose()?;
    let active = active_secs(started, row.paused_secs, paused_at, Utc::now());

    let minutes = match input.minutes {
        Some(m) => {
            if m < 1 {
                return Err(AppError::bad("Bitte mindestens 1 Minute angeben."));
            }
            m.min(MAX_MINUTES)
        }
        None => {
            if active >= LONG_RUNNING_SECS {
                return Err(AppError::bad(
                    "Der Timer lief über 4 Stunden. Bitte die tatsächlichen Minuten angeben.",
                ));
            }
            (active / 60).min(MAX_MINUTES)
        }
    };
    if minutes < 1 {
        return Err(AppError::bad(
            "Weniger als eine Minute gelesen. Es wurde nichts gespeichert.",
        ));
    }
    if matches!(input.until_page, Some(p) if p < 0) {
        return Err(AppError::bad("Die Seitenzahl darf nicht negativ sein."));
    }

    let info = book_info(db, uid, &row.book_id)
        .await?
        .ok_or_else(|| AppError::bad("Dieses Buch ist nicht mehr verfügbar. Bitte den Timer verwerfen."))?;
    let current = info.current_page.unwrap_or(0);
    let until = input
        .until_page
        .map(|p| match info.page_count.filter(|c| *c > 0) {
            Some(count) => p.min(count),
            None => p,
        });
    let pages = until.map(|p| (p - current).max(0)).unwrap_or(0);

    let claimed = sqlx::query("DELETE FROM reading_timers WHERE user_id = ? AND book_id = ? AND started_at = ?")
        .bind(uid)
        .bind(&row.book_id)
        .bind(&row.started_at)
        .execute(db)
        .await?;
    if claimed.rows_affected() == 0 {
        return Err(AppError::bad("Der Timer wurde schon gestoppt. Es wurde kein zweiter Eintrag gespeichert."));
    }

    let log = ReadingLogInput {
        book_id: Some(row.book_id.clone()),
        log_date: Some(row.log_date.clone()),
        pages_read: pages,
        minutes_read: minutes,
        note: None,
        update_book_progress: true,
    };
    if let Err(err) = activity::log_reading(db, uid, log, "timer").await {
        // Schreiben fehlgeschlagen: den Timer wiederherstellen, damit keine Lesezeit verloren geht.
        let _ = sqlx::query(
            "INSERT OR IGNORE INTO reading_timers (user_id, book_id, started_at, paused_secs, paused_at, start_page, log_date)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(uid)
        .bind(&row.book_id)
        .bind(&row.started_at)
        .bind(row.paused_secs)
        .bind(&row.paused_at)
        .bind(row.start_page)
        .bind(&row.log_date)
        .execute(db)
        .await;
        return Err(err);
    }
    tracing::info!(user_id = uid, book_id = %row.book_id, minutes, pages, "reading timer stopped");

    let message = if pages > 0 {
        format!("Gespeichert: {minutes} Min., {pages} Seiten.")
    } else {
        format!("Gespeichert: {minutes} Min.")
    };
    Ok(StopResult {
        book_id: row.book_id,
        book_title: info.title,
        minutes_read: minutes,
        pages_read: pages,
        message,
    })
}

/// Verwirft den laufenden Timer ohne Eintrag.
pub async fn discard(db: &SqlitePool, uid: i64) -> AppResult<()> {
    sqlx::query("DELETE FROM reading_timers WHERE user_id = ?")
        .bind(uid)
        .execute(db)
        .await?;
    Ok(())
}

// ─── HTTP ───

/// `GET /api/me/timer`
pub async fn get_timer(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<TimerResponse>> {
    Ok(Json(current_response(&state.db, user.id).await?))
}

/// `POST /api/me/timer` mit `{ "book_id": "…" }`
pub async fn start_timer(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<StartInput>,
) -> AppResult<Json<TimerResponse>> {
    Ok(Json(start(&state.db, user.id, &input.book_id).await?))
}

/// `POST /api/me/timer/pause`
pub async fn pause_timer(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<TimerResponse>> {
    Ok(Json(pause(&state.db, user.id).await?))
}

/// `POST /api/me/timer/resume`
pub async fn resume_timer(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<TimerResponse>> {
    Ok(Json(resume(&state.db, user.id).await?))
}

/// `POST /api/me/timer/stop` mit optional `{ "minutes": 25, "until_page": 120 }`
pub async fn stop_timer(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<StopInput>,
) -> AppResult<Json<StopResult>> {
    Ok(Json(stop(&state.db, user.id, input).await?))
}

/// `DELETE /api/me/timer`
pub async fn discard_timer(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<StatusCode> {
    discard(&state.db, user.id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        books::{self, BookInput},
        stats::reading_pace,
        test_support::test_state,
    };

    fn ts_ago(secs: i64) -> String {
        (Utc::now() - chrono::Duration::seconds(secs)).format(TS_FORMAT).to_string()
    }

    async fn add_user(db: &SqlitePool, name: &str) -> i64 {
        sqlx::query_scalar("INSERT INTO users (username) VALUES (?) RETURNING id")
            .bind(name)
            .fetch_one(db)
            .await
            .unwrap()
    }

    async fn add_book(db: &SqlitePool, owner: i64, title: &str, pages: i64) -> String {
        let input = BookInput { title: title.into(), page_count: Some(pages), ..Default::default() };
        let mut conn = db.acquire().await.unwrap();
        books::insert(&mut conn, &input, owner).await.unwrap()
    }

    /// Setzt die Startzeit eines laufenden Timers in die Vergangenheit (für Dauer-Tests).
    async fn backdate(db: &SqlitePool, uid: i64, secs: i64, paused_secs: i64) {
        sqlx::query("UPDATE reading_timers SET started_at = ?, paused_secs = ? WHERE user_id = ?")
            .bind(ts_ago(secs))
            .bind(paused_secs)
            .bind(uid)
            .execute(db)
            .await
            .unwrap();
    }

    async fn timer_rows(db: &SqlitePool, uid: i64) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM reading_timers WHERE user_id = ?")
            .bind(uid)
            .fetch_one(db)
            .await
            .unwrap()
    }

    async fn timer_logs(db: &SqlitePool, uid: i64) -> Vec<(i64, i64, String)> {
        sqlx::query_as(
            "SELECT pages_read, minutes_read, source FROM reading_logs WHERE user_id = ? AND source = 'timer' ORDER BY created_at",
        )
        .bind(uid)
        .fetch_all(db)
        .await
        .unwrap()
    }

    #[test]
    fn pure_active_time_excludes_pauses() {
        let t0 = Utc.with_ymd_and_hms(2026, 1, 1, 10, 0, 0).unwrap();
        let now = t0 + chrono::Duration::seconds(3600);
        assert_eq!(active_secs(t0, 0, None, now), 3600);
        assert_eq!(active_secs(t0, 600, None, now), 3000);
        // Laufende Pause seit 10:50: zählt ab 10:50 nicht mehr mit.
        let paused = t0 + chrono::Duration::seconds(3000);
        assert_eq!(active_secs(t0, 0, Some(paused), now), 3000);
        assert_eq!(active_secs(t0, 9999, None, now), 0);
    }

    #[tokio::test]
    async fn one_timer_per_user_same_book_is_idempotent() {
        let (state, anna) = test_state("timer_one").await;
        let db = &state.db;
        let a = add_book(db, anna, "Buch A", 300).await;
        let b = add_book(db, anna, "Buch B", 200).await;

        start(db, anna, &a).await.unwrap();
        let again = start(db, anna, &a).await.unwrap();
        assert_eq!(again.timer.unwrap().book_id, a);
        assert_eq!(timer_rows(db, anna).await, 1);

        match start(db, anna, &b).await {
            Err(AppError::Conflict { message, existing_id }) => {
                assert!(message.contains("Buch A"), "Meldung nennt das laufende Buch: {message}");
                assert_eq!(existing_id.as_deref(), Some(a.as_str()));
            }
            other => panic!("erwartet Konflikt, erhalten {other:?}"),
        }
        assert_eq!(timer_rows(db, anna).await, 1);
    }

    #[tokio::test]
    async fn timers_are_per_user() {
        let (state, anna) = test_state("timer_users").await;
        let db = &state.db;
        let ben = add_user(db, "ben").await;
        let a = add_book(db, anna, "Annas Buch", 100).await;
        let b = add_book(db, ben, "Bens Buch", 100).await;
        start(db, anna, &a).await.unwrap();
        start(db, ben, &b).await.unwrap();
        assert_eq!(timer_rows(db, anna).await, 1);
        assert_eq!(timer_rows(db, ben).await, 1);
        discard(db, ben).await.unwrap();
        assert_eq!(timer_rows(db, anna).await, 1);
    }

    #[tokio::test]
    async fn foreign_private_book_is_not_found_and_shared_book_works() {
        let (state, anna) = test_state("timer_foreign").await;
        let db = &state.db;
        let ben = add_user(db, "ben").await;
        let private = add_book(db, anna, "Privat", 100).await;
        let shared = add_book(db, anna, "Geteilt", 100).await;
        sqlx::query("UPDATE books SET shared = 1 WHERE id = ?").bind(&shared).execute(db).await.unwrap();

        assert!(matches!(start(db, ben, &private).await, Err(AppError::NotFound)));
        assert_eq!(timer_rows(db, ben).await, 0);
        assert!(start(db, ben, &shared).await.is_ok());
    }

    #[tokio::test]
    async fn pause_and_resume_subtract_break_time() {
        let (state, anna) = test_state("timer_pause").await;
        let db = &state.db;
        let a = add_book(db, anna, "Buch", 300).await;
        start(db, anna, &a).await.unwrap();
        backdate(db, anna, 3600, 0).await;

        pause(db, anna).await.unwrap();
        pause(db, anna).await.unwrap(); // zweimal pausieren ist harmlos
        // Pause zehn Minuten alt machen, dann weiterlaufen lassen.
        sqlx::query("UPDATE reading_timers SET paused_at = ? WHERE user_id = ?")
            .bind(ts_ago(600))
            .bind(anna)
            .execute(db)
            .await
            .unwrap();
        let resumed = resume(db, anna).await.unwrap().timer.unwrap();
        assert!(!resumed.paused);
        assert!((599..=603).contains(&resumed.paused_secs), "paused_secs {}", resumed.paused_secs);
        assert!((2995..=3005).contains(&resumed.elapsed_secs), "elapsed {}", resumed.elapsed_secs);
    }

    #[tokio::test]
    async fn stop_writes_one_timer_entry_with_pages_and_double_stop_writes_nothing() {
        let (state, anna) = test_state("timer_stop").await;
        let db = &state.db;
        let a = add_book(db, anna, "Buch", 300).await;
        sqlx::query("INSERT INTO reading_states (user_id, book_id, status, current_page) VALUES (?, ?, 'reading', 10)")
            .bind(anna)
            .bind(&a)
            .execute(db)
            .await
            .unwrap();
        start(db, anna, &a).await.unwrap();
        backdate(db, anna, 1800, 0).await;

        let res = stop(db, anna, StopInput { minutes: None, until_page: Some(25) }).await.unwrap();
        assert_eq!(res.minutes_read, 30);
        assert_eq!(res.pages_read, 15);
        assert_eq!(timer_rows(db, anna).await, 0);
        assert_eq!(timer_logs(db, anna).await, vec![(15, 30, "timer".to_string())]);
        let page: i64 = sqlx::query_scalar("SELECT current_page FROM reading_states WHERE user_id = ? AND book_id = ?")
            .bind(anna)
            .bind(&a)
            .fetch_one(db)
            .await
            .unwrap();
        assert_eq!(page, 25);

        // Zweites Stoppen (z. B. Doppelklick) findet keinen Timer mehr und schreibt nichts.
        assert!(stop(db, anna, StopInput { minutes: Some(30), until_page: Some(40) }).await.is_err());
        assert_eq!(timer_logs(db, anna).await.len(), 1);
    }

    #[tokio::test]
    async fn long_running_timer_requires_real_minutes() {
        let (state, anna) = test_state("timer_long").await;
        let db = &state.db;
        let a = add_book(db, anna, "Buch", 300).await;
        start(db, anna, &a).await.unwrap();
        backdate(db, anna, 5 * 3600, 0).await;

        let view = current_response(db, anna).await.unwrap().timer.unwrap();
        assert!(view.long_running);
        assert!(stop(db, anna, StopInput::default()).await.is_err());
        assert_eq!(timer_rows(db, anna).await, 1, "ohne Bestätigung bleibt der Timer stehen");

        let res = stop(db, anna, StopInput { minutes: Some(90), until_page: None }).await.unwrap();
        assert_eq!(res.minutes_read, 90);
        assert_eq!(timer_logs(db, anna).await, vec![(0, 90, "timer".to_string())]);
    }

    #[tokio::test]
    async fn under_one_minute_saves_nothing_and_keeps_timer() {
        let (state, anna) = test_state("timer_short").await;
        let db = &state.db;
        let a = add_book(db, anna, "Buch", 300).await;
        start(db, anna, &a).await.unwrap();
        backdate(db, anna, 30, 0).await;

        assert!(stop(db, anna, StopInput::default()).await.is_err());
        assert_eq!(timer_rows(db, anna).await, 1);
        assert!(timer_logs(db, anna).await.is_empty());
    }

    #[tokio::test]
    async fn explicit_minutes_are_capped_and_discard_writes_nothing() {
        let (state, anna) = test_state("timer_cap").await;
        let db = &state.db;
        let a = add_book(db, anna, "Buch", 300).await;
        start(db, anna, &a).await.unwrap();
        let res = stop(db, anna, StopInput { minutes: Some(5000), until_page: None }).await.unwrap();
        assert_eq!(res.minutes_read, MAX_MINUTES);

        start(db, anna, &a).await.unwrap();
        discard(db, anna).await.unwrap();
        assert_eq!(timer_rows(db, anna).await, 0);
        assert_eq!(timer_logs(db, anna).await.len(), 1);
    }

    #[tokio::test]
    async fn pace_changes_after_enough_timer_entries() {
        let (state, anna) = test_state("timer_pace").await;
        let db = &state.db;
        let a = add_book(db, anna, "Buch", 900).await;
        let before = reading_pace(db, anna).await.unwrap();
        assert!(before.estimated, "ohne Daten gilt der Standardwert");

        // Drei Sitzungen zu je 20 Minuten mit 30 Seiten: 1,5 Seiten pro Minute, insgesamt 60 Minuten.
        let mut page = 0;
        for _ in 0..3 {
            start(db, anna, &a).await.unwrap();
            backdate(db, anna, 1200, 0).await;
            page += 30;
            stop(db, anna, StopInput { minutes: None, until_page: Some(page) }).await.unwrap();
        }
        let after = reading_pace(db, anna).await.unwrap();
        assert!(!after.estimated);
        assert!((after.pages_per_minute - 1.5).abs() < 0.01, "ppm {}", after.pages_per_minute);
    }
}
