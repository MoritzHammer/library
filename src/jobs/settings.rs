use chrono::{NaiveDate, NaiveDateTime};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::{
    error::{AppError, AppResult},
    util::now_iso,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NightlySettings {
    pub nightly_job_time: String,
    pub public_drops_ttl_days: i64,
    pub backup_keep_days: i64,
    /// Datum des letzten erfolgreichen Tageslaufs (lokal, YYYY-MM-DD).
    pub last_run_date: Option<String>,
    pub last_run_summary: Option<String>,
    /// Letzter Startversuch des Tageslaufs (lokal, YYYY-MM-DDTHH:MM:SS).
    pub last_attempt_at: Option<String>,
    /// Fehler des letzten Versuchs; leer nach Erfolg.
    pub last_error: Option<String>,
    /// Versuche am Tag des letzten Versuchs.
    pub attempts_today: u32,
}

#[derive(Debug, Deserialize)]
pub struct UpdateNightlySettingsBody {
    pub nightly_job_time: Option<String>,
    pub public_drops_ttl_days: Option<i64>,
    pub backup_keep_days: Option<i64>,
}

// ─── SETTINGS ───

pub async fn get_setting(db: &SqlitePool, key: &str) -> Option<String> {
    sqlx::query_scalar::<_, String>("SELECT value FROM app_settings WHERE key = ?")
        .bind(key)
        .fetch_optional(db)
        .await
        .ok()
        .flatten()
}

pub async fn set_setting(db: &SqlitePool, key: &str, value: &str) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(key)
    .bind(value)
    .bind(now_iso())
    .execute(db)
    .await?;
    Ok(())
}

pub fn validate_hhmm(raw: &str) -> AppResult<String> {
    let t = raw.trim();
    if t.eq_ignore_ascii_case("off") || t.is_empty() {
        return Ok("off".into());
    }
    let parts: Vec<&str> = t.split(':').collect();
    if parts.len() != 2 {
        return Err(AppError::bad("Uhrzeit muss im Format HH:MM (z. B. 03:00) oder 'off' sein."));
    }
    let hh: u32 = parts[0]
        .parse()
        .map_err(|_| AppError::bad("Ungültige Stunde in der Uhrzeit."))?;
    let mm: u32 = parts[1]
        .parse()
        .map_err(|_| AppError::bad("Ungültige Minute in der Uhrzeit."))?;
    if hh > 23 || mm > 59 {
        return Err(AppError::bad("Uhrzeit muss zwischen 00:00 und 23:59 liegen."));
    }
    Ok(format!("{hh:02}:{mm:02}"))
}

pub async fn load_settings(db: &SqlitePool) -> NightlySettings {
    let nightly_job_time = get_setting(db, "nightly_job_time")
        .await
        .unwrap_or_else(|| "03:00".into());
    let public_drops_ttl_days = get_setting(db, "public_drops_ttl_days")
        .await
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(7)
        .clamp(0, 365);
    let backup_keep_days = get_setting(db, "backup_keep_days")
        .await
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(7)
        .clamp(0, 90);
    let last_run_date = get_setting(db, "nightly_last_run_date").await;
    let last_run_summary = get_setting(db, "nightly_last_run_summary").await;
    let sched = load_scheduler_state(db).await;
    let last_error = get_setting(db, "nightly_last_error").await.filter(|v| !v.is_empty());
    NightlySettings {
        nightly_job_time,
        public_drops_ttl_days,
        backup_keep_days,
        last_run_date,
        last_run_summary,
        last_attempt_at: sched.last_attempt_at.map(|t| t.format(LOCAL_TS_FMT).to_string()),
        last_error,
        attempts_today: sched.attempts,
    }
}

pub async fn save_settings(db: &SqlitePool, body: UpdateNightlySettingsBody) -> AppResult<NightlySettings> {
    if let Some(t) = body.nightly_job_time {
        let valid = validate_hhmm(&t)?;
        set_setting(db, "nightly_job_time", &valid).await?;
    }
    if let Some(ttl) = body.public_drops_ttl_days {
        if !(0..=365).contains(&ttl) {
            return Err(AppError::bad("Ablaufzeit für die Ablage muss zwischen 0 und 365 Tagen liegen."));
        }
        set_setting(db, "public_drops_ttl_days", &ttl.to_string()).await?;
    }
    if let Some(keep) = body.backup_keep_days {
        if !(0..=90).contains(&keep) {
            return Err(AppError::bad("Backup-Aufbewahrung muss zwischen 0 und 90 Tagen liegen."));
        }
        set_setting(db, "backup_keep_days", &keep.to_string()).await?;
    }
    Ok(load_settings(db).await)
}

pub(super) const LOCAL_TS_FMT: &str = "%Y-%m-%dT%H:%M:%S";

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SchedulerState {
    pub last_success_date: Option<NaiveDate>,
    pub attempts_date: Option<NaiveDate>,
    pub attempts: u32,
    pub last_attempt_at: Option<NaiveDateTime>,
}

pub async fn load_scheduler_state(db: &SqlitePool) -> SchedulerState {
    let last_success_date = get_setting(db, "nightly_last_run_date")
        .await
        .and_then(|v| NaiveDate::parse_from_str(v.trim(), "%Y-%m-%d").ok());
    let last_attempt_at = get_setting(db, "nightly_last_attempt_at")
        .await
        .and_then(|v| NaiveDateTime::parse_from_str(v.trim(), LOCAL_TS_FMT).ok());
    let (attempts_date, attempts) = get_setting(db, "nightly_attempts")
        .await
        .and_then(|v| {
            let (d, n) = v.split_once(':')?;
            Some((NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()?, n.parse::<u32>().ok()?))
        })
        .map(|(d, n)| (Some(d), n))
        .unwrap_or((None, 0));
    SchedulerState {
        last_success_date,
        attempts_date,
        attempts,
        last_attempt_at,
    }
}
