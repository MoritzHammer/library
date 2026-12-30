//! Nächtliche Aufgaben. Sicherung und Aufräumen des Zwischenspeichers sind immer dabei, eigene kommen mit `job` dazu.
//!
//! Fällig ist eine Aufgabe, sobald `NIGHTLY_TIME` erreicht ist und sie heute noch nicht geklappt hat. War der Server
//! nachts aus, holt er sie nach dem Start nach. Scheitert eine, laufen die anderen trotzdem, und sie bekommt an dem
//! Tag noch zwei Versuche im Abstand von 30 Minuten.

use std::{future::Future, pin::Pin, sync::Arc, time::Duration};

use axum::{extract::State, http::StatusCode, routing::{get, post}, Json, Router};
use chrono::{Local, NaiveDateTime, NaiveTime};
use serde_json::{json, Value};
use tokio::sync::Mutex;

use crate::{backup, db, trash, AppError, AppResult, CurrentUser, Kit, TrashKind};

const MAX_ATTEMPTS: i64 = 3;
const RETRY_MINUTES: i64 = 30;
const STAMP: &str = "%Y-%m-%dT%H:%M:%S";

type Work = Arc<dyn Fn(Kit) -> Pin<Box<dyn Future<Output = anyhow::Result<()>> + Send>> + Send + Sync>;

#[derive(Clone)]
pub struct Nightly {
    kit: Kit,
    jobs: Vec<(&'static str, Work)>,
    /// Es läuft immer nur ein Durchgang.
    running: Arc<Mutex<()>>,
}

#[derive(Debug, Default, Clone, sqlx::FromRow)]
struct JobState {
    success_at: Option<String>,
    attempt_at: Option<String>,
    attempts: i64,
    error: Option<String>,
}

fn time(raw: &Option<String>) -> Option<NaiveDateTime> {
    NaiveDateTime::parse_from_str(raw.as_deref()?, STAMP).ok()
}

/// Reine Entscheidung ohne Uhr und Datenbank.
fn due(now: NaiveDateTime, at: NaiveTime, state: &JobState) -> bool {
    if now.time() < at || time(&state.success_at).is_some_and(|t| t.date() >= now.date()) {
        return false;
    }
    match time(&state.attempt_at) {
        Some(last) if last.date() == now.date() => {
            state.attempts < MAX_ATTEMPTS && now - last >= chrono::Duration::minutes(RETRY_MINUTES)
        }
        _ => true,
    }
}

impl Nightly {
    pub fn new(kit: Kit) -> Self {
        Self { kit, jobs: Vec::new(), running: Arc::default() }
            .job("Datenbank sichern", |kit| async move { backup::nightly_backup(&kit).await.map(drop) })
            .job("Zwischenspeicher aufräumen", |kit| async move {
                for sql in db::EXPIRED {
                    sqlx::query(sql).execute(&kit.db).await?;
                }
                Ok(())
            })
    }

    /// Eigene Aufgabe. Der Name steht in der Verwaltung und ist zugleich der Schlüssel für den Stand.
    pub fn job<F, Fut>(mut self, name: &'static str, work: F) -> Self
    where
        F: Fn(Kit) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = anyhow::Result<()>> + Send + 'static,
    {
        assert!(self.jobs.iter().all(|(n, _)| *n != name), "Nächtliche Aufgabe „{name}“ gibt es schon");
        self.jobs.push((name, Arc::new(move |kit| Box::pin(work(kit)))));
        self
    }

    /// Löscht nach 30 Tagen endgültig, was im Papierkorb liegt.
    pub fn trash(self, kinds: &'static [TrashKind]) -> Self {
        self.job("Papierkorb leeren", move |kit| async move { trash::purge_expired(&kit, kinds).await })
    }

    /// Für die Verwaltung: `GET /admin/jobs` und `POST /admin/jobs/run`.
    pub fn routes(&self) -> Router {
        Router::new().route("/admin/jobs", get(list)).route("/admin/jobs/run", post(run_now)).with_state(self.clone())
    }

    /// Startet die Uhr. Nur in `main` aufrufen, nicht in Tests.
    pub fn spawn(self) {
        let Some(at) = self.kit.config.nightly_time else {
            tracing::warn!("nightly jobs are off, no daily backup is made");
            return;
        };
        tokio::spawn(async move {
            let mut clock = tokio::time::interval(Duration::from_secs(60));
            clock.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            clock.tick().await; // Der erste Schlag kommt sofort, der Start soll aber schnell bleiben.
            loop {
                clock.tick().await;
                if let Err(err) = self.tick(Local::now().naive_local(), at).await {
                    tracing::error!(error = ?err, "nightly jobs could not be checked");
                }
            }
        });
    }

    /// Ein Schritt der Uhr: führt alles aus, was fällig ist. `now` ist Ortszeit.
    pub async fn tick(&self, now: NaiveDateTime, at: NaiveTime) -> AppResult<()> {
        let Ok(_running) = self.running.try_lock() else { return Ok(()) };
        for (name, work) in &self.jobs {
            if due(now, at, &self.state(name).await?) {
                self.run(name, work, now).await?;
            }
        }
        Ok(())
    }

    async fn state(&self, name: &str) -> AppResult<JobState> {
        Ok(sqlx::query_as("SELECT success_at, attempt_at, attempts, error FROM kit_jobs WHERE name = ?")
            .bind(name)
            .fetch_optional(&self.kit.db)
            .await?
            .unwrap_or_default())
    }

    async fn run(&self, name: &str, work: &Work, now: NaiveDateTime) -> AppResult<()> {
        let stamp = now.format(STAMP).to_string();
        // Der Versuch zählt schon vor dem Lauf, sonst wiederholt ein Absturz sich jede Minute.
        sqlx::query(
            "INSERT INTO kit_jobs (name, attempt_at, attempts) VALUES (?1, ?2, 1)
             ON CONFLICT(name) DO UPDATE SET
                attempts = CASE WHEN substr(attempt_at, 1, 10) = substr(?2, 1, 10) THEN attempts + 1 ELSE 1 END,
                attempt_at = ?2",
        )
        .bind(name)
        .bind(&stamp)
        .execute(&self.kit.db)
        .await?;
        // Als eigene Aufgabe, damit ein Absturz darin nicht die Uhr anhält.
        let result = tokio::spawn(work(self.kit.clone())).await.map_err(anyhow::Error::from).and_then(|r| r);
        match result {
            Ok(()) => {
                tracing::info!(job = name, "nightly job done");
                sqlx::query("UPDATE kit_jobs SET success_at = ?, error = NULL WHERE name = ?").bind(&stamp).bind(name).execute(&self.kit.db).await?;
            }
            Err(err) => {
                tracing::error!(job = name, error = ?err, "nightly job failed");
                sqlx::query("UPDATE kit_jobs SET error = ? WHERE name = ?").bind(err.to_string()).bind(name).execute(&self.kit.db).await?;
            }
        }
        Ok(())
    }
}

async fn list(State(nightly): State<Nightly>, user: CurrentUser) -> AppResult<Json<Value>> {
    nightly.kit.require_admin(&user)?;
    let mut jobs = Vec::new();
    for (name, _) in &nightly.jobs {
        let state = nightly.state(name).await?;
        jobs.push(json!({ "name": name, "success_at": state.success_at, "failed": state.error.is_some() }));
    }
    let at = nightly.kit.config.nightly_time.map(|t| t.format("%H:%M").to_string());
    Ok(Json(json!({ "time": at, "jobs": jobs })))
}

/// Alle Aufgaben sofort, unabhängig von Uhrzeit und Versuchen.
async fn run_now(State(nightly): State<Nightly>, user: CurrentUser) -> AppResult<StatusCode> {
    nightly.kit.require_admin(&user)?;
    // Läuft als eigene Aufgabe zu Ende, auch wenn die Seite geschlossen wird.
    tokio::spawn(async move {
        let Ok(_running) = nightly.running.try_lock() else {
            return Err(AppError::Conflict("Die Aufgaben laufen gerade schon.".into()));
        };
        for (name, work) in &nightly.jobs {
            nightly.run(name, work, Local::now().naive_local()).await?;
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn faellig_ist_was_heute_noch_nicht_geklappt_hat() {
        let at = NaiveTime::from_hms_opt(3, 30, 0).unwrap();
        let now = |s: &str| NaiveDateTime::parse_from_str(s, STAMP).unwrap();
        let state = |success: Option<&str>, attempt: Option<&str>, attempts| JobState {
            success_at: success.map(Into::into),
            attempt_at: attempt.map(Into::into),
            attempts,
            error: None,
        };
        let yesterday = "2026-12-26T03:30:00";
        for (clock, st, want) in [
            ("2026-12-27T03:29:00", state(None, None, 0), false),
            ("2026-12-27T03:30:00", state(None, None, 0), true),
            // Server war nachts aus: wird am Tag nachgeholt.
            ("2026-12-27T14:00:00", state(Some(yesterday), Some(yesterday), 1), true),
            ("2026-12-27T14:00:00", state(Some("2026-12-27T03:30:00"), Some("2026-12-27T03:30:00"), 1), false),
            // Gescheitert: 30 Minuten Abstand, höchstens drei Versuche, am nächsten Tag wieder.
            ("2026-12-27T03:59:00", state(Some(yesterday), Some("2026-12-27T03:30:00"), 1), false),
            ("2026-12-27T04:00:00", state(Some(yesterday), Some("2026-12-27T03:30:00"), 1), true),
            ("2026-12-27T20:00:00", state(Some(yesterday), Some("2026-12-27T04:30:00"), 3), false),
            ("2026-12-28T03:30:00", state(Some(yesterday), Some("2026-12-27T04:30:00"), 3), true),
        ] {
            assert_eq!(due(now(clock), at, &st), want, "{clock} {st:?}");
        }
    }
}
