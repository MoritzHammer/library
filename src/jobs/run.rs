use std::{
    path::Path,
    time::Duration,
};

use sqlx::SqlitePool;
use tokio::io::AsyncWriteExt;

use crate::{
    error::{AppError, AppResult},
    ingest,
    providers::annas,
    public_drops::{self},
    state::AppState,
    util::{new_id, now_iso},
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

async fn defer_job(db: &SqlitePool, id: &str, msg: &str) {
    let _ = sqlx::query(
        "UPDATE nightly_jobs SET status = 'queued', result_message = ?, updated_at = ? WHERE id = ?",
    )
    .bind(msg)
    .bind(now_iso())
    .bind(id)
    .execute(db)
    .await;
}

fn build_annas_query(job: &NightlyJob) -> String {
    if let Some(isbn) = job.query_isbn.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return isbn.to_string();
    }
    let mut parts = Vec::new();
    if let Some(t) = job.query_title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(t);
    }
    if let Some(a) = job.query_author.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(a);
    }
    parts.join(" ")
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
        "annas_to_drop" => {
            if !state.config.annas_enabled {
                return Err((
                    "failed",
                    "Anna's Archive ist deaktiviert (ANNAS_ENABLED=true erforderlich).".into(),
                ));
            }
            if state.config.annas_secret_key.is_none() {
                return Err((
                    "failed",
                    "ANNAS_SECRET_KEY ist nicht gesetzt (kein automatischer Download möglich).".into(),
                ));
            }
            let query = build_annas_query(job);
            if query.is_empty() {
                return Err(("failed", "Kein Suchbegriff vorhanden.".into()));
            }
            let dl = match annas::search_and_download_best(state, &query, &["mobi", "epub"]).await {
                Ok(Ok(book)) => book,
                Ok(Err("quota_exhausted")) => {
                    return Err((
                        "quota_exhausted",
                        "Anna's Archive Tageslimit aufgebraucht. Bleibt für morgen in der Queue.".into(),
                    ));
                }
                Ok(Err("not_found")) => {
                    return Err((
                        "failed",
                        format!("Kein passendes .mobi/.epub bei Anna's Archive gefunden ({query})."),
                    ));
                }
                Ok(Err(_)) => {
                    return Err(("failed", "Download über Anna's Archive fehlgeschlagen.".into()));
                }
                Err(err) => return Err(("failed", err.to_string())),
            };

            let (final_bytes, final_name, note) = if dl.format == "mobi" {
                (dl.bytes, dl.filename, "Direkt als .mobi heruntergeladen und abgelegt")
            } else {
                let tmp_epub = state.config.tmp_dir().join(format!("aa_conv_{}.epub", new_id()));
                let mut f = tokio::fs::File::create(&tmp_epub)
                    .await
                    .map_err(|e| ("failed", format!("Temp-Datei fehlgeschlagen: {e}")))?;
                f.write_all(&dl.bytes)
                    .await
                    .map_err(|e| ("failed", format!("Schreiben fehlgeschlagen: {e}")))?;
                let _ = f.flush().await;
                drop(f);

                let fallback_title = job.query_title.clone();
                let fallback_authors: Vec<String> = job.query_author.iter().cloned().collect();
                let ext_bin = state.config.ebook_convert_bin.clone();
                let path_for_conv = tmp_epub.clone();
                let converted = tokio::task::spawn_blocking(move || {
                    crate::ebook::convert::convert_epub_to_mobi(
                        &path_for_conv,
                        fallback_title.as_deref(),
                        &fallback_authors,
                        None,
                        ext_bin.as_deref(),
                    )
                })
                .await;
                let _ = tokio::fs::remove_file(&tmp_epub).await;

                match converted {
                    Ok(Ok(mobi_bytes)) => {
                        let stem = Path::new(&dl.filename)
                            .file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or("ebook");
                        (
                            mobi_bytes,
                            format!("{stem}.mobi"),
                            "EPUB geladen, nach .mobi konvertiert und abgelegt",
                        )
                    }
                    Ok(Err(e)) => {
                        return Err(("failed", format!("EPUB->MOBI Konvertierung fehlgeschlagen: {e}")));
                    }
                    Err(_) => return Err(("failed", "Konvertierungs-Task abgebrochen.".into())),
                }
            };

            public_drops::store_drop_file(state, Some(uid), &final_name, &final_bytes)
                .await
                .map_err(|e| ("failed", e.to_string()))?;

            if let Some(ref req_id) = job.request_id {
                let _ = sqlx::query(
                    "UPDATE public_book_requests SET status = 'fulfilled', updated_at = ? WHERE id = ?",
                )
                .bind(now_iso())
                .bind(req_id)
                .execute(&state.db)
                .await;
            }
            Ok(format!("{note} ({final_name})"))
        }
        "annas_to_library" => {
            if !state.config.annas_enabled {
                return Err((
                    "failed",
                    "Anna's Archive ist deaktiviert (ANNAS_ENABLED=true erforderlich).".into(),
                ));
            }
            if state.config.annas_secret_key.is_none() {
                return Err((
                    "failed",
                    "ANNAS_SECRET_KEY ist nicht gesetzt (kein automatischer Download möglich).".into(),
                ));
            }
            let Some(ref bid) = job.book_id else {
                return Err(("failed", "Kein Buch verknüpft.".into()));
            };
            // Skip gracefully if the book already got a file in the meantime.
            let has_file: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM book_files WHERE book_id = ?")
                .bind(bid)
                .fetch_one(&state.db)
                .await
                .unwrap_or(0);
            if has_file > 0 {
                return Ok("Buch hat bereits eine E-Book-Datei.".into());
            }

            let query = build_annas_query(job);
            if query.is_empty() {
                return Err(("failed", "Kein Suchbegriff vorhanden.".into()));
            }
            let formats: [&str; 3] = match job.preferred_format.as_str() {
                "mobi" => ["mobi", "epub", "azw3"],
                "azw3" => ["azw3", "epub", "mobi"],
                _ => ["epub", "mobi", "azw3"],
            };

            let dl = match annas::search_and_download_best(state, &query, &formats).await {
                Ok(Ok(book)) => book,
                Ok(Err("quota_exhausted")) => {
                    return Err((
                        "quota_exhausted",
                        "Anna's Archive Tageslimit aufgebraucht. Bleibt für morgen in der Queue.".into(),
                    ));
                }
                Ok(Err("not_found")) => {
                    // If ISBN lookup yielded nothing, retry once with title + author.
                    if job.query_isbn.is_some() && job.query_title.is_some() {
                        let fallback_q = format!(
                            "{} {}",
                            job.query_title.as_deref().unwrap_or(""),
                            job.query_author.as_deref().unwrap_or("")
                        );
                        let fallback_q = fallback_q.trim();
                        if !fallback_q.is_empty() {
                            match annas::search_and_download_best(state, fallback_q, &formats).await {
                                Ok(Ok(book)) => book,
                                Ok(Err("quota_exhausted")) => {
                                    return Err((
                                        "quota_exhausted",
                                        "Anna's Archive Tageslimit aufgebraucht. Bleibt für morgen in der Queue.".into(),
                                    ));
                                }
                                _ => {
                                    return Err((
                                        "failed",
                                        format!("Kein E-Book bei Anna's Archive gefunden ({fallback_q})."),
                                    ));
                                }
                            }
                        } else {
                            return Err(("failed", format!("Kein E-Book gefunden ({query}).")));
                        }
                    } else {
                        return Err(("failed", format!("Kein E-Book bei Anna's Archive gefunden ({query}).")));
                    }
                }
                Ok(Err(_)) => return Err(("failed", "Download fehlgeschlagen.".into())),
                Err(err) => return Err(("failed", err.to_string())),
            };

            let tmp_path = state.config.tmp_dir().join(format!("aa_lib_{}", new_id()));
            let mut f = tokio::fs::File::create(&tmp_path)
                .await
                .map_err(|e| ("failed", format!("Temp-Datei fehlgeschlagen: {e}")))?;
            f.write_all(&dl.bytes)
                .await
                .map_err(|e| ("failed", format!("Schreiben fehlgeschlagen: {e}")))?;
            let _ = f.flush().await;
            drop(f);

            match ingest::ingest_temp_file(state, uid, tmp_path, &dl.filename, Some(bid), Some(&dl.md5)).await {
                Ok(_) => Ok(format!("Datei geladen und angehängt ({})", dl.filename)),
                Err(AppError::Conflict { .. }) => Ok("Identische Datei ist bereits in der Bibliothek.".into()),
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
        // Zurückgebliebene Importartefakte (T05). Dateien jünger als 1 h bleiben unberührt.
        match ingest::check_import_integrity(state, Duration::from_secs(3600)).await {
            Ok(report) => integrity = Some(report),
            Err(err) => {
                tracing::warn!(error = %err, "nightly import integrity check failed");
                maintenance_errors.push(format!("Integritätscheck: {err}"));
            }
        }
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
         ORDER BY CASE kind WHEN 'epub_to_mobi_drop' THEN 0 WHEN 'annas_to_drop' THEN 1 ELSE 2 END,
                  created_at ASC",
    )
    .fetch_all(&state.db)
    .await?;

    let mut processed = 0usize;
    let mut succeeded = 0usize;
    let mut failed = 0usize;
    let mut paused_for_quota = false;

    for job in queued {
        let is_annas = matches!(job.kind.as_str(), "annas_to_drop" | "annas_to_library");
        if is_annas && paused_for_quota {
            continue;
        }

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
            Err(("quota_exhausted", msg)) => {
                defer_job(&state.db, &job.id, &msg).await;
                paused_for_quota = true;
            }
            Err((_, msg)) => {
                finish_job(&state.db, &job.id, "failed", &msg).await;
                failed += 1;
            }
        }

        // Polite sequential spacing for Anna's Archive to avoid CDN edge mismatch & throttling.
        if is_annas && !paused_for_quota {
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    }

    let mut summary_parts = vec![format!("{succeeded} erledigt")];
    if failed > 0 {
        summary_parts.push(format!("{failed} fehlgeschlagen"));
    }
    if paused_for_quota {
        summary_parts.push("Anna's Tageslimit erreicht (Rest morgen)".into());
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
    if maintenance_error.is_some() {
        summary_parts.push("Wartung fehlgeschlagen".into());
    }
    let summary = summary_parts.join(" · ");

    let _ = set_setting(&state.db, "nightly_last_run_summary", &summary).await;

    tracing::info!(
        processed,
        succeeded,
        failed,
        paused_for_quota,
        expired_drops_removed,
        ?backup_created,
        "nightly job cycle finished"
    );

    Ok(QueueRunReport {
        maintenance_error,
        processed,
        succeeded,
        failed,
        paused_for_quota,
        expired_drops_removed,
        backup_created,
        summary,
    })
}
