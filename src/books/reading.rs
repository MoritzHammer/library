use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    error::{AppError, AppResult},
    util::{clean, new_id, now_iso},
};

use super::*;

/// Deserializes a JSON field into `Some(None)` when explicitly `null`, `Some(Some(v))` when present,
/// and `None` when omitted (used so partial updates preserve existing values).
fn deserialize_opt_opt<'de, T, D>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::deserialize(deserializer)?))
}

#[derive(Debug, Deserialize, Default)]
pub struct ReadingInput {
    pub status: String,
    #[serde(default)]
    pub ownership: Option<String>,
    #[serde(default)]
    pub rating: Option<i64>,
    #[serde(default)]
    pub current_page: Option<i64>,
    #[serde(default)]
    pub current_chapter: Option<i64>,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub finished_at: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub is_private: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    pub wishlist_rank: Option<Option<i64>>,
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    pub library_due_at: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    pub lent_to: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    pub lent_at: Option<Option<String>>,
    /// Tag, für den die gelesenen Seiten zählen (Standard: heute). Ändert nur die Leseaktivität.
    #[serde(default)]
    pub activity_date: Option<String>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct ReadingState {
    pub status: String,
    pub ownership: String,
    pub rating: Option<i64>,
    pub current_page: Option<i64>,
    pub current_chapter: Option<i64>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub notes: Option<String>,
    pub is_private: bool,
    pub wishlist_rank: Option<i64>,
    pub library_due_at: Option<String>,
    pub lent_to: Option<String>,
    pub lent_at: Option<String>,
    pub plan_target_date: Option<String>,
    pub plan_paused: bool,
}

pub async fn save_reading(db: &SqlitePool, user_id: i64, book_id: &str, input: ReadingInput) -> AppResult<ReadingState> {
    save_reading_inner(db, user_id, book_id, input, None).await
}

pub async fn save_reading_with_undo(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    input: ReadingInput,
    group_id: &str,
) -> AppResult<ReadingState> {
    save_reading_inner(db, user_id, book_id, input, Some(group_id)).await
}

/// Ergänzt eine Änderung aus dem Browser um den gespeicherten Stand, statt ihn zu überschreiben:
/// - Fehlt ein Feld, bleibt der gespeicherte Wert (früher löschte das z. B. Notizen und Bewertung).
/// - `base` enthält die Werte, die der Browser zuletzt geladen hatte. Gleicht ein Feld seiner Basis, hat
///   der Nutzer es nicht geändert; dann gilt der gespeicherte Wert, auch wenn er inzwischen neuer ist.
pub async fn merge_reading_input(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    raw: serde_json::Value,
) -> AppResult<ReadingInput> {
    use serde_json::{Map, Value};
    const FIELDS: [&str; 13] = [
        "status", "ownership", "rating", "current_page", "current_chapter", "started_at", "finished_at",
        "notes", "is_private", "wishlist_rank", "library_due_at", "lent_to", "lent_at",
    ];
    let Value::Object(mut input) = raw else {
        return Err(AppError::bad("Ungültiger Lesestand."));
    };
    let base = match input.remove("base") {
        Some(Value::Object(b)) => b,
        _ => Map::new(),
    };
    let stored: Option<ReadingState> = sqlx::query_as(
        "SELECT status, ownership, rating, current_page, current_chapter, started_at, finished_at, notes,
                is_private, wishlist_rank, library_due_at, lent_to, lent_at, plan_target_date, plan_paused
         FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?;
    let stored = match stored {
        Some(s) => serde_json::to_value(s).map_err(|e| AppError::Internal(e.into()))?,
        None => serde_json::json!({ "status": "unread" }),
    };
    // Leere Textfelder im Formular bedeuten dasselbe wie „nicht gesetzt“.
    let norm = |v: &Value| match v {
        Value::String(s) if s.trim().is_empty() => Value::Null,
        other => other.clone(),
    };
    for field in FIELDS {
        let untouched = match (input.get(field), base.get(field)) {
            (None, _) => true,
            (Some(new), Some(old)) => norm(new) == norm(old),
            (Some(_), None) => false,
        };
        if untouched {
            match stored.get(field) {
                Some(v) => input.insert(field.into(), v.clone()),
                None => input.remove(field),
            };
        }
    }
    serde_json::from_value(Value::Object(input)).map_err(|e| AppError::bad(format!("Ungültiger Lesestand: {e}")))
}

/// Eingabe für „Ich bin auf Seite …“: übernimmt den gespeicherten Stand und setzt nur die Seite.
/// Die letzte Seite beendet das Buch, wie beim Eintragen über die Übersicht.
pub async fn page_input(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    page: i64,
    date: Option<String>,
) -> AppResult<ReadingInput> {
    let day = crate::activity::past_or_today(date)?;
    let pages: Option<i64> = sqlx::query_scalar::<_, Option<i64>>("SELECT page_count FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)?
        .filter(|&p| p > 0);
    if page < 1 || pages.is_some_and(|max| page > max) {
        return Err(AppError::bad(match pages {
            Some(max) => format!("Die Seite muss zwischen 1 und {max} liegen."),
            None => "Die Seite muss mindestens 1 sein.".into(),
        }));
    }
    type Row = (Option<i64>, Option<i64>, Option<String>, Option<String>);
    let (rating, current_chapter, started_at, notes): Row = sqlx::query_as(
        "SELECT rating, current_chapter, started_at, notes FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?
    .unwrap_or_default();
    let done = pages == Some(page);
    Ok(ReadingInput {
        status: if done { "read" } else { "reading" }.into(),
        rating,
        current_page: Some(page),
        current_chapter,
        // Ein nachgetragener Tag vor dem Beginn verschiebt den Beginn mit.
        started_at: Some(started_at.filter(|s| *s <= day).unwrap_or_else(|| day.clone())),
        finished_at: done.then(|| day.clone()),
        notes,
        activity_date: Some(day),
        ..Default::default()
    })
}

/// Wie `save_reading_with_undo`, bucht zusätzlich die Seitendifferenz als heutige Leseaktivität.
/// Nur für Eingaben auf der Buchseite: Importe und Sammelaktionen sollen keine Aktivität erzeugen.
pub async fn save_reading_with_activity(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    input: ReadingInput,
    group_id: &str,
) -> AppResult<ReadingState> {
    let today = crate::util::today();
    let day = crate::activity::past_or_today(input.activity_date.clone())?;
    let prev: Option<(String, Option<i64>)> =
        sqlx::query_as("SELECT status, current_page FROM reading_states WHERE user_id = ? AND book_id = ?")
            .bind(user_id)
            .bind(book_id)
            .fetch_optional(db)
            .await?;
    let (prev_status, prev_page) = prev.unwrap_or_else(|| ("unread".into(), None));
    let has_logs: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM reading_logs WHERE user_id = ? AND book_id = ?)")
            .bind(user_id)
            .bind(book_id)
            .fetch_one(db)
            .await?;

    let state = save_reading_with_undo(db, user_id, book_id, input, group_id).await?;

    let delta = crate::activity::page_change(
        &prev_status,
        prev_page,
        &state.status,
        state.current_page,
        state.finished_at.as_deref().is_some_and(|f| f == today || f == day),
        has_logs,
    );
    let mut tx = crate::util::begin_write(db).await?;
    let booked = crate::activity::book_page_change(&mut tx, user_id, book_id, &day, delta).await?;
    tx.commit().await?;
    if booked != crate::activity::PageBooking::default() {
        record_undo_entry(
            db,
            user_id,
            group_id,
            book_id,
            "page_log",
            Some(&day),
            Some(&booked.encode()),
            &now_iso(),
        )
        .await?;
    }
    Ok(state)
}

async fn save_reading_inner(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    input: ReadingInput,
    undo_group_id: Option<&str>,
) -> AppResult<ReadingState> {
    use crate::util::{parse_date, today};

    let status = input.status.trim().to_ascii_lowercase();
    if !matches!(status.as_str(), "unread" | "reading" | "read" | "abandoned") {
        return Err(AppError::bad("Unbekannter Lesestatus."));
    }
    let ownership_override = match input.ownership.as_deref() {
        Some(raw) => Some(normalize_ownership(raw).ok_or_else(|| AppError::bad("Unbekannte Besitzart."))?),
        None => None,
    };
    if let Some(r) = input.rating {
        if !(2..=10).contains(&r) {
            return Err(AppError::bad("Die Bewertung muss zwischen 1 und 5 Sternen liegen."));
        }
    }
    if let Some(Some(wr)) = input.wishlist_rank {
        if !(1..=10).contains(&wr) {
            return Err(AppError::bad("Die Priorität muss zwischen 1 und 10 liegen."));
        }
    }
    if let Some(p) = input.current_page {
        if !(0..=100_000).contains(&p) {
            return Err(AppError::bad("Die aktuelle Seitenzahl ist ungültig."));
        }
    }
    let mut started = clean(input.started_at);
    let mut finished = clean(input.finished_at);
    for (label, value) in [("Beginn", &started), ("Ende", &finished)] {
        if let Some(v) = value {
            if parse_date(v).is_none() {
                return Err(AppError::bad(format!("Das Datum für {label} ist ungültig.")));
            }
        }
    }
    if status == "unread" {
        started = None;
        finished = None;
    }
    if status == "reading" && started.is_none() {
        started = Some(today());
    }
    if status == "read" && finished.is_none() {
        finished = Some(today());
    }
    if matches!(status.as_str(), "reading" | "abandoned") {
        finished = None;
    }
    if let (Some(s), Some(f)) = (started.as_deref().and_then(parse_date), finished.as_deref().and_then(parse_date)) {
        if f < s {
            return Err(AppError::bad("Das Enddatum liegt vor dem Beginn."));
        }
    }

    let page_count: Option<Option<i64>> = sqlx::query_scalar("SELECT page_count FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?;
    let Some(book_pages) = page_count else {
        return Err(AppError::NotFound);
    };

    // Fetch previous state so we can track rating/status transitions and preserve omitted optional fields.
    #[derive(FromRow)]
    struct PrevState {
        status: String,
        ownership: String,
        current_page: Option<i64>,
        rating: Option<i64>,
        is_private: bool,
        wishlist_rank: Option<i64>,
        library_due_at: Option<String>,
        lent_to: Option<String>,
        lent_at: Option<String>,
    }
    let prev: Option<PrevState> = sqlx::query_as(
        "SELECT status, ownership, current_page, rating, is_private, wishlist_rank, library_due_at, lent_to, lent_at
         FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?;

    let prev_status = prev.as_ref().map(|p| p.status.as_str()).unwrap_or("unread").to_string();
    let prev_ownership = prev.as_ref().map(|p| p.ownership.as_str()).unwrap_or("none").to_string();
    let prev_page = prev.as_ref().and_then(|p| p.current_page);
    let prev_rating = prev.as_ref().and_then(|p| p.rating);
    let next_private = input.is_private.unwrap_or_else(|| prev.as_ref().is_some_and(|p| p.is_private));
    let prev_rank = prev.as_ref().and_then(|p| p.wishlist_rank);
    let requested_rank = input.wishlist_rank.unwrap_or(prev_rank);
    // Neuer Status, neue Bedeutung: Die alte Priorität fällt weg, ein zugleich neu gesetzter Wert bleibt.
    let is_active = |s: &str| matches!(s, "reading" | "read");
    let rank_outdated = prev_status != status && (is_active(&prev_status) || is_active(&status));
    let next_wishlist_rank = if rank_outdated && requested_rank == prev_rank { None } else { requested_rank };
    let next_due = match input.library_due_at {
        Some(explicit) => {
            let cleaned = clean(explicit);
            if let Some(ref d) = cleaned {
                if parse_date(d).is_none() {
                    return Err(AppError::bad("Die Leihfrist ist ungültig (erwartet JJJJ-MM-TT)."));
                }
            }
            cleaned
        }
        None => prev.as_ref().and_then(|p| p.library_due_at.clone()),
    };
    let next_lent_to = match input.lent_to {
        Some(explicit) => clean(explicit).map(|s| s.chars().take(120).collect::<String>()),
        None => prev.as_ref().and_then(|p| p.lent_to.clone()),
    };
    let mut next_lent_at = match input.lent_at {
        Some(explicit) => {
            let cleaned = clean(explicit);
            if let Some(ref d) = cleaned {
                if parse_date(d).is_none() {
                    return Err(AppError::bad("Das Ausleihdatum ist ungültig (erwartet JJJJ-MM-TT)."));
                }
            }
            cleaned
        }
        None => prev.as_ref().and_then(|p| p.lent_at.clone()),
    };
    if next_lent_to.is_none() {
        next_lent_at = None;
    } else if next_lent_at.is_none() {
        next_lent_at = Some(today());
    }

    let current_page = match status.as_str() {
        "read" => book_pages.or(input.current_page),
        "unread" => None,
        _ => input.current_page,
    };

    let now = now_iso();
    let insert_ownership = ownership_override.unwrap_or("none");
    let state: ReadingState = sqlx::query_as(
        "INSERT INTO reading_states (user_id, book_id, status, ownership, rating, current_page, current_chapter,
                                     started_at, finished_at, notes, is_private, wishlist_rank,
                                     library_due_at, lent_to, lent_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            status = excluded.status,
            ownership = CASE WHEN ? IS NOT NULL THEN ? ELSE reading_states.ownership END,
            rating = excluded.rating,
            current_page = excluded.current_page,
            current_chapter = COALESCE(excluded.current_chapter, reading_states.current_chapter),
            started_at = excluded.started_at, finished_at = excluded.finished_at,
            notes = excluded.notes,
            is_private = excluded.is_private,
            wishlist_rank = excluded.wishlist_rank,
            library_due_at = excluded.library_due_at,
            lent_to = excluded.lent_to,
            lent_at = excluded.lent_at,
            updated_at = excluded.updated_at
         RETURNING status, ownership, rating, current_page, current_chapter, started_at, finished_at, notes,
                   is_private, wishlist_rank, library_due_at, lent_to, lent_at, plan_target_date, plan_paused",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(&status)
    .bind(insert_ownership)
    .bind(input.rating)
    .bind(current_page)
    .bind(input.current_chapter)
    .bind(&started)
    .bind(&finished)
    .bind(clean(input.notes))
    .bind(next_private)
    .bind(next_wishlist_rank)
    .bind(&next_due)
    .bind(&next_lent_to)
    .bind(&next_lent_at)
    .bind(&now)
    .bind(ownership_override)
    .bind(ownership_override)
    .fetch_one(db)
    .await?;

    if let Some(gid) = undo_group_id {
        if state.status != prev_status {
            record_undo_entry(
                db,
                user_id,
                gid,
                book_id,
                "status",
                Some(&prev_status),
                Some(&state.status),
                &now,
            )
            .await?;
        }
        if state.status != prev_status && state.wishlist_rank != prev_rank {
            let old_r = prev_rank.map(|r| r.to_string());
            let new_r = state.wishlist_rank.map(|r| r.to_string());
            record_undo_entry(
                db,
                user_id,
                gid,
                book_id,
                "wishlist_rank",
                old_r.as_deref(),
                new_r.as_deref(),
                &now,
            )
            .await?;
        }
        if state.ownership != prev_ownership {
            record_undo_entry(
                db,
                user_id,
                gid,
                book_id,
                "ownership",
                Some(&prev_ownership),
                Some(&state.ownership),
                &now,
            )
            .await?;
        }
        if state.current_page != prev_page {
            let old_p = prev_page.map(|p| p.to_string());
            let new_p = state.current_page.map(|p| p.to_string());
            record_undo_entry(
                db,
                user_id,
                gid,
                book_id,
                "current_page",
                old_p.as_deref(),
                new_p.as_deref(),
                &now,
            )
            .await?;
        }
    }

    if state.rating != prev_rating {
        let _ = sqlx::query(
            "INSERT INTO rating_history (id, user_id, book_id, rating, changed_at) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(new_id())
        .bind(user_id)
        .bind(book_id)
        .bind(state.rating)
        .bind(&now)
        .execute(db)
        .await;
    }

    // Auto-record a reading session when transitioning into 'read'.
    if state.status == "read" && prev_status != "read" {
        let already: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM reading_sessions
             WHERE user_id = ? AND book_id = ? AND COALESCE(finished_at, '') = COALESCE(?, '')",
        )
        .bind(user_id)
        .bind(book_id)
        .bind(&state.finished_at)
        .fetch_one(db)
        .await
        .unwrap_or(0);
        if already == 0 {
            let _ = sqlx::query(
                "INSERT INTO reading_sessions (id, user_id, book_id, started_at, finished_at, rating, notes, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, NULL, ?)",
            )
            .bind(new_id())
            .bind(user_id)
            .bind(book_id)
            .bind(&state.started_at)
            .bind(&state.finished_at)
            .bind(state.rating)
            .bind(&now)
            .execute(db)
            .await;
        }
    }

    if is_owned_in_library(&state.ownership) {
        let _ = crate::shelves::remove_from_wishlist(db, user_id, book_id).await;
    }
    if matches!(state.status.as_str(), "reading" | "read") {
        let _ = crate::shelves::remove_from_up_next(db, user_id, book_id).await;
    }

    Ok(state)
}

#[derive(Debug, Deserialize, Default)]
pub struct ReadingPlanInput {
    #[serde(default, deserialize_with = "deserialize_opt_opt")]
    pub target_date: Option<Option<String>>,
    #[serde(default)]
    pub paused: Option<bool>,
}

/// Setzt, verschiebt, pausiert oder entfernt den optionalen Leseplan des Nutzers für ein Buch.
pub async fn set_reading_plan(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    input: ReadingPlanInput,
) -> AppResult<ReadingState> {
    let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound);
    }

    let prev: Option<(Option<String>, bool)> = sqlx::query_as(
        "SELECT plan_target_date, plan_paused FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?;

    let target_date_omitted = input.target_date.is_none();
    let next_target_date = match input.target_date {
        Some(explicit) => {
            let cleaned = clean(explicit);
            if let Some(ref d) = cleaned {
                if crate::util::parse_date(d).is_none() {
                    return Err(AppError::bad("Das Zieldatum ist ungültig (erwartet JJJJ-MM-TT)."));
                }
            }
            cleaned
        }
        None => prev.as_ref().and_then(|(d, _)| d.clone()),
    };

    let next_paused = if next_target_date.is_none() {
        if target_date_omitted && input.paused == Some(true) {
            return Err(AppError::bad("Für einen Leseplan ist ein Zieldatum erforderlich."));
        }
        false
    } else {
        input
            .paused
            .unwrap_or_else(|| prev.as_ref().is_some_and(|(_, p)| *p))
    };

    let now = now_iso();
    let state: ReadingState = sqlx::query_as(
        "INSERT INTO reading_states (user_id, book_id, status, plan_target_date, plan_paused, updated_at)
         VALUES (?, ?, 'unread', ?, ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            plan_target_date = excluded.plan_target_date,
            plan_paused = excluded.plan_paused,
            updated_at = excluded.updated_at
         RETURNING status, ownership, rating, current_page, current_chapter, started_at, finished_at, notes,
                   is_private, wishlist_rank, library_due_at, lent_to, lent_at, plan_target_date, plan_paused",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(&next_target_date)
    .bind(next_paused)
    .bind(&now)
    .fetch_one(db)
    .await?;

    Ok(state)
}

/// Builds a standards-compliant RFC 5545 .ics calendar reminder for a library due date.
pub fn build_due_ics(book: &BookDetail) -> AppResult<String> {
    let due_str = book
        .summary
        .library_due_at
        .as_deref()
        .ok_or_else(|| AppError::bad("Für dieses Buch ist keine Leihfrist hinterlegt."))?;
    let due = crate::util::parse_date(due_str)
        .ok_or_else(|| AppError::bad("Ungültiges Leihfrist-Datum."))?;
    let next_day = due
        .succ_opt()
        .unwrap_or(due);
    let dtstart = due.format("%Y%m%d");
    let dtend = next_day.format("%Y%m%d");
    let dtstamp = chrono::Utc::now().format("%Y%m%dT%H%M%SZ");
    let escape = |s: &str| {
        s.replace('\\', "\\\\")
            .replace(';', "\\;")
            .replace(',', "\\,")
            .replace('\n', "\\n")
    };
    let authors = if book.summary.authors.is_empty() {
        String::new()
    } else {
        format!(" ({})", book.summary.authors.join(", "))
    };
    let summary = escape(&format!("Bücherei-Rückgabe: {}{}", book.summary.title, authors));
    let desc = escape(&format!(
        "Leihfrist für {} endet am {}.",
        book.summary.title, due_str
    ));
    Ok(format!(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Bibliothek//Leihfrist//DE\r\nCALSCALE:GREGORIAN\r\nBEGIN:VEVENT\r\nUID:due-{}@bibliothek.local\r\nDTSTAMP:{dtstamp}\r\nDTSTART;VALUE=DATE:{dtstart}\r\nDTEND;VALUE=DATE:{dtend}\r\nSUMMARY:{summary}\r\nDESCRIPTION:{desc}\r\nBEGIN:VALARM\r\nTRIGGER:-P2D\r\nACTION:DISPLAY\r\nDESCRIPTION:{summary}\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
        book.summary.id
    ))
}
