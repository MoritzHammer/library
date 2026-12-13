//! Custom shelves (BookLore / Jelu style) and yearly reading goals (Tome style).

use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    error::{AppError, AppResult},
    util::{new_id, now_iso},
};

pub const DEFAULT_WISHLIST_NAME: &str = "Wunschliste";

#[derive(Debug, Serialize, FromRow)]
pub struct Shelf {
    pub id: String,
    pub name: String,
    pub color: String,
    pub is_default: bool,
    pub is_pinned: bool,
    pub book_count: i64,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct ShelfInput {
    pub name: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub is_pinned: Option<bool>,
}

pub fn is_auto_pinned_shelf_name(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "favoriten" | "favorites" | "kindle"
    )
}

pub async fn ensure_default_wishlist(db: &SqlitePool, user_id: i64) -> AppResult<String> {
    let existing: Option<String> = sqlx::query_scalar(
        "SELECT id FROM shelves WHERE user_id = ? AND (is_default = 1 OR name = ? COLLATE NOCASE)
         ORDER BY is_default DESC, created_at ASC LIMIT 1",
    )
    .bind(user_id)
    .bind(DEFAULT_WISHLIST_NAME)
    .fetch_optional(db)
    .await?;

    if let Some(id) = existing {
        sqlx::query("UPDATE shelves SET is_default = 1 WHERE id = ? AND is_default = 0")
            .bind(&id)
            .execute(db)
            .await?;
        return Ok(id);
    }

    let id = new_id();
    let now = now_iso();
    sqlx::query(
        "INSERT OR IGNORE INTO shelves (id, user_id, name, color, is_default, is_pinned, created_at)
         VALUES (?, ?, ?, 'blue', 1, 0, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(DEFAULT_WISHLIST_NAME)
    .bind(&now)
    .execute(db)
    .await?;

    let actual: String = sqlx::query_scalar(
        "SELECT id FROM shelves WHERE user_id = ? AND name = ? COLLATE NOCASE LIMIT 1",
    )
    .bind(user_id)
    .bind(DEFAULT_WISHLIST_NAME)
    .fetch_one(db)
    .await?;
    Ok(actual)
}

pub async fn list_shelves(db: &SqlitePool, user_id: i64) -> AppResult<Vec<Shelf>> {
    let _ = ensure_default_wishlist(db, user_id).await;
    let rows = sqlx::query_as::<_, Shelf>(
        "SELECT s.id, s.name, s.color, s.is_default, s.is_pinned, s.created_at,
                (SELECT COUNT(*) FROM shelf_books sb WHERE sb.shelf_id = s.id) AS book_count
         FROM shelves s
         WHERE s.user_id = ?
         ORDER BY s.is_pinned DESC, s.is_default DESC, s.name COLLATE NOCASE",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;
    Ok(rows)
}

pub async fn create_shelf(db: &SqlitePool, user_id: i64, input: ShelfInput) -> AppResult<Shelf> {
    let name = input.name.trim().to_string();
    if name.is_empty() || name.chars().count() > 50 {
        return Err(AppError::bad("Der Regalname muss zwischen 1 und 50 Zeichen lang sein."));
    }
    let color = match input.color.as_deref().unwrap_or("ink") {
        c @ ("ink" | "red" | "blue" | "yellow" | "green") => c.to_string(),
        _ => "ink".into(),
    };
    let is_pinned = input.is_pinned.unwrap_or_else(|| is_auto_pinned_shelf_name(&name));
    let id = new_id();
    let now = now_iso();
    let res = sqlx::query(
        "INSERT INTO shelves (id, user_id, name, color, is_default, is_pinned, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(&name)
    .bind(&color)
    .bind(is_pinned)
    .bind(&now)
    .execute(db)
    .await;
    if let Err(err) = res {
        if err.to_string().contains("UNIQUE") {
            return Err(AppError::bad("Ein Regal mit diesem Namen existiert bereits."));
        }
        return Err(err.into());
    }
    Ok(Shelf { id, name, color, is_default: false, is_pinned, book_count: 0, created_at: now })
}

pub async fn set_shelf_pinned(db: &SqlitePool, user_id: i64, shelf_id: &str, pinned: bool) -> AppResult<Shelf> {
    let res = sqlx::query("UPDATE shelves SET is_pinned = ? WHERE id = ? AND user_id = ?")
        .bind(pinned)
        .bind(shelf_id)
        .bind(user_id)
        .execute(db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    let row = sqlx::query_as::<_, Shelf>(
        "SELECT s.id, s.name, s.color, s.is_default, s.is_pinned, s.created_at,
                (SELECT COUNT(*) FROM shelf_books sb WHERE sb.shelf_id = s.id) AS book_count
         FROM shelves s
         WHERE s.id = ? AND s.user_id = ?",
    )
    .bind(shelf_id)
    .bind(user_id)
    .fetch_one(db)
    .await?;
    Ok(row)
}

pub async fn delete_shelf(db: &SqlitePool, user_id: i64, shelf_id: &str) -> AppResult<()> {
    let is_def: Option<i64> = sqlx::query_scalar(
        "SELECT is_default FROM shelves WHERE id = ? AND user_id = ?",
    )
    .bind(shelf_id)
    .bind(user_id)
    .fetch_optional(db)
    .await?;
    match is_def {
        None => return Err(AppError::NotFound),
        Some(1) => return Err(AppError::bad("Das Standard-Regal „Wunschliste“ kann nicht gelöscht werden.")),
        _ => {}
    }
    sqlx::query("DELETE FROM shelves WHERE id = ? AND user_id = ?")
        .bind(shelf_id)
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}

pub fn is_kindle_shelf_name(name: &str) -> bool {
    name.trim().eq_ignore_ascii_case("kindle")
}

pub fn is_physical_shelf_name(name: &str) -> bool {
    matches!(name.trim().to_ascii_lowercase().as_str(), "physisch" | "physical")
}

/// Automatically removes `book_id` from the user's default wishlist shelf (e.g. once it exists in their library).
pub async fn remove_from_wishlist(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<()> {
    sqlx::query(
        "DELETE FROM shelf_books
         WHERE book_id = ?
           AND shelf_id IN (
               SELECT id FROM shelves
               WHERE user_id = ? AND (is_default = 1 OR LOWER(TRIM(name)) = 'wunschliste')
           )",
    )
    .bind(book_id)
    .bind(user_id)
    .execute(db)
    .await?;
    Ok(())
}

/// Automatically removes `book_id` from any "Als Nächstes" / "Up Next" shelf once reading starts or finishes.
pub async fn remove_from_up_next(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<()> {
    sqlx::query(
        "DELETE FROM shelf_books
         WHERE book_id = ?
           AND shelf_id IN (
               SELECT id FROM shelves
               WHERE user_id = ?
                 AND LOWER(TRIM(name)) IN ('als nächstes', 'als naechstes', 'up next')
           )",
    )
    .bind(book_id)
    .bind(user_id)
    .execute(db)
    .await?;
    Ok(())
}

/// Removes any book from a user's wishlist if it is already owned in their library
/// (physical, digital, both, attached file, or on the Kindle shelf).
pub async fn prune_owned_from_wishlists(db: &SqlitePool) -> AppResult<u64> {
    let res = sqlx::query(
        "DELETE FROM shelf_books
         WHERE shelf_id IN (
             SELECT id FROM shelves WHERE is_default = 1 OR LOWER(TRIM(name)) = 'wunschliste'
         )
         AND (
             EXISTS (
                 SELECT 1 FROM reading_states rs
                 JOIN shelves s ON s.id = shelf_books.shelf_id
                 WHERE rs.user_id = s.user_id
                   AND rs.book_id = shelf_books.book_id
                   AND rs.ownership IN ('physical', 'digital', 'both')
             )
             OR EXISTS (
                 SELECT 1 FROM book_files bf WHERE bf.book_id = shelf_books.book_id
             )
             OR EXISTS (
                 SELECT 1 FROM shelf_books sb2
                 JOIN shelves s2 ON s2.id = sb2.shelf_id
                 JOIN shelves sw ON sw.id = shelf_books.shelf_id
                 WHERE s2.user_id = sw.user_id
                   AND sb2.book_id = shelf_books.book_id
                   AND LOWER(TRIM(s2.name)) = 'kindle'
             )
         )",
    )
    .execute(db)
    .await?;
    Ok(res.rows_affected())
}

pub async fn set_book_shelves(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    shelf_ids: &[String],
) -> AppResult<Vec<String>> {
    crate::visibility::ensure_accessible(db, user_id, book_id).await?;

    let mut tx = db.begin().await?;
    sqlx::query(
        "DELETE FROM shelf_books WHERE book_id = ? AND shelf_id IN (SELECT id FROM shelves WHERE user_id = ?)",
    )
    .bind(book_id)
    .bind(user_id)
    .execute(&mut *tx)
    .await?;

    let mut applied = Vec::new();
    let mut attached_kindle = false;
    let mut attached_physical = false;
    let now = now_iso();
    for sid in shelf_ids {
        let shelf_name: Option<String> = sqlx::query_scalar("SELECT name FROM shelves WHERE id = ? AND user_id = ?")
            .bind(sid)
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;
        if let Some(sname) = shelf_name {
            sqlx::query("INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
                .bind(sid)
                .bind(book_id)
                .bind(&now)
                .execute(&mut *tx)
                .await?;
            if is_kindle_shelf_name(&sname) {
                attached_kindle = true;
            }
            if is_physical_shelf_name(&sname) {
                attached_physical = true;
            }
            applied.push(sid.clone());
        }
    }
    tx.commit().await?;
    if attached_physical {
        let _ = crate::books::mark_physical_owned(db, user_id, book_id).await;
    }
    if attached_kindle {
        let _ = crate::books::mark_digital_owned(db, user_id, book_id).await;
    }
    Ok(applied)
}

/// Ensures a shelf with the given name exists for the user and attaches `book_id` to it.
/// Returns `true` if a new shelf was created.
pub async fn ensure_and_attach(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    raw_name: &str,
    color: &str,
) -> AppResult<bool> {
    let name: String = raw_name.trim().chars().take(50).collect();
    if name.is_empty() {
        return Ok(false);
    }
    let existing: Option<String> = sqlx::query_scalar(
        "SELECT id FROM shelves WHERE user_id = ? AND name = ? COLLATE NOCASE",
    )
    .bind(user_id)
    .bind(&name)
    .fetch_optional(db)
    .await?;

    let (shelf_id, created) = if let Some(id) = existing {
        (id, false)
    } else {
        let valid_color = match color {
            c @ ("ink" | "red" | "blue" | "yellow" | "green") => c,
            _ => "ink",
        };
        let is_pinned = is_auto_pinned_shelf_name(&name);
        let id = new_id();
        let now = now_iso();
        sqlx::query(
            "INSERT OR IGNORE INTO shelves (id, user_id, name, color, is_pinned, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(user_id)
        .bind(&name)
        .bind(valid_color)
        .bind(is_pinned)
        .bind(&now)
        .execute(db)
        .await?;
        let actual_id: String = sqlx::query_scalar(
            "SELECT id FROM shelves WHERE user_id = ? AND name = ? COLLATE NOCASE",
        )
        .bind(user_id)
        .bind(&name)
        .fetch_one(db)
        .await?;
        let was_new = actual_id == id;
        (actual_id, was_new)
    };

    sqlx::query("INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
        .bind(&shelf_id)
        .bind(book_id)
        .bind(now_iso())
        .execute(db)
        .await?;

    if is_physical_shelf_name(&name) {
        let _ = crate::books::mark_physical_owned(db, user_id, book_id).await;
    }
    if is_kindle_shelf_name(&name) {
        let _ = crate::books::mark_digital_owned(db, user_id, book_id).await;
    }

    Ok(created)
}

// ─── YEARLY READING GOALS ───

#[derive(Debug, Serialize, Deserialize, FromRow, Clone, PartialEq, Eq)]
pub struct ReadingGoal {
    pub year: i32,
    pub target_books: Option<i64>,
    pub target_pages: Option<i64>,
    pub target_authors: Option<i64>,
    pub target_genres: Option<i64>,
    pub target_continents: Option<i64>,
    pub target_pages_per_day: Option<i64>,
    pub target_streak: Option<i64>,
    pub target_series: Option<i64>,
    pub target_backlog: Option<i64>,
    pub target_pages_per_month: Option<i64>,
    pub target_high_rated: Option<i64>,
}

#[derive(Debug, Deserialize, Default)]
pub struct GoalInput {
    #[serde(default)]
    pub target_books: Option<i64>,
    #[serde(default)]
    pub target_pages: Option<i64>,
    #[serde(default)]
    pub target_authors: Option<i64>,
    #[serde(default)]
    pub target_genres: Option<i64>,
    #[serde(default)]
    pub target_continents: Option<i64>,
    #[serde(default)]
    pub target_pages_per_day: Option<i64>,
    #[serde(default)]
    pub target_streak: Option<i64>,
    #[serde(default)]
    pub target_series: Option<i64>,
    #[serde(default)]
    pub target_backlog: Option<i64>,
    #[serde(default)]
    pub target_pages_per_month: Option<i64>,
    #[serde(default)]
    pub target_high_rated: Option<i64>,
}

pub async fn get_goal(db: &SqlitePool, user_id: i64, year: i32) -> AppResult<Option<ReadingGoal>> {
    let row = sqlx::query_as::<_, ReadingGoal>(
        "SELECT year, target_books, target_pages, target_authors, target_genres, target_continents,
                target_pages_per_day, target_streak, target_series, target_backlog,
                target_pages_per_month, target_high_rated
         FROM reading_goals WHERE user_id = ? AND year = ?",
    )
    .bind(user_id)
    .bind(year)
    .fetch_optional(db)
    .await?;
    Ok(row)
}

pub async fn save_goal(db: &SqlitePool, user_id: i64, year: i32, input: GoalInput) -> AppResult<ReadingGoal> {
    if !(1900..=2200).contains(&year) {
        return Err(AppError::bad("Ungültiges Jahr."));
    }
    let tb = input.target_books.filter(|&v| v > 0);
    let tp = input.target_pages.filter(|&v| v > 0);
    let ta = input.target_authors.filter(|&v| v > 0);
    let tg = input.target_genres.filter(|&v| v > 0);
    let tc = input.target_continents.filter(|&v| v > 0);
    let tppd = input.target_pages_per_day.filter(|&v| v > 0);
    let ts = input.target_streak.filter(|&v| v > 0);
    let tser = input.target_series.filter(|&v| v > 0);
    let tback = input.target_backlog.filter(|&v| v > 0);
    let tppm = input.target_pages_per_month.filter(|&v| v > 0);
    let thr = input.target_high_rated.filter(|&v| v > 0);
    if tb.is_none()
        && tp.is_none()
        && ta.is_none()
        && tg.is_none()
        && tc.is_none()
        && tppd.is_none()
        && ts.is_none()
        && tser.is_none()
        && tback.is_none()
        && tppm.is_none()
        && thr.is_none()
    {
        sqlx::query("DELETE FROM reading_goals WHERE user_id = ? AND year = ?")
            .bind(user_id)
            .bind(year)
            .execute(db)
            .await?;
        return Ok(ReadingGoal {
            year,
            target_books: None,
            target_pages: None,
            target_authors: None,
            target_genres: None,
            target_continents: None,
            target_pages_per_day: None,
            target_streak: None,
            target_series: None,
            target_backlog: None,
            target_pages_per_month: None,
            target_high_rated: None,
        });
    }
    sqlx::query(
        "INSERT INTO reading_goals
            (user_id, year, target_books, target_pages, target_authors, target_genres, target_continents,
             target_pages_per_day, target_streak, target_series, target_backlog, target_pages_per_month,
             target_high_rated, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, year) DO UPDATE SET
            target_books = excluded.target_books,
            target_pages = excluded.target_pages,
            target_authors = excluded.target_authors,
            target_genres = excluded.target_genres,
            target_continents = excluded.target_continents,
            target_pages_per_day = excluded.target_pages_per_day,
            target_streak = excluded.target_streak,
            target_series = excluded.target_series,
            target_backlog = excluded.target_backlog,
            target_pages_per_month = excluded.target_pages_per_month,
            target_high_rated = excluded.target_high_rated,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(year)
    .bind(tb)
    .bind(tp)
    .bind(ta)
    .bind(tg)
    .bind(tc)
    .bind(tppd)
    .bind(ts)
    .bind(tser)
    .bind(tback)
    .bind(tppm)
    .bind(thr)
    .bind(now_iso())
    .execute(db)
    .await?;
    Ok(ReadingGoal {
        year,
        target_books: tb,
        target_pages: tp,
        target_authors: ta,
        target_genres: tg,
        target_continents: tc,
        target_pages_per_day: tppd,
        target_streak: ts,
        target_series: tser,
        target_backlog: tback,
        target_pages_per_month: tppm,
        target_high_rated: thr,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    #[tokio::test]
    async fn save_and_get_extra_goal_targets() {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('goaluser') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();

        let saved = save_goal(
            &db,
            uid,
            2026,
            GoalInput {
                target_books: Some(24),
                target_pages: Some(0),
                target_authors: None,
                target_genres: Some(-3),
                target_continents: Some(2),
                target_pages_per_day: Some(35),
                target_streak: Some(30),
                target_series: Some(3),
                target_backlog: Some(5),
                target_pages_per_month: Some(900),
                target_high_rated: Some(8),
            },
        )
        .await
        .unwrap();

        assert_eq!(saved.target_books, Some(24));
        assert_eq!(saved.target_pages, None);
        assert_eq!(saved.target_genres, None);
        assert_eq!(saved.target_continents, Some(2));
        assert_eq!(saved.target_pages_per_day, Some(35));
        assert_eq!(saved.target_streak, Some(30));
        assert_eq!(saved.target_series, Some(3));
        assert_eq!(saved.target_backlog, Some(5));
        assert_eq!(saved.target_pages_per_month, Some(900));
        assert_eq!(saved.target_high_rated, Some(8));

        let loaded = get_goal(&db, uid, 2026).await.unwrap().expect("goal should exist");
        assert_eq!(loaded, saved);

        // Clearing all targets deletes the row.
        let cleared = save_goal(
            &db,
            uid,
            2026,
            GoalInput {
                target_pages_per_day: Some(0),
                target_streak: Some(-1),
                ..GoalInput::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(cleared.target_pages_per_day, None);
        assert_eq!(cleared.target_streak, None);
        assert!(get_goal(&db, uid, 2026).await.unwrap().is_none());
    }
}
