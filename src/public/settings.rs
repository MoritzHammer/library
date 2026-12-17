use axum::{
    extract::{Extension, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::CurrentUser,
    error::AppResult,
    state::AppState,
};

use super::*;

#[derive(Debug, Deserialize)]
pub struct UserSettingsInput {
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub public_profile: Option<bool>,
    #[serde(default)]
    pub public_reading: Option<bool>,
    #[serde(default)]
    pub public_wishlist: Option<bool>,
    #[serde(default)]
    pub accept_suggestions: Option<bool>,
    /// Metadaten beim Speichern in die EPUB-Datei schreiben (T83).
    #[serde(default)]
    pub write_metadata_to_file: Option<bool>,
    /// EPUBs beim Import automatisch reparieren (T84).
    #[serde(default)]
    pub repair_epub_on_import: Option<bool>,
}

pub async fn update_my_settings(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<UserSettingsInput>,
) -> AppResult<Json<Value>> {
    if let Some(dn) = input.display_name {
        let trimmed = dn.trim().chars().take(60).collect::<String>();
        let val = if trimmed.is_empty() { None } else { Some(trimmed) };
        sqlx::query("UPDATE users SET display_name = ? WHERE id = ?")
            .bind(val)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(pp) = input.public_profile {
        sqlx::query("UPDATE users SET public_profile = ? WHERE id = ?")
            .bind(pp)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(pr) = input.public_reading {
        sqlx::query("UPDATE users SET public_reading = ? WHERE id = ?")
            .bind(pr)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(pw) = input.public_wishlist {
        sqlx::query("UPDATE users SET public_wishlist = ? WHERE id = ?")
            .bind(pw)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(w) = input.write_metadata_to_file {
        sqlx::query("UPDATE users SET write_metadata_to_file = ? WHERE id = ?")
            .bind(w)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(r) = input.repair_epub_on_import {
        sqlx::query("UPDATE users SET repair_epub_on_import = ? WHERE id = ?")
            .bind(r)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    if let Some(acc) = input.accept_suggestions {
        sqlx::query("UPDATE users SET accept_suggestions = ? WHERE id = ?")
            .bind(acc)
            .bind(user.id)
            .execute(&state.db)
            .await?;
    }
    let row: UserRow = sqlx::query_as(
        "SELECT id, username, display_name, public_profile, public_reading, public_wishlist, accept_suggestions FROM users WHERE id = ?",
    )
    .bind(user.id)
    .fetch_one(&state.db)
    .await?;
    Ok(Json(json!({
        "username": row.username,
        "display_name": row.display_name,
        "public_profile": row.public_profile,
        "public_reading": row.public_reading,
        "public_wishlist": row.public_wishlist,
        "accept_suggestions": row.accept_suggestions,
    })))
}
