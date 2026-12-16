use chrono::Utc;
use serde::Serialize;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::{new_id, now_iso, today},
};

#[derive(Debug, Clone, Serialize)]
pub struct BackupFileInfo {
    pub filename: String,
    pub size_bytes: u64,
    pub modified_at: Option<String>,
}

// ─── SQLITE BACKUPS (VACUUM INTO) ───

pub(super) fn is_valid_backup_filename(name: &str) -> bool {
    if name.len() != 25 || !name.starts_with("library-") || !name.ends_with(".sqlite") {
        return false;
    }
    let date_part = &name[8..18];
    let bytes = date_part.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(i, b)| i == 4 || i == 7 || b.is_ascii_digit())
}

pub async fn list_backups(state: &AppState) -> AppResult<Vec<BackupFileInfo>> {
    let dir = state.config.backups_dir();
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut entries = tokio::fs::read_dir(&dir).await?;
    let mut out = Vec::new();
    while let Some(entry) = entries.next_entry().await? {
        let name = entry.file_name().to_string_lossy().to_string();
        if !is_valid_backup_filename(&name) {
            continue;
        }
        let Ok(meta) = entry.metadata().await else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let modified_at = meta.modified().ok().map(|st| {
            let dt: chrono::DateTime<Utc> = st.into();
            dt.format("%Y-%m-%dT%H:%M:%SZ").to_string()
        });
        out.push(BackupFileInfo {
            filename: name,
            size_bytes: meta.len(),
            modified_at,
        });
    }
    out.sort_by(|a, b| b.filename.cmp(&a.filename));
    Ok(out)
}

pub async fn run_sqlite_backup(state: &AppState, keep_days: i64) -> AppResult<BackupFileInfo> {
    let dir = state.config.backups_dir();
    tokio::fs::create_dir_all(&dir).await?;
    let filename = format!("library-{}.sqlite", today());
    let final_path = dir.join(&filename);
    let tmp_path = dir.join(format!("{filename}.{}.tmp", new_id()));
    let _ = tokio::fs::remove_file(&tmp_path).await;

    let tmp_str = tmp_path.to_string_lossy().to_string();
    sqlx::query("VACUUM INTO ?")
        .bind(&tmp_str)
        .execute(&state.db)
        .await
        .map_err(|e| AppError::Internal(anyhow::anyhow!("SQLite-Backup fehlgeschlagen: {e}")))?;

    let _ = tokio::fs::remove_file(&final_path).await;
    tokio::fs::rename(&tmp_path, &final_path).await?;
    let meta = tokio::fs::metadata(&final_path).await?;

    if keep_days > 0 {
        let all = list_backups(state).await.unwrap_or_default();
        for stale in all.into_iter().skip(keep_days as usize) {
            let _ = tokio::fs::remove_file(dir.join(&stale.filename)).await;
        }
    }

    Ok(BackupFileInfo {
        filename,
        size_bytes: meta.len(),
        modified_at: Some(now_iso()),
    })
}
