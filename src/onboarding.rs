//! Einrichtung für neue Nutzer und Funktions-Tour (T87): serverseitiger Fortschritt pro Nutzer.
//!
//! Einrichtung: `erledigt` (Abschluss, `onboarding_done_at`), `uebersprungen` ("Nicht mehr anzeigen",
//! `onboarding_skipped = 1`) oder `offen`. Das Später-Merken liegt nur im Browser.

use axum::{extract::State, Extension, Json};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{auth::CurrentUser, error::AppResult, state::AppState};

/// Fortschritt eines Nutzers, so wie `/api/me` ihn ausliefert.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Progress {
    /// `offen`, `erledigt` oder `uebersprungen`.
    pub state: &'static str,
    /// Zeitpunkt des Abschlusses (UTC, ISO 8601), nur bei `erledigt`.
    pub done_at: Option<String>,
    pub tour_done: bool,
}

impl Progress {
    /// Strikt wahr, sobald der Assistent nicht mehr von selbst angeboten wird.
    pub fn onboarding_done(&self) -> bool {
        self.state != "offen"
    }
}

/// Leitet den Zustand aus Abschluss und Überspringen ab. Abschluss hat Vorrang.
pub fn onboarding_state(completed: bool, skipped: bool) -> &'static str {
    if completed {
        "erledigt"
    } else if skipped {
        "uebersprungen"
    } else {
        "offen"
    }
}

/// Fortschritt für `/api/me`. Bei einem Fehler gilt nichts mehr als offen (kein ungewollter Assistent).
pub async fn progress(db: &sqlx::SqlitePool, user_id: i64) -> Progress {
    let row = sqlx::query_as::<_, (Option<String>, bool, bool)>(
        "SELECT onboarding_done_at, onboarding_skipped, tour_done_at IS NOT NULL FROM users WHERE id = ?",
    )
    .bind(user_id)
    .fetch_optional(db)
    .await
    .ok()
    .flatten();
    match row {
        Some((done_at, skipped, tour_done)) => Progress {
            state: onboarding_state(done_at.is_some(), skipped),
            done_at,
            tour_done,
        },
        None => Progress { state: "erledigt", done_at: None, tour_done: true },
    }
}

#[derive(Debug, Deserialize)]
pub struct OnboardingInput {
    /// `true` = abgeschlossen, `false` = Fortschritt zurücksetzen (offen).
    #[serde(default)]
    pub onboarding_done: Option<bool>,
    #[serde(default)]
    pub tour_done: Option<bool>,
    /// `true` = "Nicht mehr anzeigen", `false` = wieder anbieten.
    #[serde(default)]
    pub skipped: Option<bool>,
}

/// `PUT /api/me/onboarding`: wirkt nur auf den angemeldeten Nutzer.
pub async fn put_onboarding(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<OnboardingInput>,
) -> AppResult<Json<Value>> {
    set_progress(&state.db, user.id, &input).await?;
    let p = progress(&state.db, user.id).await;
    Ok(Json(json!({
        "onboarding_done": p.onboarding_done(),
        "onboarding_state": p.state,
        "onboarding_at": p.done_at,
        "tour_done": p.tour_done,
    })))
}

pub async fn set_progress(
    db: &sqlx::SqlitePool,
    user_id: i64,
    input: &OnboardingInput,
) -> AppResult<()> {
    if let Some(done) = input.onboarding_done {
        sqlx::query(
            "UPDATE users SET onboarding_done_at = CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%SZ', 'now') END, \
             onboarding_skipped = 0 WHERE id = ?",
        )
        .bind(done)
        .bind(user_id)
        .execute(db)
        .await?;
    }
    if let Some(skipped) = input.skipped {
        // Wieder anbieten gilt auch nach einem Abschluss, sonst bliebe der Schalter in der Hilfe wirkungslos.
        sqlx::query(
            "UPDATE users SET onboarding_skipped = ?1, \
             onboarding_done_at = CASE WHEN ?1 THEN onboarding_done_at END WHERE id = ?2",
        )
        .bind(skipped)
        .bind(user_id)
        .execute(db)
        .await?;
    }
    if let Some(done) = input.tour_done {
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

    fn input(done: Option<bool>, tour: Option<bool>, skipped: Option<bool>) -> OnboardingInput {
        OnboardingInput { onboarding_done: done, tour_done: tour, skipped }
    }

    #[test]
    fn state_prefers_completion_over_skip() {
        assert_eq!(onboarding_state(false, false), "offen");
        assert_eq!(onboarding_state(false, true), "uebersprungen");
        assert_eq!(onboarding_state(true, false), "erledigt");
        assert_eq!(onboarding_state(true, true), "erledigt");
    }

    #[tokio::test]
    async fn new_user_is_open_and_tour_not_done() {
        let (state, _uid) = test_state("onb_new").await;
        let ben = add_user(&state.db, "ben").await;
        let p = progress(&state.db, ben).await;
        assert_eq!(p.state, "offen");
        assert!(!p.onboarding_done());
        assert!(!p.tour_done);
        assert_eq!(p.done_at, None);
    }

    #[tokio::test]
    async fn skip_is_saved_and_distinct_from_completion() {
        let (state, anna) = test_state("onb_skip").await;
        let db = &state.db;
        set_progress(db, anna, &input(None, None, Some(true))).await.unwrap();
        let p = progress(db, anna).await;
        assert_eq!(p.state, "uebersprungen");
        assert!(p.onboarding_done());
        assert_eq!(p.done_at, None, "Überspringen ist kein Abschluss ohne Datum");

        // Wieder anbieten: offen, Wizard erscheint beim nächsten Start.
        set_progress(db, anna, &input(None, None, Some(false))).await.unwrap();
        assert_eq!(progress(db, anna).await.state, "offen");
    }

    #[tokio::test]
    async fn completion_sets_date_and_clears_skip() {
        let (state, anna) = test_state("onb_done").await;
        let db = &state.db;
        set_progress(db, anna, &input(None, None, Some(true))).await.unwrap();
        set_progress(db, anna, &input(Some(true), None, None)).await.unwrap();
        let p = progress(db, anna).await;
        assert_eq!(p.state, "erledigt");
        assert!(p.done_at.is_some());
        // Abschluss löscht das Überspringen, damit es nach einem Zurücksetzen nicht zurückkehrt.
        set_progress(db, anna, &input(Some(false), None, None)).await.unwrap();
        let reset = progress(db, anna).await;
        assert_eq!(reset.state, "offen");
        assert_eq!(reset.done_at, None);
    }

    #[tokio::test]
    async fn offering_again_reopens_a_finished_setup() {
        let (state, _) = test_state("onb_again").await;
        let user = add_user(&state.db, "fertig").await;
        let set = |done: Option<bool>, skipped: Option<bool>| OnboardingInput { onboarding_done: done, tour_done: None, skipped };
        set_progress(&state.db, user, &set(Some(true), None)).await.unwrap();
        set_progress(&state.db, user, &set(None, Some(true))).await.unwrap();
        assert_eq!(progress(&state.db, user).await.state, "erledigt");
        set_progress(&state.db, user, &set(None, Some(false))).await.unwrap();
        assert_eq!(progress(&state.db, user).await.state, "offen");
        set_progress(&state.db, user, &set(None, Some(true))).await.unwrap();
        assert_eq!(progress(&state.db, user).await.state, "uebersprungen");
    }

    #[tokio::test]
    async fn writes_stay_with_own_user() {
        let (state, anna) = test_state("onb_iso").await;
        let db = &state.db;
        let ben = add_user(db, "ben").await;
        set_progress(db, anna, &input(Some(true), None, None)).await.unwrap();
        set_progress(db, anna, &input(None, Some(true), None)).await.unwrap();
        assert_eq!(progress(db, anna).await.state, "erledigt");
        assert!(progress(db, anna).await.tour_done);
        let other = progress(db, ben).await;
        assert_eq!(other.state, "offen");
        assert!(!other.tour_done);
    }

    #[tokio::test]
    async fn partial_update_keeps_other_flags() {
        let (state, anna) = test_state("onb_partial").await;
        let db = &state.db;
        set_progress(db, anna, &input(Some(true), None, None)).await.unwrap();
        set_progress(db, anna, &input(None, Some(true), None)).await.unwrap();
        set_progress(db, anna, &input(None, None, Some(true))).await.unwrap();
        let p = progress(db, anna).await;
        assert_eq!(p.state, "erledigt", "Überspringen ändert einen Abschluss nicht");
        assert!(p.tour_done);
    }
}
