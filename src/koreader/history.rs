use serde::Serialize;
use crate::{error::AppResult, util::today};

// ─── PAKET 6: MULTI-DEVICE HISTORY, AUTO READING SESSIONS & LAST ACTIVE DEVICE ───

#[derive(Debug, Clone, Serialize)]
pub struct DeviceMilestone {
    pub device: String,
    pub percentage: f64,
    pub timestamp: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct AutoReadingSession {
    pub date: String,
    pub start_time: String,
    pub end_time: String,
    pub duration_minutes: i64,
    pub start_pct: f64,
    pub end_pct: f64,
    pub pages_delta: i64,
    pub device: String,
}

#[derive(Debug, Serialize)]
pub struct BookSyncHistory {
    pub last_device: Option<String>,
    pub last_synced_at: Option<i64>,
    pub last_percentage: Option<f64>,
    pub total_sessions: usize,
    pub device_milestones: Vec<DeviceMilestone>,
    pub sessions: Vec<AutoReadingSession>,
}

#[derive(sqlx::FromRow, Clone)]
pub(super) struct SyncHistEvent {
    pub(super) percentage: f64,
    pub(super) page_estimate: Option<i64>,
    pub(super) device: String,
    pub(super) timestamp: i64,
}

pub async fn get_book_sync_history(
    db: &sqlx::SqlitePool,
    user_id: i64,
    book_id: &str,
) -> AppResult<BookSyncHistory> {
    let page_count: Option<i64> = sqlx::query_scalar("SELECT page_count FROM books WHERE id = ?")
        .bind(book_id)
        .fetch_optional(db)
        .await?
        .flatten();

    let events: Vec<SyncHistEvent> = sqlx::query_as(
        "SELECT percentage, page_estimate, device, timestamp
         FROM koreader_sync_history
         WHERE user_id = ?
           AND (book_id = ? OR document IN (SELECT h.koreader_hash FROM book_file_hashes h JOIN book_files f ON f.id = h.book_file_id WHERE f.book_id = ?))
         ORDER BY timestamp ASC
         LIMIT 500",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(book_id)
    .fetch_all(db)
    .await?;

    // Fallback to latest koreader_sync row if history table is empty (older syncs before migration 0011)
    let fallback: Option<(f64, String, i64)> = if events.is_empty() {
        sqlx::query_as(
            "SELECT ks.percentage, ks.device, ks.timestamp
             FROM koreader_sync ks
             JOIN book_file_hashes bfh ON bfh.koreader_hash = ks.document JOIN book_files bf ON bf.id = bfh.book_file_id
             WHERE ks.user_id = ? AND bf.book_id = ?
             ORDER BY ks.timestamp DESC LIMIT 1",
        )
        .bind(user_id)
        .bind(book_id)
        .fetch_optional(db)
        .await?
    } else {
        None
    };

    Ok(summarize_sync_events(&events, fallback, page_count))
}

pub(super) fn summarize_sync_events(
    events: &[SyncHistEvent],
    fallback: Option<(f64, String, i64)>,
    page_count: Option<i64>,
) -> BookSyncHistory {
    if events.is_empty() {
        if let Some((pct, dev, ts)) = fallback {
            let label = if dev.trim().is_empty() { "KOReader".to_string() } else { dev };
            return BookSyncHistory {
                last_device: Some(label.clone()),
                last_synced_at: Some(ts),
                last_percentage: Some((pct * 1000.0).round() / 10.0),
                total_sessions: 0,
                device_milestones: vec![DeviceMilestone {
                    device: label,
                    percentage: (pct * 1000.0).round() / 10.0,
                    timestamp: ts,
                }],
                sessions: Vec::new(),
            };
        }
        return BookSyncHistory {
            last_device: None,
            last_synced_at: None,
            last_percentage: None,
            total_sessions: 0,
            device_milestones: Vec::new(),
            sessions: Vec::new(),
        };
    }

    let last = events.last().unwrap();
    let norm_dev = |d: &str| {
        let t = d.trim();
        if t.is_empty() { "KOReader".to_string() } else { t.to_string() }
    };

    // Device milestones: record each device switch or final state
    let mut milestones: Vec<DeviceMilestone> = Vec::new();
    for ev in events {
        let d = norm_dev(&ev.device);
        let pct100 = (ev.percentage * 1000.0).round() / 10.0;
        if let Some(prev) = milestones.last_mut() {
            if prev.device.eq_ignore_ascii_case(&d) {
                prev.percentage = pct100;
                prev.timestamp = ev.timestamp;
                continue;
            }
        }
        milestones.push(DeviceMilestone {
            device: d,
            percentage: pct100,
            timestamp: ev.timestamp,
        });
    }
    if milestones.len() > 10 {
        let start = milestones.len() - 10;
        milestones = milestones.split_off(start);
    }

    // Group events into Reading Sessions (gap <= 45 minutes on same device)
    const MAX_GAP_SECS: i64 = 45 * 60;
    let mut groups: Vec<Vec<&SyncHistEvent>> = Vec::new();
    for ev in events {
        let can_join = groups.last().and_then(|g| g.last()).is_some_and(|prev| {
            ev.timestamp >= prev.timestamp
                && (ev.timestamp - prev.timestamp) <= MAX_GAP_SECS
                && norm_dev(&ev.device).eq_ignore_ascii_case(&norm_dev(&prev.device))
        });
        if can_join {
            groups.last_mut().unwrap().push(ev);
        } else {
            groups.push(vec![ev]);
        }
    }

    let mut sessions: Vec<AutoReadingSession> = Vec::new();
    for g in groups {
        let first = g.first().unwrap();
        let last_ev = g.last().unwrap();
        let dur_mins = ((last_ev.timestamp - first.timestamp).max(60) as f64 / 60.0).round() as i64;
        let start_pct = (first.percentage * 1000.0).round() / 10.0;
        let end_pct = (last_ev.percentage * 1000.0).round() / 10.0;
        let pages_delta = match (first.page_estimate, last_ev.page_estimate) {
            (Some(a), Some(b)) if b > a => b - a,
            _ => page_count
                .map(|p| (((last_ev.percentage - first.percentage).max(0.0)) * p as f64).round() as i64)
                .unwrap_or(0),
        };
        // Only count as a real session if there were >=2 events or meaningful progress
        if g.len() < 2 && pages_delta == 0 {
            continue;
        }
        let dt_start = chrono::DateTime::from_timestamp(first.timestamp, 0)
            .map(|d| d.with_timezone(&chrono::Local));
        let dt_end = chrono::DateTime::from_timestamp(last_ev.timestamp, 0)
            .map(|d| d.with_timezone(&chrono::Local));
        let (date, start_time, end_time) = match (dt_start, dt_end) {
            (Some(s), Some(e)) => (
                s.format("%Y-%m-%d").to_string(),
                s.format("%H:%M").to_string(),
                e.format("%H:%M").to_string(),
            ),
            _ => (today(), "00:00".into(), "00:00".into()),
        };
        sessions.push(AutoReadingSession {
            date,
            start_time,
            end_time,
            duration_minutes: dur_mins,
            start_pct,
            end_pct,
            pages_delta,
            device: norm_dev(&first.device),
        });
    }
    sessions.reverse(); // newest first
    let total_sessions = sessions.len();
    sessions.truncate(20);

    BookSyncHistory {
        last_device: Some(norm_dev(&last.device)),
        last_synced_at: Some(last.timestamp),
        last_percentage: Some((last.percentage * 1000.0).round() / 10.0),
        total_sessions,
        device_milestones: milestones,
        sessions,
    }
}

