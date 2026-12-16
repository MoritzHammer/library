use std::time::Duration;

use chrono::{NaiveDate, NaiveDateTime, Timelike};
use sqlx::SqlitePool;

use crate::{
    error::AppResult,
    state::AppState,
};

use super::*;

fn minutes_since_midnight(hhmm: &str) -> Option<i32> {
    let (h, m) = hhmm.split_once(':')?;
    let hh: i32 = h.parse().ok()?;
    let mm: i32 = m.parse().ok()?;
    if (0..=23).contains(&hh) && (0..=59).contains(&mm) {
        Some(hh * 60 + mm)
    } else {
        None
    }
}

// ─── SCHEDULER (T03) ───
//
// Regeln:
// - Fällig, sobald die lokale Uhrzeit die Zielzeit erreicht hat und für den
//   heutigen Tag noch kein erfolgreicher Lauf gespeichert ist. Es gibt kein
//   Zeitfenster: Ein Neustart nach der Zielzeit holt den Lauf nach.
//   Mehrere verpasste Tage werden zu einem Lauf zusammengefasst.
// - Versuch, Erfolg und Fehler werden getrennt gespeichert. Erst ein Lauf ohne
//   Wartungsfehler setzt das Erfolgsdatum.
// - Höchstens NIGHTLY_MAX_ATTEMPTS Versuche pro Tag mit NIGHTLY_RETRY_MINUTES
//   Abstand. Ein belegter Queue-Lock zählt nicht als Versuch.

pub const NIGHTLY_MAX_ATTEMPTS: u32 = 3;

pub const NIGHTLY_RETRY_MINUTES: i64 = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SchedulerDecision {
    Disabled,
    NotYetDue,
    AlreadyDone,
    RetryLater,
    GiveUpToday,
    Busy,
    Run,
}

/// Reine Entscheidungsfunktion, unabhängig von Uhr und Datenbank testbar.
pub fn scheduler_decision(now: NaiveDateTime, schedule: &str, st: &SchedulerState) -> SchedulerDecision {
    if schedule.trim().eq_ignore_ascii_case("off") {
        return SchedulerDecision::Disabled;
    }
    let Some(target_min) = minutes_since_midnight(schedule.trim()) else {
        return SchedulerDecision::Disabled;
    };
    let today = now.date();
    if st.last_success_date.is_some_and(|d| d >= today) {
        return SchedulerDecision::AlreadyDone;
    }
    let now_min = (now.hour() * 60 + now.minute()) as i32;
    if now_min < target_min {
        return SchedulerDecision::NotYetDue;
    }
    let attempts = if st.attempts_date == Some(today) { st.attempts } else { 0 };
    if attempts >= NIGHTLY_MAX_ATTEMPTS {
        return SchedulerDecision::GiveUpToday;
    }
    if attempts > 0 {
        if let Some(last) = st.last_attempt_at {
            if now.signed_duration_since(last) < chrono::Duration::minutes(NIGHTLY_RETRY_MINUTES) {
                return SchedulerDecision::RetryLater;
            }
        }
    }
    SchedulerDecision::Run
}

async fn record_attempt(db: &SqlitePool, now: NaiveDateTime) -> AppResult<()> {
    let st = load_scheduler_state(db).await;
    let today = now.date();
    let attempts = if st.attempts_date == Some(today) { st.attempts + 1 } else { 1 };
    set_setting(db, "nightly_attempts", &format!("{}:{attempts}", today.format("%Y-%m-%d"))).await?;
    set_setting(db, "nightly_last_attempt_at", &now.format(LOCAL_TS_FMT).to_string()).await?;
    Ok(())
}

async fn record_success(db: &SqlitePool, day: NaiveDate) -> AppResult<()> {
    set_setting(db, "nightly_last_run_date", &day.format("%Y-%m-%d").to_string()).await?;
    set_setting(db, "nightly_last_error", "").await?;
    Ok(())
}

async fn record_failure(db: &SqlitePool, msg: &str) -> AppResult<()> {
    set_setting(db, "nightly_last_error", msg).await
}

/// Ein Scheduler-Schritt. `now` ist die lokale Zeit; in Tests frei wählbar.
pub async fn scheduler_tick(state: &AppState, now: NaiveDateTime) -> SchedulerDecision {
    let settings = load_settings(&state.db).await;
    let st = load_scheduler_state(&state.db).await;
    let decision = scheduler_decision(now, &settings.nightly_job_time, &st);
    if decision != SchedulerDecision::Run {
        return decision;
    }
    // Lock vor dem Zählen holen: ein laufender manueller Lauf verbraucht keinen Versuch.
    let Some(guard) = RunGuard::acquire() else {
        return SchedulerDecision::Busy;
    };
    if let Err(err) = record_attempt(&state.db, now).await {
        tracing::warn!(error = %err, "could not record nightly attempt");
        return SchedulerDecision::RetryLater;
    }
    match run_cycle_locked(state, true, guard).await {
        Ok(report) => match report.maintenance_error {
            None => {
                if let Err(err) = record_success(&state.db, now.date()).await {
                    tracing::warn!(error = %err, "could not record nightly success");
                }
            }
            Some(msg) => {
                tracing::warn!(error = %msg, "nightly maintenance failed, will retry");
                let _ = record_failure(&state.db, &msg).await;
            }
        },
        Err(err) => {
            tracing::warn!(error = %err, "scheduled nightly cycle failed, will retry");
            let _ = record_failure(&state.db, &err.to_string()).await;
        }
    }
    SchedulerDecision::Run
}

/// Spawns a lightweight 1-minute scheduler loop. See the rules above.
pub fn spawn_scheduler(state: AppState) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(60));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // Skip the immediate startup tick so boot stays instant.
        interval.tick().await;
        let mut cover_day: Option<chrono::NaiveDate> = None;
        loop {
            interval.tick().await;
            let now = chrono::Local::now().naive_local();
            // Bestenlisten-Cover: beim Start (erster Tick) und danach einmal pro Tag, im Hintergrund.
            if cover_day != Some(now.date()) {
                cover_day = Some(now.date());
                let cover_state = state.clone();
                tokio::spawn(async move { crate::booklists::run_cover_pass(&cover_state).await });
            }
            let decision = scheduler_tick(&state, now).await;
            if matches!(decision, SchedulerDecision::GiveUpToday) {
                tracing::debug!("nightly cycle gave up for today after max attempts");
            }
        }
    });
}
