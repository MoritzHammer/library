//! Top 10 des Jahres: je Nutzer und Lesejahr bis zu zehn Bücher in eigener Reihenfolge.
//!
//! Wählbar ist, was in dem Jahr beendet wurde. Es zählen der aktuelle Lesestand und frühere
//! Lesedurchgänge, ein erneut gelesenes Buch steht also in jedem seiner Jahre zur Wahl.

use axum::{
    extract::{Path, State},
    http::StatusCode,
    Extension, Json,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    state::AppState,
    util::begin_write,
};

const MAX: usize = 10;

#[derive(Debug, Serialize)]
pub struct TopBook {
    pub year: i64,
    /// Platz 1 bis 10, `null` für Bücher, die nur zur Auswahl stehen.
    pub position: Option<i64>,
    pub id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub has_cover: bool,
    pub cover_version: i64,
    pub rating: Option<i64>,
}

#[derive(FromRow)]
struct TopBookRow {
    year: i64,
    position: Option<i64>,
    id: String,
    title: String,
    authors: String,
    has_cover: bool,
    cover_version: i64,
    rating: Option<i64>,
}

#[derive(Deserialize)]
pub struct Choice {
    /// Die ganze Auswahl in der gewünschten Reihenfolge.
    pub book_ids: Vec<String>,
}

/// Beendete Bücher eines Nutzers mit Jahr, jedes je Jahr einmal.
fn finished(user_id: i64) -> String {
    format!(
        "SELECT book_id, CAST(substr(finished_at, 1, 4) AS INTEGER) AS year FROM reading_states
          WHERE user_id = {user_id} AND status = 'read' AND finished_at IS NOT NULL
         UNION
         SELECT book_id, CAST(substr(finished_at, 1, 4) AS INTEGER) FROM reading_sessions
          WHERE user_id = {user_id} AND finished_at IS NOT NULL"
    )
}

/// Alle wählbaren Bücher, je Jahr zuerst die Plätze, dann der Rest nach Bewertung.
/// Verschwindet das Enddatum, verschwindet auch der Platz. Kommt es zurück, ist er wieder da.
pub async fn list(db: &SqlitePool, user_id: i64) -> AppResult<Vec<TopBook>> {
    let sql = format!(
        "SELECT f.year, t.position, b.id, b.title, b.authors, b.has_cover, b.cover_version, rs.rating
         FROM ({}) f
         JOIN books b ON b.id = f.book_id
         LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = {user_id}
         LEFT JOIN top_ten t ON t.book_id = b.id AND t.year = f.year AND t.user_id = {user_id}
         WHERE {}
         ORDER BY f.year DESC, t.position IS NULL, t.position, COALESCE(rs.rating, 0) DESC, b.title COLLATE NOCASE, b.id",
        finished(user_id),
        crate::visibility::accessible("b", user_id),
    );
    let rows: Vec<TopBookRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str())).fetch_all(db).await?;
    Ok(rows
        .into_iter()
        .map(|r| TopBook {
            year: r.year,
            position: r.position,
            id: r.id,
            title: r.title,
            authors: crate::books::parse_authors(&r.authors),
            has_cover: r.has_cover,
            cover_version: r.cover_version,
            rating: r.rating,
        })
        .collect())
}

/// Ersetzt die Auswahl eines Jahres. „Rückgängig“ schickt einfach die alte noch einmal.
pub async fn replace(db: &SqlitePool, user_id: i64, year: i64, ids: &[String]) -> AppResult<()> {
    if ids.len() > MAX {
        return Err(AppError::bad("Es gibt nur zehn Plätze."));
    }
    if ids.iter().enumerate().any(|(i, id)| ids[..i].contains(id)) {
        return Err(AppError::bad("Dieses Buch ist schon dabei."));
    }
    let insert = format!(
        "INSERT INTO top_ten (user_id, year, book_id, position)
         SELECT {user_id}, f.year, b.id, ? FROM ({}) f JOIN books b ON b.id = f.book_id
         WHERE f.year = ? AND b.id = ? AND {}",
        finished(user_id),
        crate::visibility::accessible("b", user_id),
    );
    let mut tx = begin_write(db).await?;
    sqlx::query("DELETE FROM top_ten WHERE user_id = ? AND year = ?").bind(user_id).bind(year).execute(&mut *tx).await?;
    for (position, id) in (1_i64..).zip(ids) {
        let done = sqlx::query(sqlx::AssertSqlSafe(insert.as_str())).bind(position).bind(year).bind(id).execute(&mut *tx).await?;
        if done.rows_affected() == 0 {
            return Err(AppError::bad("Dieses Buch hast du in dem Jahr nicht beendet."));
        }
    }
    tx.commit().await?;
    Ok(())
}

// ─── HANDLER ───

pub async fn list_handler(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> AppResult<Json<Vec<TopBook>>> {
    Ok(Json(list(&state.db, user.id).await?))
}

pub async fn replace_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(year): Path<i64>,
    Json(input): Json<Choice>,
) -> AppResult<StatusCode> {
    replace(&state.db, user.id, year, &input.book_ids).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::test_state;

    async fn add_book(db: &SqlitePool, owner: i64, id: &str) {
        sqlx::query("INSERT INTO books (id, title, authors, added_by) VALUES (?, ?, '[\"Autorin\"]', ?)")
            .bind(id)
            .bind(id)
            .bind(owner)
            .execute(db)
            .await
            .unwrap();
    }

    async fn finish(db: &SqlitePool, user: i64, id: &str, day: Option<&str>) {
        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, finished_at) VALUES (?, ?, 'read', ?)
             ON CONFLICT(user_id, book_id) DO UPDATE SET finished_at = excluded.finished_at",
        )
        .bind(user)
        .bind(id)
        .bind(day)
        .execute(db)
        .await
        .unwrap();
    }

    async fn choose(db: &SqlitePool, user: i64, year: i64, ids: &[&str]) -> bool {
        let ids: Vec<String> = ids.iter().map(|s| s.to_string()).collect();
        replace(db, user, year, &ids).await.is_ok()
    }

    async fn places(db: &SqlitePool, user: i64) -> Vec<(i64, String)> {
        list(db, user).await.unwrap().into_iter().filter(|b| b.position.is_some()).map(|b| (b.year, b.id)).collect()
    }

    fn own(year: i64, ids: &[&str]) -> Vec<(i64, String)> {
        ids.iter().map(|id| (year, id.to_string())).collect()
    }

    #[tokio::test]
    async fn at_most_ten_books_of_that_year_in_own_order() {
        let (state, uid) = test_state("topten_places").await;
        let db = &state.db;
        let ids: Vec<String> = (1..=11).map(|i| format!("b{i}")).collect();
        for id in &ids {
            add_book(db, uid, id).await;
            finish(db, uid, id, Some("2026-01-02")).await;
        }
        add_book(db, uid, "alt").await;
        finish(db, uid, "alt", Some("2025-01-02")).await;
        let ten = ["b10", "b1", "b9", "b2", "b8", "b3", "b7", "b4", "b6", "b5"];
        assert!(choose(db, uid, 2026, &ten).await);
        assert!(choose(db, uid, 2025, &["alt"]).await);
        let expected = [own(2026, &ten), own(2025, &["alt"])].concat();
        assert_eq!(places(db, uid).await, expected);

        let all: Vec<&str> = ids.iter().map(String::as_str).collect();
        for (year, bad) in [(2026, all.as_slice()), (2026, &["b1", "b1"]), (2026, &["b1", "alt"]), (2025, &["b1"]), (2026, &["fehlt"])] {
            assert!(!choose(db, uid, year, bad).await, "{year} {bad:?}");
        }
        assert_eq!(places(db, uid).await, expected, "abgelehnte Auswahl ändert nichts");
    }

    #[tokio::test]
    async fn other_users_neither_see_nor_change_the_list() {
        let (state, uid) = test_state("topten_users").await;
        let db = &state.db;
        let ben: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('ben') RETURNING id").fetch_one(db).await.unwrap();
        add_book(db, uid, "b1").await;
        finish(db, uid, "b1", Some("2026-01-02")).await;
        assert!(choose(db, uid, 2026, &["b1"]).await);
        assert!(list(db, ben).await.unwrap().is_empty());
        // Auch mit eigenem Lesestand bleibt ein fremdes, privates Buch unsichtbar.
        finish(db, ben, "b1", Some("2026-01-02")).await;
        assert!(list(db, ben).await.unwrap().is_empty());
        assert!(!choose(db, ben, 2026, &["b1"]).await);
        assert!(choose(db, ben, 2026, &[]).await);
        assert_eq!(places(db, uid).await, own(2026, &["b1"]));
    }

    #[tokio::test]
    async fn place_follows_finish_date_and_rereads_count_in_both_years() {
        let (state, uid) = test_state("topten_dates").await;
        let db = &state.db;
        add_book(db, uid, "b1").await;
        finish(db, uid, "b1", Some("2026-01-02")).await;
        assert!(choose(db, uid, 2026, &["b1"]).await);
        finish(db, uid, "b1", None).await;
        assert!(list(db, uid).await.unwrap().is_empty());
        finish(db, uid, "b1", Some("2026-03-04")).await;
        assert_eq!(places(db, uid).await, own(2026, &["b1"]));

        for (id, day) in [("s1", "2024-05-06"), ("s2", "2026-03-04")] {
            sqlx::query("INSERT INTO reading_sessions (id, user_id, book_id, finished_at, created_at) VALUES (?, ?, 'b1', ?, '')")
                .bind(id)
                .bind(uid)
                .bind(day)
                .execute(db)
                .await
                .unwrap();
        }
        let years: Vec<i64> = list(db, uid).await.unwrap().iter().map(|b| b.year).collect();
        assert_eq!(years, [2026, 2024], "je Jahr einmal");
        assert!(choose(db, uid, 2024, &["b1"]).await);
    }

    #[tokio::test]
    async fn merge_hands_the_place_over() {
        let (state, uid) = test_state("topten_merge").await;
        let db = &state.db;
        for id in ["keep", "drop", "rest"] {
            add_book(db, uid, id).await;
            finish(db, uid, id, Some("2026-01-02")).await;
        }
        assert!(choose(db, uid, 2026, &["drop", "rest"]).await);
        crate::books::merge_books(&state, uid, "keep", "drop").await.unwrap();
        assert_eq!(places(db, uid).await, own(2026, &["keep", "rest"]));
    }
}
