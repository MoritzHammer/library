use axum::{
    body::Body,
    extract::{Extension, Path as AxumPath, State},
    http::{header, HeaderValue, StatusCode},
    response::Response,
    Json,
};
use serde_json::{json, Value};
use tokio_util::io::ReaderStream;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    state::AppState,
    util::content_disposition_attachment,
};

use super::*;

// ─── HTTP HANDLERS ───

fn require_admin(state: &AppState, user: &CurrentUser) -> AppResult<()> {
    if !state.config.is_admin(&user.username) {
        return Err(AppError::Forbidden("Nur für den Admin erlaubt.".into()));
    }
    Ok(())
}

pub async fn api_list_jobs(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Value>> {
    let is_admin = state.config.is_admin(&user.username);
    let settings = load_settings(&state.db).await;
    let jobs = list_jobs_db(&state.db, user.id, is_admin).await?;
    let backups = if is_admin {
        list_backups(&state).await.unwrap_or_default()
    } else {
        Vec::new()
    };
    let missing_physical_count = count_missing_physical_books(&state.db, user.id).await;
    // Nachtzeit-Einstellungen sind Admin-Verwaltung und gehen Nicht-Admins nicht an.
    let settings_out = if is_admin { json!(settings) } else { Value::Null };
    Ok(Json(json!({
        "settings": settings_out,
        "jobs": jobs,
        "running": is_queue_running(),
        "backups": backups,
        "missing_physical_count": missing_physical_count,
        "is_admin": is_admin,
        "annas_enabled": state.config.annas_enabled,
        "annas_key_configured": state.config.annas_enabled && state.config.annas_secret_key.is_some(),
        "annas_legacy_config": state.config.annas_legacy_config(),
    })))
}

pub async fn api_update_settings(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<UpdateNightlySettingsBody>,
) -> AppResult<Json<NightlySettings>> {
    require_admin(&state, &user)?;
    Ok(Json(save_settings(&state.db, body).await?))
}

pub async fn api_enqueue_job(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<EnqueueJobBody>,
) -> AppResult<(StatusCode, Json<NightlyJob>)> {
    let is_admin = state.config.is_admin(&user.username);
    let job = enqueue_job_db(&state.db, user.id, is_admin, state.config.annas_enabled, body).await?;
    Ok((StatusCode::CREATED, Json(job)))
}

pub async fn api_enqueue_missing_physical(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Value>> {
    let added = enqueue_missing_physical_books(&state.db, user.id, state.config.annas_enabled).await?;
    Ok(Json(json!({ "added": added })))
}

pub async fn api_run_jobs_now(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Value>> {
    require_admin(&state, &user)?;
    if is_queue_running() {
        return Err(AppError::bad("Ein Nacht-Job-Lauf ist bereits aktiv."));
    }
    let bg = state.clone();
    tokio::spawn(async move {
        if let Err(err) = run_nightly_cycle(&bg, false).await {
            tracing::warn!(error = %err, "manual queue run failed");
        }
    });
    Ok(Json(json!({ "started": true })))
}

pub async fn api_delete_job(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    AxumPath(id): AxumPath<String>,
) -> AppResult<StatusCode> {
    let is_admin = state.config.is_admin(&user.username);
    let res = if is_admin {
        sqlx::query("DELETE FROM nightly_jobs WHERE id = ? AND status != 'running'")
            .bind(&id)
            .execute(&state.db)
            .await?
    } else {
        sqlx::query("DELETE FROM nightly_jobs WHERE id = ? AND user_id = ? AND status != 'running'")
            .bind(&id)
            .bind(user.id)
            .execute(&state.db)
            .await?
    };
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn api_clear_finished_jobs(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<StatusCode> {
    let is_admin = state.config.is_admin(&user.username);
    if is_admin {
        sqlx::query("DELETE FROM nightly_jobs WHERE status IN ('done', 'failed')")
            .execute(&state.db)
            .await?;
    } else {
        sqlx::query("DELETE FROM nightly_jobs WHERE user_id = ? AND status IN ('done', 'failed')")
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

pub async fn api_run_backup_now(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<BackupFileInfo>> {
    require_admin(&state, &user)?;
    let settings = load_settings(&state.db).await;
    let info = run_sqlite_backup(&state, settings.backup_keep_days).await?;
    Ok(Json(info))
}

pub async fn api_download_backup(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    AxumPath(filename): AxumPath<String>,
) -> AppResult<Response> {
    require_admin(&state, &user)?;
    if !is_valid_backup_filename(&filename) {
        return Err(AppError::bad("Ungültiger Backup-Dateiname."));
    }
    let abs = state.config.backups_dir().join(&filename);
    let file = tokio::fs::File::open(&abs).await.map_err(|_| AppError::NotFound)?;
    let disp = content_disposition_attachment(&filename, "sqlite");
    let body = Body::from_stream(ReaderStream::new(file));
    let mut resp = Response::new(body);
    let hdrs = resp.headers_mut();
    hdrs.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/vnd.sqlite3"));
    if let Ok(v) = HeaderValue::from_str(&disp) {
        hdrs.insert(header::CONTENT_DISPOSITION, v);
    }
    hdrs.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
    Ok(resp)
}
