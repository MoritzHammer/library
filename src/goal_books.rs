//! Leseliste zum Jahresziel: konkrete Bücher, die ein Nutzer in einem Jahr lesen will.
//!
//! Ein Eintrag gilt als erledigt, wenn das Buch im Zieljahr beendet wurde
//! (Status `read` und `finished_at` im Zieljahr). Das ist dieselbe Definition
//! wie bei `goal_progress` in `stats.rs`.

use axum::{
    extract::{Path, State},
    Extension, Json,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    state::AppState,
    util::now_iso,
};

/// Obergrenze je Jahr, damit die Liste überschaubar bleibt.
const MAX_BOOKS_PER_YEAR: i64 = 200;

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct GoalBook {
    pub book_id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub page_count: Option<i64>,
    pub has_cover: bool,
    pub cover_version: i64,
    pub status: String,
    pub finished_at: Option<String>,
    pub done: bool,
}

#[derive(FromRow)]
struct GoalBookRow {
    book_id: String,
    title: String,
    authors: String,
    page_count: Option<i64>,
    has_cover: bool,
    cover_version: i64,
    status: String,
    finished_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct AddGoalBookInput {
    pub book_id: String,
}

fn check_year(year: i32) -> AppResult<()> {
    if !(1900..=2200).contains(&year) {
        return Err(AppError::bad("Ungültiges Jahr."));
    }
    Ok(())
}

fn finished_in_year(status: &str, finished_at: Option<&str>, year: i32) -> bool {
    if status != "read" {
        return false;
    }
    finished_at
        .and_then(|s| s.get(..4))
        .and_then(|p| p.parse::<i32>().ok())
        .is_some_and(|y| y == year)
}

/// Leseliste eines Jahres in gespeicherter Reihenfolge. Nur Bücher, die der
/// Nutzer (noch) öffnen darf; zurückgezogene Freigaben verschwinden still.
pub async fn list(db: &SqlitePool, user_id: i64, year: i32) -> AppResult<Vec<GoalBook>> {
    let vis = crate::visibility::accessible("b", user_id);
    let sql = format!(
        "SELECT b.id AS book_id, b.title, b.authors, b.page_count, b.has_cover, b.cover_version,
                COALESCE(rs.status, 'unread') AS status, rs.finished_at
         FROM reading_goal_books g
         JOIN books b ON b.id = g.book_id
         LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = g.user_id
         WHERE g.user_id = ? AND g.year = ? AND {vis}
         ORDER BY g.position, g.added_at"
    );
    let rows: Vec<GoalBookRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(user_id)
        .bind(year)
        .fetch_all(db)
        .await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let done = finished_in_year(&r.status, r.finished_at.as_deref(), year);
            GoalBook {
                authors: crate::books::parse_authors(&r.authors),
                book_id: r.book_id,
                title: r.title,
                page_count: r.page_count,
                has_cover: r.has_cover,
                cover_version: r.cover_version,
                status: r.status,
                finished_at: r.finished_at,
                done,
            }
        })
        .collect())
}

pub async fn add(db: &SqlitePool, user_id: i64, year: i32, book_id: &str) -> AppResult<()> {
    check_year(year)?;
    crate::visibility::ensure_accessible(db, user_id, book_id).await?;
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM reading_goal_books WHERE user_id = ? AND year = ?",
    )
    .bind(user_id)
    .bind(year)
    .fetch_one(db)
    .await?;
    if count >= MAX_BOOKS_PER_YEAR {
        return Err(AppError::bad("Die Leseliste ist voll (höchstens 200 Bücher)."));
    }
    sqlx::query(
        "INSERT INTO reading_goal_books (user_id, year, book_id, position, added_at)
         VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM reading_goal_books WHERE user_id = ? AND year = ?), ?)
         ON CONFLICT(user_id, year, book_id) DO NOTHING",
    )
    .bind(user_id)
    .bind(year)
    .bind(book_id)
    .bind(user_id)
    .bind(year)
    .bind(now_iso())
    .execute(db)
    .await?;
    Ok(())
}

pub async fn remove(db: &SqlitePool, user_id: i64, year: i32, book_id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM reading_goal_books WHERE user_id = ? AND year = ? AND book_id = ?")
        .bind(user_id)
        .bind(year)
        .bind(book_id)
        .execute(db)
        .await?;
    Ok(())
}

/// Jahre, in deren Leseliste das Buch steht (für die Buchseite).
pub async fn years_for_book(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<Vec<i32>> {
    let years: Vec<i32> = sqlx::query_scalar(
        "SELECT year FROM reading_goal_books WHERE user_id = ? AND book_id = ? ORDER BY year",
    )
    .bind(user_id)
    .bind(book_id)
    .fetch_all(db)
    .await?;
    Ok(years)
}

// ─── HANDLER ───

pub async fn list_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(year): Path<i32>,
) -> AppResult<Json<Vec<GoalBook>>> {
    check_year(year)?;
    Ok(Json(list(&state.db, user.id, year).await?))
}

pub async fn add_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(year): Path<i32>,
    Json(input): Json<AddGoalBookInput>,
) -> AppResult<Json<Vec<GoalBook>>> {
    add(&state.db, user.id, year, input.book_id.trim()).await?;
    Ok(Json(list(&state.db, user.id, year).await?))
}

pub async fn remove_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path((year, book_id)): Path<(i32, String)>,
) -> AppResult<Json<Vec<GoalBook>>> {
    check_year(year)?;
    remove(&state.db, user.id, year, &book_id).await?;
    Ok(Json(list(&state.db, user.id, year).await?))
}

pub async fn book_years_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
) -> AppResult<Json<Vec<i32>>> {
    crate::visibility::ensure_accessible(&state.db, user.id, &book_id).await?;
    Ok(Json(years_for_book(&state.db, user.id, &book_id).await?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn setup() -> (SqlitePool, i64, i64) {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();
        let a: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('anna') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();
        let b: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('ben') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();
        let now = now_iso();
        for (id, title, owner) in [("b1", "Buch A", a), ("b2", "Buch B", a), ("b3", "Buch C", a), ("x1", "Fremd", b)] {
            sqlx::query(
                "INSERT INTO books (id, title, authors, added_by, created_at, updated_at) VALUES (?, ?, '[\"Autorin\"]', ?, ?, ?)",
            )
            .bind(id)
            .bind(title)
            .bind(owner)
            .bind(&now)
            .bind(&now)
            .execute(&db)
            .await
            .unwrap();
        }
        (db, a, b)
    }

    #[tokio::test]
    async fn list_keeps_order_and_marks_done_only_in_goal_year() {
        let (db, a, _) = setup().await;
        add(&db, a, 2027, "b1").await.unwrap();
        add(&db, a, 2027, "b2").await.unwrap();
        add(&db, a, 2027, "b3").await.unwrap();
        add(&db, a, 2027, "b1").await.unwrap(); // doppelt: keine Wirkung

        sqlx::query("INSERT INTO reading_states (user_id, book_id, status, finished_at) VALUES (?, 'b1', 'read', '2027-03-04')")
            .bind(a)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO reading_states (user_id, book_id, status, finished_at) VALUES (?, 'b2', 'read', '2026-11-01')")
            .bind(a)
            .execute(&db)
            .await
            .unwrap();

        let items = list(&db, a, 2027).await.unwrap();
        let ids: Vec<&str> = items.iter().map(|i| i.book_id.as_str()).collect();
        assert_eq!(ids, ["b1", "b2", "b3"]);
        assert!(items[0].done);
        assert!(!items[1].done, "2026 beendet zählt nicht für 2027");
        assert!(!items[2].done);
        assert_eq!(items[0].authors, vec!["Autorin".to_string()]);

        assert_eq!(years_for_book(&db, a, "b1").await.unwrap(), vec![2027]);
        assert!(list(&db, a, 2028).await.unwrap().is_empty());

        remove(&db, a, 2027, "b2").await.unwrap();
        assert_eq!(list(&db, a, 2027).await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn foreign_private_books_cannot_be_added() {
        let (db, a, b) = setup().await;
        assert!(add(&db, a, 2027, "x1").await.is_err());
        add(&db, b, 2027, "x1").await.unwrap();
        // Andere Nutzer sehen fremde Listen nicht.
        assert!(list(&db, a, 2027).await.unwrap().is_empty());
        assert!(add(&db, a, 1800, "b1").await.is_err());
    }
}
