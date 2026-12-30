//! Sicherungen der Datenbank: jede Nacht, auf Knopfdruck und vor jeder Umstellung (die macht `db.rs`).
//! Jede Kopie wird vor dem Ablegen geöffnet und geprüft. Eine unlesbare Sicherung gibt es damit nicht.

use std::path::{Path, PathBuf};

use anyhow::Context;
use axum::{
    body::Body,
    extract::{Path as UrlPath, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{json, Value};
use sqlx::{sqlite::SqliteConnectOptions, ConnectOptions as _, Connection as _};
use tokio_util::io::ReaderStream;

use crate::{AppError, AppResult, CurrentUser, Kit};

const DAILY: &str = "nachts-";
const MANUAL: &str = "manuell-";
const KEEP_DAILY: usize = 7;
const KEEP_MANUAL: usize = 3;

/// Sicherung der Nacht. Die letzten sieben bleiben.
pub async fn nightly_backup(kit: &Kit) -> anyhow::Result<PathBuf> {
    write_backup(kit, DAILY, KEEP_DAILY).await
}

async fn write_backup(kit: &Kit, prefix: &str, keep: usize) -> anyhow::Result<PathBuf> {
    let dir = kit.config.backups_dir();
    let name = format!("{prefix}{}.sqlite", chrono::Local::now().format("%Y-%m-%d-%H%M%S%3f"));
    let (file, draft) = (dir.join(&name), dir.join(format!("{name}.tmp")));
    let result = async {
        sqlx::query("VACUUM INTO ?")
            .bind(draft.to_string_lossy().into_owned())
            .execute(&kit.db)
            .await
            .context("Sicherung lässt sich nicht schreiben")?;
        check_backup(&draft).await?;
        tokio::fs::rename(&draft, &file).await.context("Sicherung lässt sich nicht ablegen")
    }
    .await;
    if let Err(err) = result {
        let _ = tokio::fs::remove_file(&draft).await;
        return Err(err);
    }
    // Erst wenn die neue Kopie geprüft daliegt, dürfen alte weg.
    keep_newest(&dir, prefix, keep)?;
    Ok(file)
}

/// Öffnet eine Sicherung nur lesend und prüft Aufbau, Verweise und Stand der Migrationen.
pub async fn check_backup(file: &Path) -> anyhow::Result<()> {
    let mut db = SqliteConnectOptions::new()
        .filename(file)
        .read_only(true)
        .immutable(true)
        .connect()
        .await
        .context("Sicherung lässt sich nicht öffnen")?;
    let found: Vec<String> = sqlx::query_scalar("PRAGMA integrity_check").fetch_all(&mut db).await.context("Sicherung ist beschädigt")?;
    anyhow::ensure!(found == ["ok"], "Sicherung ist beschädigt: {}", found.join("; "));
    let broken = sqlx::query("PRAGMA foreign_key_check").fetch_all(&mut db).await?.len();
    // Steckt der Fehler in den Daten selbst, ist eine Kopie davon immer noch besser als keine.
    if broken > 0 {
        tracing::warn!(file = %file.display(), broken, "backup contains dangling references");
    }
    let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _sqlx_migrations")
        .fetch_one(&mut db)
        .await
        .context("Das ist keine Datenbank dieser App")?;
    db.close().await?;
    Ok(())
}

/// Der Zeitstempel steht im Namen, die Reihenfolge der Namen ist also die der Zeit.
pub(crate) fn keep_newest(dir: &Path, prefix: &str, keep: usize) -> std::io::Result<()> {
    let mut old: Vec<_> = std::fs::read_dir(dir)?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with(prefix)))
        .collect();
    old.sort();
    for path in old.iter().take(old.len().saturating_sub(keep)) {
        if let Err(err) = std::fs::remove_file(path) {
            tracing::warn!(file = %path.display(), %err, "old backup could not be removed");
        }
    }
    Ok(())
}

pub(crate) fn routes(kit: Kit) -> Router {
    Router::new()
        .route("/admin/backups", get(list).post(create))
        .route("/admin/backups/{name}", get(download))
        .with_state(kit)
}

fn files(kit: &Kit) -> AppResult<Vec<(DateTime<Utc>, String, u64)>> {
    let mut files = Vec::new();
    for entry in std::fs::read_dir(kit.config.backups_dir())? {
        let entry = entry?;
        let meta = entry.metadata()?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if meta.is_file() && name.ends_with(".sqlite") {
            files.push((meta.modified()?.into(), name, meta.len()));
        }
    }
    files.sort_by(|a, b| b.cmp(a));
    Ok(files)
}

/// Neueste zuerst.
async fn list(State(kit): State<Kit>, user: CurrentUser) -> AppResult<Json<Vec<Value>>> {
    kit.require_admin(&user)?;
    let files = files(&kit)?;
    Ok(Json(
        files
            .into_iter()
            .map(|(at, name, bytes)| json!({ "name": name, "bytes": bytes, "created_at": at.to_rfc3339_opts(SecondsFormat::Secs, true) }))
            .collect(),
    ))
}

async fn create(State(kit): State<Kit>, user: CurrentUser) -> AppResult<StatusCode> {
    kit.require_admin(&user)?;
    write_backup(&kit, MANUAL, KEEP_MANUAL).await?;
    Ok(StatusCode::CREATED)
}

/// Zum Aufbewahren an einem anderen Ort. Enthält die Daten aller Nutzer, deshalb nur für den Admin.
async fn download(State(kit): State<Kit>, user: CurrentUser, UrlPath(name): UrlPath<String>) -> AppResult<Response> {
    kit.require_admin(&user)?;
    // Nur Namen aus der eigenen Liste, damit kein Pfad nach draußen führt.
    let (_, name, bytes) = files(&kit)?.into_iter().find(|(_, n, _)| *n == name).ok_or(AppError::NotFound)?;
    let file = tokio::fs::File::open(kit.config.backups_dir().join(&name)).await?;
    let headers = [
        (header::CONTENT_TYPE, "application/vnd.sqlite3".to_string()),
        (header::CONTENT_LENGTH, bytes.to_string()),
        (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}\"")),
        (header::CACHE_CONTROL, "no-store".to_string()),
    ];
    Ok((headers, Body::from_stream(ReaderStream::new(file))).into_response())
}
