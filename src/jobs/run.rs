use std::time::Duration;

use sqlx::SqlitePool;

use crate::{
    error::{AppError, AppResult},
    ingest,
    state::AppState,
    util::now_iso,
};

use super::*;

async fn finish_job(db: &SqlitePool, id: &str, status: &str, msg: &str) {
    let now = now_iso();
    let _ = sqlx::query(
        "UPDATE nightly_jobs SET status = ?, result_message = ?, updated_at = ?, completed_at = ? WHERE id = ?",
    )
    .bind(status)
    .bind(msg)
    .bind(&now)
    .bind(&now)
    .bind(id)
    .execute(db)
    .await;
}

pub(super) async fn run_single_job(state: &AppState, job: &NightlyJob) -> Result<String, (&'static str, String)> {
    let uid = match job.user_id {
        Some(id) => id,
        None => sqlx::query_scalar::<_, i64>("SELECT id FROM users ORDER BY id ASC LIMIT 1")
            .fetch_optional(&state.db)
            .await
            .ok()
            .flatten()
            .unwrap_or(1),
    };

    match job.kind.as_str() {
        "epub_to_mobi_drop" => {
            let Some(ref bid) = job.book_id else {
                return Err(("failed", "Kein Buch verknüpft.".into()));
            };
            match copy_or_convert_book_to_drop(state, uid, bid, job.request_id.as_deref()).await {
                Ok(res) => {
                    let action = if res.converted_from_epub {
                        "EPUB nach .mobi konvertiert und in Ablage bereitgestellt"
                    } else {
                        ".mobi aus Bibliothek in Ablage kopiert"
                    };
                    Ok(format!("{action} ({})", res.upload.filename))
                }
                Err(err) => Err(("failed", err.to_string())),
            }
        }
        _ => Err(("failed", "Unbekannter Job-Typ.".into())),
    }
}

/// Runs nightly maintenance (expired drops cleanup + daily SQLite backup) and drains the job queue
/// strictly sequentially. Safe against concurrent triggers via `QUEUE_RUNNING`.
pub async fn run_nightly_cycle(state: &AppState, include_maintenance: bool) -> AppResult<QueueRunReport> {
    let Some(guard) = RunGuard::acquire() else {
        return Err(AppError::bad("Ein Nacht-Job-Lauf ist bereits aktiv."));
    };
    run_cycle_locked(state, include_maintenance, guard).await
}

/// Führt den Lauf aus, während der Aufrufer den Queue-Lock hält.
pub(super) async fn run_cycle_locked(
    state: &AppState,
    include_maintenance: bool,
    _guard: RunGuard,
) -> AppResult<QueueRunReport> {
    let settings = load_settings(&state.db).await;
    let mut expired_drops_removed = 0usize;
    let mut backup_created: Option<String> = None;
    let mut maintenance_errors: Vec<String> = Vec::new();
    let mut integrity: Option<ingest::ImportIntegrityReport> = None;

    if include_maintenance {
        match prune_expired_public_drops(state, settings.public_drops_ttl_days).await {
            Ok(n) => expired_drops_removed = n,
            Err(err) => {
                tracing::warn!(error = %err, "nightly public drop pruning failed");
                maintenance_errors.push(format!("Ablage-Bereinigung: {err}"));
            }
        }
        if settings.backup_keep_days > 0 {
            match run_sqlite_backup(state, settings.backup_keep_days).await {
                Ok(info) => backup_created = Some(info.filename),
                Err(err) => {
                    tracing::warn!(error = %err, "nightly SQLite backup failed");
                    maintenance_errors.push(format!("Backup: {err}"));
                }
            }
        }
        // Papierkorb: Einträge nach 30 Tagen endgültig entfernen.
        if let Err(err) = crate::trash::purge_expired(state).await {
            tracing::warn!(error = %err, "nightly trash purge failed");
            maintenance_errors.push(format!("Papierkorb: {err}"));
        }
        // Zurückgebliebene Importartefakte (T05). Dateien jünger als 1 h bleiben unberührt.
        match ingest::check_import_integrity(state, Duration::from_secs(3600)).await {
            Ok(report) => integrity = Some(report),
            Err(err) => {
                tracing::warn!(error = %err, "nightly import integrity check failed");
                maintenance_errors.push(format!("Integritätscheck: {err}"));
            }
        }
        // Fällige/überfällige Bücherei-Ausleihen melden (T81).
        let _ = crate::notify::check_due_loans_and_notify(state).await;
    }
    let maintenance_error = if maintenance_errors.is_empty() {
        None
    } else {
        Some(maintenance_errors.join(" · "))
    };

    // Recover any stale `running` jobs from a previous crash back to `queued`.
    let _ = sqlx::query("UPDATE nightly_jobs SET status = 'queued' WHERE status = 'running'")
        .execute(&state.db)
        .await;

    let queued: Vec<NightlyJob> = sqlx::query_as(
        "SELECT id, user_id, kind, book_id, request_id, query_title, query_author, query_isbn,
                preferred_format, status, result_message, created_at, updated_at, completed_at
         FROM nightly_jobs
         WHERE status = 'queued'
         ORDER BY created_at ASC",
    )
    .fetch_all(&state.db)
    .await?;

    let mut processed = 0usize;
    let mut succeeded = 0usize;
    let mut failed = 0usize;

    for job in queued {
        let _ = sqlx::query("UPDATE nightly_jobs SET status = 'running', updated_at = ? WHERE id = ?")
            .bind(now_iso())
            .bind(&job.id)
            .execute(&state.db)
            .await;

        processed += 1;
        match run_single_job(state, &job).await {
            Ok(msg) => {
                finish_job(&state.db, &job.id, "done", &msg).await;
                succeeded += 1;
            }
            Err((_, msg)) => {
                finish_job(&state.db, &job.id, "failed", &msg).await;
                failed += 1;
            }
        }
    }

    let mut summary_parts = vec![format!("{succeeded} erledigt")];
    if failed > 0 {
        summary_parts.push(format!("{failed} fehlgeschlagen"));
    }
    if expired_drops_removed > 0 {
        summary_parts.push(format!("{expired_drops_removed} abgelaufene Ablage-Dateien entfernt"));
    }
    if let Some(ref b) = backup_created {
        summary_parts.push(format!("Backup {b}"));
    }
    if let Some(ref r) = integrity {
        if r.orphan_files_quarantined > 0 {
            summary_parts.push(format!("{} verwaiste Importdateien in Quarantäne", r.orphan_files_quarantined));
        }
        if !r.missing_file_ids.is_empty() {
            summary_parts.push(format!("{} Dateieinträge ohne Datei", r.missing_file_ids.len()));
        }
    }
    if let Some(ref err_msg) = maintenance_error {
        crate::notify::notify_admin(
            state,
            crate::notify::NotifyEvent::NightlyFailed,
            "Nacht-Job fehlgeschlagen",
            err_msg.clone(),
        );
    } else if failed > 0 {
        crate::notify::notify_admin(
            state,
            crate::notify::NotifyEvent::NightlyFailed,
            "Nacht-Job fehlgeschlagen",
            format!("{failed} Job(s) im Nachtlauf fehlgeschlagen."),
        );
    }
    if maintenance_error.is_some() {
        summary_parts.push("Wartung fehlgeschlagen".into());
    }
    let summary = summary_parts.join(" · ");

    let _ = set_setting(&state.db, "nightly_last_run_summary", &summary).await;

    tracing::info!(
        processed,
        succeeded,
        failed,
        expired_drops_removed,
        ?backup_created,
        "nightly job cycle finished"
    );

    Ok(QueueRunReport {
        maintenance_error,
        processed,
        succeeded,
        failed,
        expired_drops_removed,
        backup_created,
        summary,
    })
}
