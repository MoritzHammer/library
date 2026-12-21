//! T81: Benachrichtigungen über ntfy oder generischen Webhook.
//!
//! Pro Nutzer konfigurierbar; Versand im Hintergrund mit Timeout, ohne Wiederholungsflut.
//! Fehler beim Versand landen ausschließlich im Log. Gespeicherte Tokens verlassen den Server nie.

use std::time::Duration;

use axum::{
    extract::{Extension, State},
    Json,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    state::AppState,
    util::now_iso,
};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotifyEvent {
    InboxImport,
    LoanDue,
    CircleRequest,
    PublicRequest,
    NightlyFailed,
    Test,
}

impl NotifyEvent {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InboxImport => "inbox_import",
            Self::LoanDue => "loan_due",
            Self::CircleRequest => "circle_request",
            Self::PublicRequest => "public_request",
            Self::NightlyFailed => "nightly_failed",
            Self::Test => "test",
        }
    }
}

#[derive(Debug, Clone, FromRow)]
struct NotifyRow {
    kind: String,
    url: String,
    topic: String,
    token: String,
    ev_inbox: i64,
    ev_loan_due: i64,
    ev_circle_req: i64,
    ev_public_req: i64,
    ev_nightly_err: i64,
}

impl Default for NotifyRow {
    fn default() -> Self {
        Self {
            kind: "none".into(),
            url: String::new(),
            topic: String::new(),
            token: String::new(),
            ev_inbox: 1,
            ev_loan_due: 1,
            ev_circle_req: 1,
            ev_public_req: 1,
            ev_nightly_err: 1,
        }
    }
}

impl NotifyRow {
    fn is_enabled_for(&self, event: NotifyEvent) -> bool {
        if self.kind == "none" || self.url.trim().is_empty() {
            return false;
        }
        if self.kind == "ntfy" && self.topic.trim().is_empty() {
            return false;
        }
        match event {
            NotifyEvent::InboxImport => self.ev_inbox != 0,
            NotifyEvent::LoanDue => self.ev_loan_due != 0,
            NotifyEvent::CircleRequest => self.ev_circle_req != 0,
            NotifyEvent::PublicRequest => self.ev_public_req != 0,
            NotifyEvent::NightlyFailed => self.ev_nightly_err != 0,
            NotifyEvent::Test => true,
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct NotifyEventsDto {
    pub inbox_import: bool,
    pub loan_due: bool,
    pub circle_request: bool,
    pub public_request: bool,
    pub nightly_failed: bool,
}

#[derive(Debug, Serialize)]
pub struct NotifySettingsOut {
    pub kind: String,
    pub url: String,
    pub topic: String,
    /// Zeigt nur an, ob ein Token gespeichert ist; der Wert selbst wird nie ausgeliefert.
    pub has_token: bool,
    pub events: NotifyEventsDto,
}

#[derive(Debug, Deserialize)]
pub struct NotifySettingsIn {
    pub kind: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub topic: String,
    /// Neuer Token; `None` oder leerer String behält den bestehenden Token (außer `clear_token = true`).
    #[serde(default)]
    pub token: Option<String>,
    #[serde(default)]
    pub clear_token: bool,
    pub events: NotifyEventsDto,
}

fn to_out(row: &NotifyRow) -> NotifySettingsOut {
    NotifySettingsOut {
        kind: row.kind.clone(),
        url: row.url.clone(),
        topic: row.topic.clone(),
        has_token: !row.token.trim().is_empty(),
        events: NotifyEventsDto {
            inbox_import: row.ev_inbox != 0,
            loan_due: row.ev_loan_due != 0,
            circle_request: row.ev_circle_req != 0,
            public_request: row.ev_public_req != 0,
            nightly_failed: row.ev_nightly_err != 0,
        },
    }
}

fn validate_url(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim().trim_end_matches('/').to_string();
    if trimmed.is_empty() {
        return Err(AppError::bad("Bitte gib eine gültige Server- oder Webhook-URL an."));
    }
    if trimmed.len() > 500 || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::bad("Die URL enthält ungültige Zeichen."));
    }
    let parsed = reqwest::Url::parse(&trimmed)
        .map_err(|_| AppError::bad("Die URL ist ungültig (erwartet http:// oder https://)."))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err(AppError::bad("Nur http:// und https:// URLs sind erlaubt."));
    }
    Ok(trimmed)
}

fn validate_topic(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim().trim_matches('/').to_string();
    if trimmed.is_empty() || trimmed.len() > 120 {
        return Err(AppError::bad("Bitte gib ein ntfy-Topic an (1 bis 120 Zeichen)."));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(AppError::bad("Das ntfy-Topic darf nur Buchstaben, Ziffern, -, _ und . enthalten."));
    }
    Ok(trimmed)
}

async fn load_row(db: &SqlitePool, user_id: i64) -> AppResult<NotifyRow> {
    let row: Option<NotifyRow> = sqlx::query_as(
        "SELECT kind, url, topic, token, ev_inbox, ev_loan_due, ev_circle_req, ev_public_req, ev_nightly_err
         FROM user_notifications WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?;
    Ok(row.unwrap_or_default())
}

pub async fn get_settings(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<NotifySettingsOut>> {
    let row = load_row(&state.db, user.id).await?;
    Ok(Json(to_out(&row)))
}

pub async fn put_settings(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<NotifySettingsIn>,
) -> AppResult<Json<NotifySettingsOut>> {
    let kind = input.kind.trim().to_ascii_lowercase();
    if !matches!(kind.as_str(), "none" | "ntfy" | "webhook") {
        return Err(AppError::bad("Ungültiger Benachrichtigungstyp (erlaubt: none, ntfy, webhook)."));
    }

    let (url, topic) = match kind.as_str() {
        "none" => (input.url.trim().chars().take(500).collect(), input.topic.trim().chars().take(120).collect()),
        "ntfy" => (validate_url(&input.url)?, validate_topic(&input.topic)?),
        "webhook" => (validate_url(&input.url)?, String::new()),
        _ => unreachable!(),
    };

    let existing = load_row(&state.db, user.id).await?;
    let token = if input.clear_token {
        String::new()
    } else if let Some(t) = input.token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if t.len() > 500 || t.chars().any(|c| c.is_control()) {
            return Err(AppError::bad("Ungültiger Token."));
        }
        t.to_string()
    } else {
        existing.token
    };

    let row = NotifyRow {
        kind,
        url,
        topic,
        token,
        ev_inbox: i64::from(input.events.inbox_import),
        ev_loan_due: i64::from(input.events.loan_due),
        ev_circle_req: i64::from(input.events.circle_request),
        ev_public_req: i64::from(input.events.public_request),
        ev_nightly_err: i64::from(input.events.nightly_failed),
    };

    sqlx::query(
        "INSERT INTO user_notifications
            (user_id, kind, url, topic, token, ev_inbox, ev_loan_due, ev_circle_req, ev_public_req, ev_nightly_err, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
            kind = excluded.kind,
            url = excluded.url,
            topic = excluded.topic,
            token = excluded.token,
            ev_inbox = excluded.ev_inbox,
            ev_loan_due = excluded.ev_loan_due,
            ev_circle_req = excluded.ev_circle_req,
            ev_public_req = excluded.ev_public_req,
            ev_nightly_err = excluded.ev_nightly_err,
            updated_at = excluded.updated_at",
    )
    .bind(user.id)
    .bind(&row.kind)
    .bind(&row.url)
    .bind(&row.topic)
    .bind(&row.token)
    .bind(row.ev_inbox)
    .bind(row.ev_loan_due)
    .bind(row.ev_circle_req)
    .bind(row.ev_public_req)
    .bind(row.ev_nightly_err)
    .bind(now_iso())
    .execute(&state.db)
    .await?;

    Ok(Json(to_out(&row)))
}

pub async fn send_test(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<serde_json::Value>> {
    let row = load_row(&state.db, user.id).await?;
    if !row.is_enabled_for(NotifyEvent::Test) {
        return Err(AppError::bad("Benachrichtigungen sind nicht konfiguriert oder deaktiviert."));
    }
    deliver(&row, NotifyEvent::Test, "Bibliothek · Test", "Testnachricht aus deiner Bibliothek.")
        .await
        .map_err(|msg| AppError::bad(format!("Versand fehlgeschlagen: {msg}")))?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn deliver(row: &NotifyRow, event: NotifyEvent, title: &str, message: &str) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Bibliothek/Notify")
        .build()
        .map_err(|e| e.to_string())?;

    let mut req = match row.kind.as_str() {
        "ntfy" => {
            let endpoint = format!("{}/{}", row.url.trim_end_matches('/'), row.topic.trim_matches('/'));
            let clean_title: String = title.chars().filter(|c| !c.is_control()).take(160).collect();
            client
                .post(&endpoint)
                .header("Title", clean_title)
                .header("Content-Type", "text/plain; charset=utf-8")
                .body(message.to_string())
        }
        "webhook" => {
            let payload = serde_json::json!({
                "event": event.as_str(),
                "title": title,
                "message": message,
                "timestamp": now_iso(),
            });
            client.post(row.url.trim()).json(&payload)
        }
        _ => return Err("Deaktiviert".into()),
    };

    if !row.token.trim().is_empty() {
        req = req.bearer_auth(row.token.trim());
    }

    let resp = req.send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    Ok(())
}

/// Sendet eine Benachrichtigung asynchron im Hintergrund, falls beim Nutzer aktiviert.
/// Ohne Konfiguration oder bei deaktiviertem Ereignis wird kein Request ausgelöst.
pub fn notify_user(state: &AppState, user_id: i64, event: NotifyEvent, title: impl Into<String>, message: impl Into<String>) {
    let db = state.db.clone();
    let title = title.into();
    let message = message.into();
    tokio::spawn(async move {
        let Ok(row) = load_row(&db, user_id).await else {
            return;
        };
        if !row.is_enabled_for(event) {
            return;
        }
        if let Err(err) = deliver(&row, event, &title, &message).await {
            tracing::warn!(user_id, event = event.as_str(), error = %err, "notification delivery failed");
        }
    });
}

/// Sendet eine Benachrichtigung an den konfigurierten Admin, falls aktiviert.
pub fn notify_admin(state: &AppState, event: NotifyEvent, title: impl Into<String>, message: impl Into<String>) {
    let state = state.clone();
    let title = title.into();
    let message = message.into();
    tokio::spawn(async move {
        let admin_id: Option<i64> = sqlx::query_scalar(
            "SELECT id FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1",
        )
        .bind(&state.config.admin_user)
        .fetch_optional(&state.db)
        .await
        .ok()
        .flatten();
        let Some(uid) = admin_id else {
            return;
        };
        let Ok(row) = load_row(&state.db, uid).await else {
            return;
        };
        if !row.is_enabled_for(event) {
            return;
        }
        if let Err(err) = deliver(&row, event, &title, &message).await {
            tracing::warn!(user_id = uid, event = event.as_str(), error = %err, "admin notification delivery failed");
        }
    });
}

/// Prüft im Nachtlauf fällige oder überfällige Bücherei-Ausleihen (bis in 2 Tagen)
/// und benachrichtigt jeden Nutzer höchstens einmal pro Buch und Fälligkeitsdatum.
pub async fn check_due_loans_and_notify(state: &AppState) -> usize {
    let rows: Vec<(i64, String, String, String)> = sqlx::query_as(
        "SELECT rs.user_id, b.id, b.title, rs.library_due_at
         FROM reading_states rs
         JOIN books b ON b.id = rs.book_id
         JOIN user_notifications un ON un.user_id = rs.user_id
         WHERE rs.ownership = 'library'
           AND rs.library_due_at IS NOT NULL
           AND rs.library_due_at != ''
           AND rs.library_due_at <= date('now', '+2 days')
           AND un.kind != 'none'
           AND un.url != ''
           AND un.ev_loan_due = 1
           AND NOT EXISTS (
               SELECT 1 FROM notification_sent_loans nsl
               WHERE nsl.user_id = rs.user_id
                 AND nsl.book_id = b.id
                 AND nsl.due_date = rs.library_due_at
           )",
    )
    .fetch_all(&state.db)
    .await
    .unwrap_or_default();

    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let now = now_iso();
    let mut sent = 0usize;
    for (uid, book_id, title, due_date) in rows {
        let inserted = sqlx::query(
            "INSERT OR IGNORE INTO notification_sent_loans (user_id, book_id, due_date, sent_at) VALUES (?, ?, ?, ?)",
        )
        .bind(uid)
        .bind(&book_id)
        .bind(&due_date)
        .bind(&now)
        .execute(&state.db)
        .await
        .map(|r| r.rows_affected() > 0)
        .unwrap_or(false);
        if !inserted {
            continue;
        }
        let body = if due_date < today {
            format!("„{title}“ ist seit {due_date} überfällig.")
        } else {
            format!("„{title}“ ist am {due_date} fällig.")
        };
        notify_user(state, uid, NotifyEvent::LoanDue, "Ausleihe fällig", body);
        sent += 1;
    }
    sent
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::post, Router};
    use std::sync::{Arc, Mutex};

    async fn test_state(tag: &str) -> (AppState, CurrentUser) {
        let (state, uid) = crate::test_support::test_state(&format!("notify_{tag}")).await;
        let user = CurrentUser {
            id: uid,
            username: "moritz".into(),
            display_name: Some("Moritz".into()),
        };
        (state, user)
    }

    #[tokio::test]
    async fn settings_never_leak_token_and_preserve_existing_token() {
        let (state, user) = test_state("token").await;
        let events = NotifyEventsDto {
            inbox_import: true,
            loan_due: true,
            circle_request: false,
            public_request: true,
            nightly_failed: true,
        };
        let Json(saved) = put_settings(
            State(state.clone()),
            Extension(user.clone()),
            Json(NotifySettingsIn {
                kind: "ntfy".into(),
                url: "https://ntfy.example.org/".into(),
                topic: "bibliothek-test".into(),
                token: Some("tk_geheim_123".into()),
                clear_token: false,
                events: events.clone(),
            }),
        )
        .await
        .unwrap();
        assert_eq!(saved.url, "https://ntfy.example.org");
        assert!(saved.has_token);
        let serialized = serde_json::to_string(&saved).unwrap();
        assert!(!serialized.contains("tk_geheim_123"));

        // Erneutes Speichern ohne Token behält den alten Token
        let Json(kept) = put_settings(
            State(state.clone()),
            Extension(user.clone()),
            Json(NotifySettingsIn {
                kind: "ntfy".into(),
                url: "https://ntfy.example.org".into(),
                topic: "bibliothek-test".into(),
                token: None,
                clear_token: false,
                events: events.clone(),
            }),
        )
        .await
        .unwrap();
        assert!(kept.has_token);

        // Explizites Löschen entfernt den Token
        let Json(cleared) = put_settings(
            State(state.clone()),
            Extension(user.clone()),
            Json(NotifySettingsIn {
                kind: "ntfy".into(),
                url: "https://ntfy.example.org".into(),
                topic: "bibliothek-test".into(),
                token: None,
                clear_token: true,
                events,
            }),
        )
        .await
        .unwrap();
        assert!(!cleared.has_token);
        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }

    #[tokio::test]
    async fn deliver_sends_ntfy_and_webhook_requests() {
        let received = Arc::new(Mutex::new(Vec::<(String, String, Option<String>)>::new()));
        let rec_ntfy = received.clone();
        let rec_hook = received.clone();
        let app = Router::new()
            .route(
                "/mein-topic",
                post(move |headers: axum::http::HeaderMap, body: String| {
                    let rec = rec_ntfy.clone();
                    async move {
                        let auth = headers.get("authorization").and_then(|v| v.to_str().ok()).map(str::to_string);
                        rec.lock().unwrap().push(("ntfy".into(), body, auth));
                        axum::http::StatusCode::OK
                    }
                }),
            )
            .route(
                "/hook",
                post(move |headers: axum::http::HeaderMap, body: String| {
                    let rec = rec_hook.clone();
                    async move {
                        let auth = headers.get("authorization").and_then(|v| v.to_str().ok()).map(str::to_string);
                        rec.lock().unwrap().push(("webhook".into(), body, auth));
                        axum::http::StatusCode::OK
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let ntfy_row = NotifyRow {
            kind: "ntfy".into(),
            url: format!("http://{addr}"),
            topic: "mein-topic".into(),
            token: "secret1".into(),
            ..Default::default()
        };
        deliver(&ntfy_row, NotifyEvent::Test, "Titel", "Hallo ntfy").await.unwrap();

        let hook_row = NotifyRow {
            kind: "webhook".into(),
            url: format!("http://{addr}/hook"),
            topic: String::new(),
            token: "secret2".into(),
            ..Default::default()
        };
        deliver(&hook_row, NotifyEvent::InboxImport, "Import", "1 Buch").await.unwrap();

        let items = received.lock().unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].0, "ntfy");
        assert_eq!(items[0].1, "Hallo ntfy");
        assert_eq!(items[0].2.as_deref(), Some("Bearer secret1"));
        assert_eq!(items[1].0, "webhook");
        assert!(items[1].1.contains("\"inbox_import\""));
        assert_eq!(items[1].2.as_deref(), Some("Bearer secret2"));
    }

    #[tokio::test]
    async fn due_loan_notification_is_deduplicated_per_due_date() {
        let (state, user) = test_state("due").await;
        sqlx::query("INSERT INTO books (id, title, authors, added_by) VALUES ('b1', 'Fälliges Buch', '[]', ?)")
            .bind(user.id)
            .execute(&state.db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO reading_states (user_id, book_id, ownership, library_due_at) VALUES (?, 'b1', 'library', '2020-01-10')")
            .bind(user.id)
            .execute(&state.db)
            .await
            .unwrap();
        // Ohne Konfiguration wird nichts versendet
        assert_eq!(check_due_loans_and_notify(&state).await, 0);

        sqlx::query("INSERT INTO user_notifications (user_id, kind, url, topic, token, ev_loan_due, updated_at) VALUES (?, 'webhook', 'http://127.0.0.1:9', '', '', 1, ?)")
            .bind(user.id)
            .bind(now_iso())
            .execute(&state.db)
            .await
            .unwrap();
        assert_eq!(check_due_loans_and_notify(&state).await, 1);
        // Zweiter Lauf für dasselbe Fälligkeitsdatum sendet nicht erneut
        assert_eq!(check_due_loans_and_notify(&state).await, 0);
        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}
