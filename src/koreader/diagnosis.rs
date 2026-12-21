use serde::Serialize;
use crate::{error::{AppError, AppResult}, state::AppState, util::{now_iso, today}};

// ─── T25 & T28: SYNC-DIAGNOSE & EXPLIZITE KONFLIKTAUFLOESUNG ───

#[derive(Debug, Clone, Serialize)]
pub struct SyncReadingState {
    pub status: String,
    pub current_page: Option<i64>,
    pub current_chapter: Option<i64>,
    pub updated_at: Option<String>,
    pub last_device: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SyncDiagnosisEntry {
    pub device: String,
    pub percentage: f64,
    pub progress: Option<String>,
    pub timestamp: i64,
    pub source: String,
    pub confirmed: bool,
    pub page_estimate: Option<i64>,
    pub chapter_estimate: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SyncDiagnosis {
    pub book_id: String,
    pub page_count: Option<i64>,
    pub total_chapters: Option<usize>,
    pub has_conflict: bool,
    pub reading_state: SyncReadingState,
    pub entries: Vec<SyncDiagnosisEntry>,
}

fn norm_sync_device(raw: &str) -> String {
    let t = raw.trim();
    if t.is_empty() {
        "KOReader".to_string()
    } else {
        t.to_string()
    }
}

pub(super) fn pct_to_page(pct: f64, page_count: Option<i64>) -> Option<i64> {
    page_count
        .filter(|&p| p > 0)
        .map(|p| (pct.clamp(0.0, 1.0) * p as f64).round().clamp(0.0, p as f64) as i64)
}

pub(super) fn pct_to_chapter(pct: f64, total_chapters: Option<usize>) -> Option<i64> {
    total_chapters
        .filter(|&n| n > 0)
        .map(|n| ((pct.clamp(0.0, 1.0) * n as f64).floor() as i64).clamp(0, n as i64 - 1))
}

async fn load_epub_chapter_count(state: &AppState, book_id: &str) -> AppResult<Option<usize>> {
    let rel: Option<String> = sqlx::query_scalar(
        "SELECT file_path FROM book_files
         WHERE book_id = ? AND format = 'epub'
         ORDER BY uploaded_at ASC LIMIT 1",
    )
    .bind(book_id)
    .fetch_optional(&state.db)
    .await?;
    let Some(rel_path) = rel else {
        return Ok(None);
    };
    let full = state.config.books_dir().join(rel_path);
    if !full.exists() {
        return Ok(None);
    }
    let count = tokio::task::spawn_blocking(move || crate::reader::epub_chapter_count(&full))
        .await
        .ok()
        .and_then(|r| r.ok())
        .filter(|&n| n > 0);
    Ok(count)
}

pub async fn get_sync_diagnosis(
    state: &AppState,
    user_id: i64,
    book_id: &str,
) -> AppResult<SyncDiagnosis> {
    let book_page_row: Option<(Option<i64>,)> =
        sqlx::query_as("SELECT page_count FROM books WHERE id = ?")
            .bind(book_id)
            .fetch_optional(&state.db)
            .await?;
    let Some((page_count,)) = book_page_row else {
        return Err(AppError::NotFound);
    };

    let total_chapters = load_epub_chapter_count(state, book_id).await?;

    let rs_row: Option<(String, Option<i64>, Option<i64>, String)> = sqlx::query_as(
        "SELECT status, current_page, current_chapter, updated_at
         FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(&state.db)
    .await?;

    let (status, current_page, current_chapter, updated_at) = match rs_row {
        Some((s, p, c, u)) => (s, p, c, Some(u)),
        None => ("unread".to_string(), None, None, None),
    };

    let progress_rows: Vec<(String, f64, String, i64)> = sqlx::query_as(
        "SELECT ks.progress, ks.percentage, ks.device, ks.timestamp
         FROM koreader_sync ks
         JOIN book_file_hashes bfh ON bfh.koreader_hash = ks.document JOIN book_files bf ON bf.id = bfh.book_file_id
         WHERE ks.user_id = ? AND bf.book_id = ?
         ORDER BY ks.timestamp DESC",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_all(&state.db)
    .await?;

    let history_rows: Vec<(f64, Option<i64>, String, i64)> = sqlx::query_as(
        "SELECT percentage, page_estimate, device, timestamp
         FROM koreader_sync_history
         WHERE user_id = ?
           AND (book_id = ? OR document IN (
               SELECT h.koreader_hash FROM book_file_hashes h JOIN book_files f ON f.id = h.book_file_id WHERE f.book_id = ?
           ))
         ORDER BY timestamp DESC, created_at DESC
         LIMIT 100",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(book_id)
    .fetch_all(&state.db)
    .await?;

    let latest_hist_dev = history_rows.first().map(|(_, _, d, ts)| (*ts, norm_sync_device(d)));
    let latest_prog_dev = progress_rows.first().map(|(_, _, d, ts)| (*ts, norm_sync_device(d)));
    let last_device = match (latest_hist_dev, latest_prog_dev) {
        (Some((th, dh)), Some((tp, dp))) => Some(if tp > th { dp } else { dh }),
        (Some((_, dh)), None) => Some(dh),
        (None, Some((_, dp))) => Some(dp),
        (None, None) => None,
    };

    let reading_state = SyncReadingState {
        status,
        current_page,
        current_chapter,
        updated_at,
        last_device,
    };

    let rs_updated_ts = reading_state
        .updated_at
        .as_deref()
        .and_then(|u| chrono::DateTime::parse_from_rfc3339(u.trim()).ok())
        .map(|dt| dt.timestamp());

    let check_confirmed = |page_est: Option<i64>, ch_est: Option<i64>, ts: i64, source: &str| -> bool {
        if reading_state.updated_at.is_none() {
            return false;
        }
        if let (Some(rs_p), Some(ep)) = (reading_state.current_page, page_est) {
            return (rs_p - ep).abs() <= 1;
        }
        if let (Some(rs_c), Some(ec)) = (reading_state.current_chapter, ch_est) {
            return rs_c == ec;
        }
        if source == "kosync_progress" && reading_state.status != "unread" {
            return rs_updated_ts.is_some_and(|u| u <= ts + 5);
        }
        false
    };

    let mut entries: Vec<SyncDiagnosisEntry> = Vec::new();
    for (progress, percentage, device, timestamp) in progress_rows {
        let pct = percentage.clamp(0.0, 1.0);
        let page_est = pct_to_page(pct, page_count);
        let ch_est = pct_to_chapter(pct, total_chapters);
        let confirmed = check_confirmed(page_est, ch_est, timestamp, "kosync_progress");
        entries.push(SyncDiagnosisEntry {
            device: norm_sync_device(&device),
            percentage: pct,
            progress: Some(progress),
            timestamp,
            source: "kosync_progress".to_string(),
            confirmed,
            page_estimate: page_est,
            chapter_estimate: ch_est,
        });
    }

    for (percentage, raw_page_est, device, timestamp) in history_rows {
        let pct = percentage.clamp(0.0, 1.0);
        let page_est = raw_page_est.or_else(|| pct_to_page(pct, page_count));
        let ch_est = pct_to_chapter(pct, total_chapters);
        let confirmed = check_confirmed(page_est, ch_est, timestamp, "kosync_history");
        entries.push(SyncDiagnosisEntry {
            device: norm_sync_device(&device),
            percentage: pct,
            progress: None,
            timestamp,
            source: "kosync_history".to_string(),
            confirmed,
            page_estimate: page_est,
            chapter_estimate: ch_est,
        });
    }

    entries.sort_by(|a, b| {
        b.timestamp
            .cmp(&a.timestamp)
            .then_with(|| (b.source == "kosync_progress").cmp(&(a.source == "kosync_progress")))
    });

    let prog_unconfirmed = entries
        .iter()
        .any(|e| e.source == "kosync_progress" && !e.confirmed);
    let latest_prog_ts = entries
        .iter()
        .filter(|e| e.source == "kosync_progress")
        .map(|e| e.timestamp)
        .max();
    let latest_hist_unconfirmed = entries
        .iter()
        .find(|e| e.source == "kosync_history")
        .is_some_and(|e| !e.confirmed && latest_prog_ts.is_none_or(|pt| e.timestamp > pt));
    let has_conflict = prog_unconfirmed || latest_hist_unconfirmed;

    Ok(SyncDiagnosis {
        book_id: book_id.to_string(),
        page_count,
        total_chapters,
        has_conflict,
        reading_state,
        entries,
    })
}

pub async fn resolve_sync_conflict(
    state: &AppState,
    user_id: i64,
    book_id: &str,
    target_source: &str,
    percentage: Option<f64>,
    current_page: Option<i64>,
    current_chapter: Option<i64>,
) -> AppResult<SyncDiagnosis> {
    let book_row: Option<(Option<i64>,)> =
        sqlx::query_as("SELECT page_count FROM books WHERE id = ?")
            .bind(book_id)
            .fetch_optional(&state.db)
            .await?;
    let Some((page_count,)) = book_row else {
        return Err(AppError::NotFound);
    };

    let source = target_source.trim().to_ascii_lowercase();
    if source.is_empty() {
        return Err(AppError::bad("Zielquelle für die Konfliktauflösung fehlt."));
    }
    if let Some(p) = current_page {
        if !(0..=100_000).contains(&p) {
            return Err(AppError::bad("Die aktuelle Seitenzahl ist ungültig."));
        }
    }
    if let Some(c) = current_chapter {
        if c < 0 {
            return Err(AppError::bad("Die Kapitelangabe ist ungültig."));
        }
    }

    let mut pct_opt = match percentage {
        Some(p) => {
            if !p.is_finite() || p < 0.0 {
                return Err(AppError::bad("Der Fortschrittswert ist ungültig."));
            }
            Some(if p > 1.0 {
                (p / 100.0).clamp(0.0, 1.0)
            } else {
                p.clamp(0.0, 1.0)
            })
        }
        None => None,
    };

    let total_chapters = load_epub_chapter_count(state, book_id).await?;

    let mut page_opt = current_page;
    let mut chapter_opt = current_chapter;

    if pct_opt.is_none() && page_opt.is_none() && chapter_opt.is_none() {
        match source.as_str() {
            "kosync_progress" => {
                let p: Option<f64> = sqlx::query_scalar(
                    "SELECT ks.percentage
                     FROM koreader_sync ks
                     JOIN book_file_hashes bfh ON bfh.koreader_hash = ks.document JOIN book_files bf ON bf.id = bfh.book_file_id
                     WHERE ks.user_id = ? AND bf.book_id = ?
                     ORDER BY ks.timestamp DESC LIMIT 1",
                )
                .bind(user_id)
                .bind(book_id)
                .fetch_optional(&state.db)
                .await?;
                pct_opt = p.map(|v| v.clamp(0.0, 1.0));
            }
            "kosync_history" => {
                let row: Option<(f64, Option<i64>)> = sqlx::query_as(
                    "SELECT percentage, page_estimate
                     FROM koreader_sync_history
                     WHERE user_id = ?
                       AND (book_id = ? OR document IN (
                           SELECT h.koreader_hash FROM book_file_hashes h JOIN book_files f ON f.id = h.book_file_id WHERE f.book_id = ?
                       ))
                     ORDER BY timestamp DESC, created_at DESC LIMIT 1",
                )
                .bind(user_id)
                .bind(book_id)
                .bind(book_id)
                .fetch_optional(&state.db)
                .await?;
                if let Some((p, est)) = row {
                    pct_opt = Some(p.clamp(0.0, 1.0));
                    page_opt = est;
                }
            }
            "reading_state" | "reader" | "manual" => {
                let row: Option<(Option<i64>, Option<i64>)> = sqlx::query_as(
                    "SELECT current_page, current_chapter
                     FROM reading_states WHERE user_id = ? AND book_id = ?",
                )
                .bind(user_id)
                .bind(book_id)
                .fetch_optional(&state.db)
                .await?;
                if let Some((pg, ch)) = row {
                    page_opt = pg;
                    chapter_opt = ch;
                }
            }
            _ => {}
        }
    }

    let resolved_pct = pct_opt
        .or_else(|| {
            chapter_opt.and_then(|ch| {
                total_chapters
                    .filter(|&n| n > 0)
                    .map(|n| ((ch + 1) as f64 / n as f64).clamp(0.0, 1.0))
            })
        })
        .or_else(|| {
            page_opt.and_then(|pg| {
                page_count
                    .filter(|&pc| pc > 0)
                    .map(|pc| (pg as f64 / pc as f64).clamp(0.0, 1.0))
            })
        });

    let resolved_page = page_opt
        .or_else(|| resolved_pct.and_then(|p| pct_to_page(p, page_count)));

    let resolved_chapter = chapter_opt
        .map(|ch| match total_chapters {
            Some(n) if n > 0 => ch.clamp(0, n as i64 - 1),
            _ => ch,
        })
        .or_else(|| resolved_pct.and_then(|p| pct_to_chapter(p, total_chapters)));

    if resolved_pct.is_none() && resolved_page.is_none() && resolved_chapter.is_none() {
        return Err(AppError::bad("Keine gültige Leseposition angegeben."));
    }

    let existing_rs: Option<(String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT status, started_at, finished_at FROM reading_states WHERE user_id = ? AND book_id = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(&state.db)
    .await?;

    let (existing_status, existing_started, existing_finished) = existing_rs
        .map(|(s, st, fi)| (Some(s), st, fi))
        .unwrap_or((None, None, None));

    let is_finished = resolved_pct.is_some_and(|p| p >= 0.98)
        || matches!((resolved_page, page_count), (Some(pg), Some(pc)) if pc > 0 && pg >= pc);
    let next_status = if is_finished {
        "read".to_string()
    } else if existing_status.as_deref() == Some("read")
        || existing_status.as_deref() == Some("unread")
        || existing_status.is_none()
    {
        "reading".to_string()
    } else {
        existing_status.unwrap_or_else(|| "reading".to_string())
    };

    let today_str = today();
    let started_at = existing_started.or_else(|| Some(today_str.clone()));
    let finished_at = if next_status == "read" {
        existing_finished.or_else(|| Some(today_str))
    } else {
        None
    };
    let now = now_iso();

    sqlx::query(
        "INSERT INTO reading_states (user_id, book_id, status, current_page, current_chapter, started_at, finished_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, book_id) DO UPDATE SET
            status = excluded.status,
            current_page = COALESCE(excluded.current_page, reading_states.current_page),
            current_chapter = COALESCE(excluded.current_chapter, reading_states.current_chapter),
            started_at = COALESCE(reading_states.started_at, excluded.started_at),
            finished_at = excluded.finished_at,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(&next_status)
    .bind(resolved_page)
    .bind(resolved_chapter)
    .bind(&started_at)
    .bind(&finished_at)
    .bind(&now)
    .execute(&state.db)
    .await?;

    if matches!(next_status.as_str(), "reading" | "read") {
        let _ = crate::shelves::remove_from_up_next(&state.db, user_id, book_id).await;
    }

    // When explicitly resolving to a non-kosync_progress source (e.g. reader/manual/kosync_history),
    // also align existing koreader_sync rows so subsequent diagnostics stay consistent.
    // Existing koreader_sync_history is never modified or deleted.
    if source != "kosync_progress" {
        if let Some(pct) = resolved_pct {
            let ts = chrono::Utc::now().timestamp();
            let _ = sqlx::query(
                "UPDATE koreader_sync
                 SET percentage = ?,
                     timestamp = ?,
                     progress = CASE WHEN ABS(percentage - ?) > 0.001 THEN '' ELSE progress END
                 WHERE user_id = ?
                   AND document IN (
                       SELECT h.koreader_hash FROM book_file_hashes h JOIN book_files f ON f.id = h.book_file_id
                       WHERE f.book_id = ?
                   )",
            )
            .bind(pct)
            .bind(ts)
            .bind(pct)
            .bind(user_id)
            .bind(book_id)
            .execute(&state.db)
            .await;
        }
    }

    get_sync_diagnosis(state, user_id, book_id).await
}

