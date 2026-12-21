use serde::Serialize;
use sqlx::{FromRow, SqlitePool};

use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::{clean, now_iso, today},
};

use super::*;

// ─── INTERNAL REQUESTS & NOTIFICATIONS ───

#[derive(Debug, Serialize, Clone)]
pub struct InternalRequestView {
    pub id: i64,
    pub requester_id: i64,
    pub requester_username: String,
    pub requester_display_name: Option<String>,
    pub owner_id: i64,
    pub owner_username: String,
    pub owner_display_name: Option<String>,
    pub book_id: String,
    pub book_title: String,
    pub book_authors: Vec<String>,
    pub book_has_cover: bool,
    pub book_cover_version: i64,
    pub book_is_lent: bool,
    pub request_type: String,
    pub status: String,
    pub note: Option<String>,
    pub created_at: String,
    pub resolved_at: Option<String>,
}

#[derive(FromRow)]
struct RequestRow {
    id: i64,
    requester_id: i64,
    requester_username: String,
    requester_display_name: Option<String>,
    owner_id: i64,
    owner_username: String,
    owner_display_name: Option<String>,
    book_id: String,
    book_title: String,
    book_authors: String,
    book_has_cover: bool,
    book_cover_version: i64,
    book_is_lent: bool,
    request_type: String,
    status: String,
    note: Option<String>,
    created_at: String,
    resolved_at: Option<String>,
}

impl From<RequestRow> for InternalRequestView {
    fn from(r: RequestRow) -> Self {
        Self {
            id: r.id,
            requester_id: r.requester_id,
            requester_username: r.requester_username,
            requester_display_name: r.requester_display_name,
            owner_id: r.owner_id,
            owner_username: r.owner_username,
            owner_display_name: r.owner_display_name,
            book_id: r.book_id,
            book_title: r.book_title,
            book_authors: serde_json::from_str(&r.book_authors).unwrap_or_default(),
            book_has_cover: r.book_has_cover,
            book_cover_version: r.book_cover_version,
            book_is_lent: r.book_is_lent,
            request_type: r.request_type,
            status: r.status,
            note: r.note,
            created_at: r.created_at,
            resolved_at: r.resolved_at,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct RequestsBundle {
    pub incoming: Vec<InternalRequestView>,
    pub outgoing: Vec<InternalRequestView>,
    pub unread_count: i64,
}

const REQUEST_SELECT: &str = r#"
    SELECT ir.id,
           ir.requester_id,
           req_u.username AS requester_username,
           req_u.display_name AS requester_display_name,
           ir.owner_id,
           own_u.username AS owner_username,
           own_u.display_name AS owner_display_name,
           ir.book_id,
           b.title AS book_title,
           b.authors AS book_authors,
           b.has_cover AS book_has_cover,
           b.cover_version AS book_cover_version,
           CASE WHEN TRIM(COALESCE(owner_rs.lent_to, '')) != '' THEN 1 ELSE 0 END AS book_is_lent,
           ir.request_type,
           ir.status,
           ir.note,
           ir.created_at,
           ir.resolved_at
    FROM internal_requests ir
    JOIN users req_u ON req_u.id = ir.requester_id
    JOIN users own_u ON own_u.id = ir.owner_id
    JOIN books b ON b.id = ir.book_id
    LEFT JOIN reading_states owner_rs ON owner_rs.book_id = ir.book_id AND owner_rs.user_id = ir.owner_id
"#;

pub async fn unread_notification_count(db: &SqlitePool, user_id: i64) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM notifications WHERE user_id = ? AND read_at IS NULL")
        .bind(user_id)
        .fetch_one(db)
        .await
        .unwrap_or(0)
}

pub async fn mark_notifications_read(db: &SqlitePool, user_id: i64) -> AppResult<u64> {
    let res = sqlx::query("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL")
        .bind(now_iso())
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(res.rows_affected())
}

pub async fn list_requests(db: &SqlitePool, user_id: i64) -> AppResult<RequestsBundle> {
    let incoming_sql = format!(
        "{REQUEST_SELECT} WHERE ir.owner_id = ? ORDER BY CASE WHEN ir.status = 'pending' THEN 0 ELSE 1 END, ir.created_at DESC LIMIT 100"
    );
    let outgoing_sql = format!(
        "{REQUEST_SELECT} WHERE ir.requester_id = ? ORDER BY ir.created_at DESC LIMIT 100"
    );
    let incoming: Vec<InternalRequestView> = sqlx::query_as::<_, RequestRow>(sqlx::AssertSqlSafe(incoming_sql.as_str()))
        .bind(user_id)
        .fetch_all(db)
        .await?
        .into_iter()
        .map(InternalRequestView::from)
        .collect();
    let outgoing: Vec<InternalRequestView> = sqlx::query_as::<_, RequestRow>(sqlx::AssertSqlSafe(outgoing_sql.as_str()))
        .bind(user_id)
        .fetch_all(db)
        .await?
        .into_iter()
        .map(InternalRequestView::from)
        .collect();
    let unread_count = unread_notification_count(db, user_id).await;
    Ok(RequestsBundle {
        incoming,
        outgoing,
        unread_count,
    })
}

async fn push_notification(
    state: &AppState,
    user_id: i64,
    kind: &str,
    reference_id: i64,
) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO notifications (user_id, kind, reference_id, created_at) VALUES (?, ?, ?, ?)",
    )
    .bind(user_id)
    .bind(kind)
    .bind(reference_id)
    .bind(now_iso())
    .execute(&state.db)
    .await?;
    let _ = state.circle_tx.send(CircleBroadcastEvent::Notification {
        user_id,
        kind: kind.to_string(),
        reference_id,
    });
    Ok(())
}

pub async fn create_request(
    state: &AppState,
    requester_id: i64,
    book_id: &str,
    request_type: &str,
    note: Option<String>,
) -> AppResult<InternalRequestView> {
    let rtype = request_type.trim().to_ascii_lowercase();
    if !matches!(rtype.as_str(), "ebook_copy" | "physical_loan") {
        return Err(AppError::bad(
            "Ungültiger Anfragetyp (erlaubt: ebook_copy, physical_loan).",
        ));
    }

    let book_row: Option<(Option<i64>, String, bool, Option<String>)> = sqlx::query_as(
        r#"
        SELECT b.added_by, b.internal_visibility, COALESCE(rs.is_private, 0) AS is_private, rs.lent_to
        FROM books b
        LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = b.added_by
        WHERE b.id = ?
        "#,
    )
    .bind(book_id)
    .fetch_optional(&state.db)
    .await?;

    let (owner_opt, internal_vis, owner_is_private, lent_to) = book_row.ok_or(AppError::NotFound)?;
    let owner_id = owner_opt.ok_or_else(|| {
        AppError::Forbidden("Dieses Buch hat keinen Besitzer für Anfragen.".into())
    })?;
    if owner_id == requester_id {
        return Err(AppError::bad("Du kannst kein eigenes Buch anfragen."));
    }
    if internal_vis == "private" || owner_is_private {
        return Err(AppError::Forbidden("Dieses Buch ist privat.".into()));
    }
    let owner_settings = get_settings(&state.db, owner_id).await?;
    if owner_settings.catalog_mode == "private" {
        return Err(AppError::Forbidden(
            "Der Katalog dieses Nutzers ist privat.".into(),
        ));
    }

    if rtype == "physical_loan" {
        let already_lent = lent_to.as_deref().is_some_and(|s| !s.trim().is_empty());
        let active_loan_id: Option<i64> = sqlx::query_scalar(
            "SELECT id FROM internal_requests
             WHERE book_id = ? AND request_type = 'physical_loan' AND status = 'approved'
             LIMIT 1",
        )
        .bind(book_id)
        .fetch_optional(&state.db)
        .await?;
        if already_lent || active_loan_id.is_some() {
            return Err(AppError::Conflict {
                message: "Dieses Buch ist aktuell bereits verliehen.".into(),
                existing_id: None,
            });
        }
    }

    let dup: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM internal_requests
         WHERE requester_id = ? AND book_id = ? AND request_type = ? AND status = 'pending'
         LIMIT 1",
    )
    .bind(requester_id)
    .bind(book_id)
    .bind(&rtype)
    .fetch_optional(&state.db)
    .await?;
    if dup.is_some() {
        return Err(AppError::Conflict {
            message: "Für dieses Buch läuft bereits eine offene Anfrage.".into(),
            existing_id: None,
        });
    }

    let clean_note = clean(note).map(|s| s.chars().take(400).collect::<String>());
    let now = now_iso();
    let req_id: i64 = sqlx::query_scalar(
        "INSERT INTO internal_requests (requester_id, owner_id, book_id, request_type, status, note, created_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)
         RETURNING id",
    )
    .bind(requester_id)
    .bind(owner_id)
    .bind(book_id)
    .bind(&rtype)
    .bind(&clean_note)
    .bind(&now)
    .fetch_one(&state.db)
    .await?;

    let _ = push_notification(state, owner_id, "request_received", req_id).await;

    let sql = format!("{REQUEST_SELECT} WHERE ir.id = ?");
    let row: RequestRow = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str())).bind(req_id).fetch_one(&state.db).await?;
    let view: InternalRequestView = row.into();
    let kind_label = if rtype == "physical_loan" { "Ausleihe" } else { "E-Book-Kopie" };
    let requester_label = view.requester_display_name.as_deref().unwrap_or(&view.requester_username);
    crate::notify::notify_user(
        state,
        owner_id,
        crate::notify::NotifyEvent::CircleRequest,
        "Neue Lesekreis-Anfrage",
        format!("{requester_label} fragt „{}“ an ({kind_label}).", view.book_title),
    );
    Ok(view)
}

#[derive(Debug, Serialize)]
pub struct RespondRequestResult {
    pub request: InternalRequestView,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cloned_book_id: Option<String>,
}

pub async fn respond_request(
    state: &AppState,
    owner_id: i64,
    request_id: i64,
    action: &str,
) -> AppResult<RespondRequestResult> {
    let act = action.trim().to_ascii_lowercase();
    if !matches!(act.as_str(), "approve" | "decline" | "return") {
        return Err(AppError::bad(
            "Ungültige Aktion (erlaubt: approve, decline, return).",
        ));
    }

    let req: Option<(i64, i64, String, String, String)> = sqlx::query_as(
        "SELECT requester_id, owner_id, book_id, request_type, status
         FROM internal_requests WHERE id = ?",
    )
    .bind(request_id)
    .fetch_optional(&state.db)
    .await?;
    let (requester_id, req_owner_id, book_id, request_type, status) =
        req.ok_or(AppError::NotFound)?;
    if req_owner_id != owner_id {
        return Err(AppError::Forbidden(
            "Nur der Besitzer darf auf diese Anfrage antworten.".into(),
        ));
    }

    let mut cloned_book_id: Option<String> = None;
    let now = now_iso();

    match act.as_str() {
        "approve" => {
            if status != "pending" {
                return Err(AppError::bad("Diese Anfrage wurde bereits bearbeitet."));
            }
            if request_type == "ebook_copy" {
                match clone_book(state, requester_id, &book_id, false).await {
                    Ok(res) => cloned_book_id = Some(res.book_id),
                    Err(AppError::Conflict { existing_id, .. }) => {
                        cloned_book_id = existing_id;
                    }
                    Err(e) => return Err(e),
                }
            } else if request_type == "physical_loan" {
                let current_lent_to: Option<String> = sqlx::query_scalar(
                    "SELECT lent_to FROM reading_states WHERE user_id = ? AND book_id = ?",
                )
                .bind(owner_id)
                .bind(&book_id)
                .fetch_optional(&state.db)
                .await?
                .flatten();
                if current_lent_to.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                    return Err(AppError::Conflict {
                        message: "Dieses Buch ist aktuell bereits verliehen.".into(),
                        existing_id: None,
                    });
                }
                let requester_label: String = sqlx::query_scalar(
                    "SELECT COALESCE(NULLIF(TRIM(display_name), ''), username) FROM users WHERE id = ?",
                )
                .bind(requester_id)
                .fetch_one(&state.db)
                .await
                .unwrap_or_else(|_| format!("Nutzer #{requester_id}"));
                let lent_day = today();
                sqlx::query(
                    "INSERT INTO reading_states (user_id, book_id, status, lent_to, lent_at, updated_at)
                     VALUES (?, ?, 'unread', ?, ?, ?)
                     ON CONFLICT(user_id, book_id) DO UPDATE SET
                        lent_to = excluded.lent_to,
                        lent_at = excluded.lent_at,
                        updated_at = excluded.updated_at",
                )
                .bind(owner_id)
                .bind(&book_id)
                .bind(&requester_label)
                .bind(&lent_day)
                .bind(&now)
                .execute(&state.db)
                .await?;
            }
            sqlx::query("UPDATE internal_requests SET status = 'approved', resolved_at = ? WHERE id = ?")
                .bind(&now)
                .bind(request_id)
                .execute(&state.db)
                .await?;
            let _ = push_notification(state, requester_id, "request_approved", request_id).await;
        }
        "decline" => {
            if status != "pending" {
                return Err(AppError::bad("Diese Anfrage wurde bereits bearbeitet."));
            }
            sqlx::query("UPDATE internal_requests SET status = 'declined', resolved_at = ? WHERE id = ?")
                .bind(&now)
                .bind(request_id)
                .execute(&state.db)
                .await?;
            let _ = push_notification(state, requester_id, "request_declined", request_id).await;
        }
        "return" => {
            if request_type != "physical_loan" || status != "approved" {
                return Err(AppError::bad(
                    "Rückgabe ist nur für genehmigte physische Ausleihen möglich.",
                ));
            }
            sqlx::query(
                "UPDATE reading_states SET lent_to = NULL, lent_at = NULL, updated_at = ?
                 WHERE user_id = ? AND book_id = ?",
            )
            .bind(&now)
            .bind(owner_id)
            .bind(&book_id)
            .execute(&state.db)
            .await?;
            sqlx::query("UPDATE internal_requests SET status = 'returned', resolved_at = ? WHERE id = ?")
                .bind(&now)
                .bind(request_id)
                .execute(&state.db)
                .await?;
            let _ = push_notification(state, requester_id, "request_returned", request_id).await;
        }
        _ => unreachable!(),
    }

    let sql = format!("{REQUEST_SELECT} WHERE ir.id = ?");
    let row: RequestRow = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str())).bind(request_id).fetch_one(&state.db).await?;
    Ok(RespondRequestResult {
        request: row.into(),
        cloned_book_id,
    })
}
