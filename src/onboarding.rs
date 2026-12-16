//! Einrichtung für neue Nutzer und Funktions-Tour (T87): serverseitiger Fortschritt pro Nutzer.

use axum::{extract::State, Extension, Json};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{auth::CurrentUser, error::AppResult, state::AppState};

/// Liefert `(onboarding_done, tour_done)` für `/api/me`.
pub async fn progress_flags(db: &sqlx::SqlitePool, user_id: i64) -> (bool, bool) {
    sqlx::query_as::<_, (bool, bool)>(
        "SELECT onboarding_done_at IS NOT NULL, tour_done_at IS NOT NULL FROM users WHERE id = ?",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await
    .ok()
    .flatten()
    .unwrap_or((true, true))
}

#[derive(Debug, Deserialize)]
pub struct OnboardingInput {
    #[serde(default)]
    pub onboarding_done: Option<bool>,
    #[serde(default)]
    pub tour_done: Option<bool>,
}

/// `PUT /api/me/onboarding`: wirkt nur auf den angemeldeten Nutzer.
pub async fn put_onboarding(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<OnboardingInput>,
) -> AppResult<Json<Value>> {
    set_progress(&state.db, user.id, input.onboarding_done, input.tour_done).await?;
    let (onboarding_done, tour_done) = progress_flags(&state.db, user.id).await;
    Ok(Json(json!({ "onboarding_done": onboarding_done, "tour_done": tour_done })))
}

pub async fn set_progress(
    db: &sqlx::SqlitePool,
    user_id: i64,
    onboarding_done: Option<bool>,
    tour_done: Option<bool>,
) -> AppResult<()> {
    if let Some(done) = onboarding_done {
        sqlx::query(
            "UPDATE users SET onboarding_done_at = CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%SZ', 'now') END WHERE id = ?",
        )
        .bind(done)
        .bind(user_id)
        .execute(db)
        .await?;
    }
    if let Some(done) = tour_done {
        sqlx::query(
            "UPDATE users SET tour_done_at = CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%SZ', 'now') END WHERE id = ?",
        )
        .bind(done)
        .bind(user_id)
        .execute(db)
        .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::test_state;

    async fn add_user(db: &sqlx::SqlitePool, name: &str) -> i64 {
        sqlx::query_scalar("INSERT INTO users (username) VALUES (?) RETURNING id")
            .bind(name)
            .fetch_one(db)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn new_user_has_open_onboarding_and_tour() {
        let (state, _uid) = test_state("onb_new").await;
        let ben = add_user(&state.db, "ben").await;
        assert_eq!(progress_flags(&state.db, ben).await, (false, false));
    }

    #[tokio::test]
    async fn put_sets_and_clears_flags_for_own_user_only() {
        let (state, anna) = test_state("onb_iso").await;
        let db = &state.db;
        let ben = add_user(db, "ben").await;

        set_progress(db, anna, Some(true), None).await.unwrap();
        set_progress(db, anna, None, Some(true)).await.unwrap();
        assert_eq!(progress_flags(db, anna).await, (true, true));
        // Ben bleibt unberührt.
        assert_eq!(progress_flags(db, ben).await, (false, false));

        set_progress(db, anna, Some(false), Some(false)).await.unwrap();
        assert_eq!(progress_flags(db, anna).await, (false, false));
    }

    #[tokio::test]
    async fn partial_update_keeps_other_flag() {
        let (state, anna) = test_state("onb_partial").await;
        let db = &state.db;
        set_progress(db, anna, Some(true), None).await.unwrap();
        set_progress(db, anna, None, Some(true)).await.unwrap();
        set_progress(db, anna, Some(true), None).await.unwrap();
        assert_eq!(progress_flags(db, anna).await, (true, true));
    }
}
