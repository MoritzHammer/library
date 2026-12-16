use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    auth::CurrentUser,
    config::Config,
    error::{AppError, AppResult},
    util::now_iso,
    visibility,
};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SharingSettings {
    pub catalog_mode: String, // "private" | "metadata" | "direct_clone"
    pub share_reading_status: bool,
    pub share_ratings: bool,
    pub share_quotes: bool,
    pub share_wishlist: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

impl Default for SharingSettings {
    fn default() -> Self {
        Self {
            catalog_mode: "private".to_string(),
            share_reading_status: false,
            share_ratings: false,
            share_quotes: false,
            share_wishlist: false,
            updated_at: None,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct SharingSettingsInput {
    pub catalog_mode: String,
    #[serde(default)]
    pub share_reading_status: bool,
    #[serde(default)]
    pub share_ratings: bool,
    #[serde(default)]
    pub share_quotes: bool,
    #[serde(default)]
    pub share_wishlist: bool,
}

#[derive(FromRow)]
struct SettingsRow {
    catalog_mode: String,
    share_reading_status: bool,
    share_ratings: bool,
    share_quotes: bool,
    share_wishlist: bool,
    updated_at: String,
}

pub async fn get_settings(db: &SqlitePool, user_id: i64) -> AppResult<SharingSettings> {
    let row: Option<SettingsRow> = sqlx::query_as(
        "SELECT catalog_mode, share_reading_status, share_ratings, share_quotes, share_wishlist, updated_at
         FROM user_sharing_settings
         WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await?;

    Ok(match row {
        Some(r) => SharingSettings {
            catalog_mode: r.catalog_mode,
            share_reading_status: r.share_reading_status,
            share_ratings: r.share_ratings,
            share_quotes: r.share_quotes,
            share_wishlist: r.share_wishlist,
            updated_at: Some(r.updated_at),
        },
        None => SharingSettings::default(),
    })
}

pub async fn save_settings(
    db: &SqlitePool,
    user_id: i64,
    input: SharingSettingsInput,
) -> AppResult<SharingSettings> {
    let mode = input.catalog_mode.trim().to_ascii_lowercase();
    if !matches!(mode.as_str(), "private" | "metadata" | "direct_clone") {
        return Err(AppError::bad(
            "Ungültiger Katalog-Modus (erlaubt: private, metadata, direct_clone).",
        ));
    }
    let now = now_iso();
    sqlx::query(
        "INSERT INTO user_sharing_settings (
            user_id, catalog_mode, share_reading_status, share_ratings, share_quotes, share_wishlist, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
            catalog_mode = excluded.catalog_mode,
            share_reading_status = excluded.share_reading_status,
            share_ratings = excluded.share_ratings,
            share_quotes = excluded.share_quotes,
            share_wishlist = excluded.share_wishlist,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(&mode)
    .bind(input.share_reading_status as i64)
    .bind(input.share_ratings as i64)
    .bind(input.share_quotes as i64)
    .bind(input.share_wishlist as i64)
    .bind(&now)
    .execute(db)
    .await?;

    get_settings(db, user_id).await
}

pub async fn set_book_internal_visibility(
    db: &SqlitePool,
    cfg: &Config,
    user: &CurrentUser,
    book_id: &str,
    vis: &str,
) -> AppResult<String> {
    visibility::ensure_owner(db, cfg, user, book_id).await?;
    let norm = vis.trim().to_ascii_lowercase();
    if !matches!(norm.as_str(), "inherit" | "private" | "internal") {
        return Err(AppError::bad(
            "Ungültige Sichtbarkeit (erlaubt: inherit, private, internal).",
        ));
    }
    sqlx::query("UPDATE books SET internal_visibility = ?, updated_at = ? WHERE id = ?")
        .bind(&norm)
        .bind(now_iso())
        .bind(book_id)
        .execute(db)
        .await?;
    Ok(norm)
}
