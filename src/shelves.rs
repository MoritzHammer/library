//! Custom shelves (BookLore / Jelu style) and yearly reading goals (Tome style).

use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    error::{AppError, AppResult},
    util::{new_id, now_iso},
};

pub const DEFAULT_WISHLIST_NAME: &str = "Wunschliste";

#[derive(Debug, Serialize, Deserialize, Default, Clone, PartialEq, Eq)]
pub struct SmartShelfRule {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ownership: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_pages: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_rating: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_wishlist_rank: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub genre: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub q: Option<String>,
}

fn clean_rule_str(raw: Option<String>, treat_all_as_none: bool) -> Option<String> {
    let trimmed = raw?.trim().to_string();
    if trimmed.is_empty() {
        return None;
    }
    if treat_all_as_none && trimmed.eq_ignore_ascii_case("all") {
        return None;
    }
    Some(trimmed)
}

impl SmartShelfRule {
    pub fn parse_and_validate(raw: &str) -> AppResult<Self> {
        let parsed: SmartShelfRule = serde_json::from_str(raw)
            .map_err(|_| AppError::bad("Ungültige Filterregel (ungültiges JSON)."))?;
        parsed.normalized()
    }

    pub fn normalized(self) -> AppResult<Self> {
        let status = clean_rule_str(self.status, true).map(|s| s.to_ascii_lowercase());
        if let Some(ref s) = status {
            if !matches!(s.as_str(), "unread" | "reading" | "read" | "abandoned") {
                return Err(AppError::bad("Ungültiger Lesestatus in der Filterregel."));
            }
        }
        let ownership = clean_rule_str(self.ownership, true).map(|o| o.to_ascii_lowercase());
        if let Some(ref o) = ownership {
            if !matches!(o.as_str(), "none" | "physical" | "digital" | "both" | "library") {
                return Err(AppError::bad("Ungültige Besitzart in der Filterregel."));
            }
        }
        if let Some(p) = self.max_pages {
            if !(1..=100_000).contains(&p) {
                return Err(AppError::bad("Maximale Seitenzahl muss zwischen 1 und 100.000 liegen."));
            }
        }
        if let Some(r) = self.min_rating {
            if !(1..=10).contains(&r) {
                return Err(AppError::bad("Mindestbewertung muss zwischen 1 und 10 liegen."));
            }
        }
        if let Some(r) = self.min_wishlist_rank {
            if !(1..=10).contains(&r) {
                return Err(AppError::bad("Mindestpriorität muss zwischen 1 und 10 liegen."));
            }
        }
        let genre = clean_rule_str(self.genre, true);
        let q = clean_rule_str(self.q, false);

        let rule = Self {
            status,
            ownership,
            max_pages: self.max_pages,
            min_rating: self.min_rating,
            min_wishlist_rank: self.min_wishlist_rank,
            genre,
            q,
        };
        if rule.is_empty() {
            return Err(AppError::bad(
                "Bitte mindestens eine Filterbedingung für das intelligente Regal angeben.",
            ));
        }
        Ok(rule)
    }

    pub fn is_empty(&self) -> bool {
        self.status.is_none()
            && self.ownership.is_none()
            && self.max_pages.is_none()
            && self.min_rating.is_none()
            && self.min_wishlist_rank.is_none()
            && self.genre.is_none()
            && self.q.is_none()
    }

    pub fn matches_book(&self, book: &crate::books::BookSummary) -> bool {
        if let Some(ref status) = self.status {
            if !book.status.eq_ignore_ascii_case(status) {
                return false;
            }
        }
        if let Some(ref ownership) = self.ownership {
            let ok = match ownership.as_str() {
                "physical" => matches!(book.ownership.as_str(), "physical" | "both"),
                "digital" => matches!(book.ownership.as_str(), "digital" | "both"),
                "both" => book.ownership == "both",
                "library" => book.ownership == "library",
                "none" => book.ownership == "none",
                _ => false,
            };
            if !ok {
                return false;
            }
        }
        if let Some(max_pages) = self.max_pages {
            match book.page_count {
                Some(p) if p > 0 && p <= max_pages => {}
                _ => return false,
            }
        }
        if let Some(min_rating) = self.min_rating {
            match book.rating {
                Some(r) if r >= min_rating => {}
                _ => return false,
            }
        }
        if let Some(min_rank) = self.min_wishlist_rank {
            match book.wishlist_rank {
                Some(r) if r >= min_rank => {}
                _ => return false,
            }
        }
        if let Some(ref genre) = self.genre {
            let target = genre.trim().to_lowercase();
            if !book.genres.iter().any(|g| g.trim().to_lowercase() == target) {
                return false;
            }
        }
        if let Some(ref q) = self.q {
            let needle = q.trim().to_lowercase();
            if !needle.is_empty() {
                let mut hay = String::new();
                hay.push_str(&book.title);
                if let Some(ref sub) = book.subtitle {
                    hay.push(' ');
                    hay.push_str(sub);
                }
                for a in &book.authors {
                    hay.push(' ');
                    hay.push_str(a);
                }
                for g in &book.genres {
                    hay.push(' ');
                    hay.push_str(g);
                }
                if let Some(ref ser) = book.series {
                    hay.push(' ');
                    hay.push_str(ser);
                }
                if !hay.to_lowercase().contains(&needle) {
                    return false;
                }
            }
        }
        true
    }
}

#[derive(Debug, Serialize, Clone)]
pub struct Shelf {
    pub id: String,
    pub name: String,
    pub color: String,
    pub is_default: bool,
    pub is_pinned: bool,
    pub book_count: i64,
    pub created_at: String,
    pub filter_rule: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub book_ids: Option<Vec<String>>,
}

#[derive(Debug, FromRow)]
struct ShelfRow {
    id: String,
    name: String,
    color: String,
    is_default: bool,
    is_pinned: bool,
    book_count: i64,
    created_at: String,
    filter_rule: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct ShelfInput {
    pub name: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub is_pinned: Option<bool>,
    #[serde(default)]
    pub filter_rule: Option<String>,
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

fn evaluate_smart_shelf_row(row: ShelfRow, own_books: Option<&[crate::books::BookSummary]>) -> Shelf {
    let filter_rule = row
        .filter_rule
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if let Some(ref raw) = filter_rule {
        let matching_ids: Vec<String> = match (SmartShelfRule::parse_and_validate(raw), own_books) {
            (Ok(rule), Some(books)) => books
                .iter()
                .filter(|b| rule.matches_book(b))
                .map(|b| b.id.clone())
                .collect(),
            _ => Vec::new(),
        };
        let book_count = matching_ids.len() as i64;
        Shelf {
            id: row.id,
            name: row.name,
            color: row.color,
            is_default: row.is_default,
            is_pinned: row.is_pinned,
            book_count,
            created_at: row.created_at,
            filter_rule,
            book_ids: Some(matching_ids),
        }
    } else {
        Shelf {
            id: row.id,
            name: row.name,
            color: row.color,
            is_default: row.is_default,
            is_pinned: row.is_pinned,
            book_count: row.book_count,
            created_at: row.created_at,
            filter_rule: None,
            book_ids: None,
        }
    }
}

pub async fn list_shelves(db: &SqlitePool, user_id: i64) -> AppResult<Vec<Shelf>> {
    let _ = ensure_default_wishlist(db, user_id).await;
    let rows = sqlx::query_as::<_, ShelfRow>(
        "SELECT s.id, s.name, s.color, s.is_default, s.is_pinned, s.created_at, s.filter_rule,
                (SELECT COUNT(*) FROM shelf_books sb WHERE sb.shelf_id = s.id) AS book_count
         FROM shelves s
         WHERE s.user_id = ?
         ORDER BY s.is_pinned DESC, s.is_default DESC, s.name COLLATE NOCASE",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let has_smart = rows
        .iter()
        .any(|r| r.filter_rule.as_deref().is_some_and(|s| !s.trim().is_empty()));
    let own_books = if has_smart {
        Some(crate::books::list_own(db, user_id).await?)
    } else {
        None
    };

    Ok(rows
        .into_iter()
        .map(|row| evaluate_smart_shelf_row(row, own_books.as_deref()))
        .collect())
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
    let filter_rule = match input.filter_rule.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let rule = SmartShelfRule::parse_and_validate(raw)?;
            let serialized = serde_json::to_string(&rule)
                .map_err(|e| AppError::Internal(anyhow::anyhow!("Filterregel konnte nicht serialisiert werden: {e}")))?;
            Some(serialized)
        }
        None => None,
    };
    let is_pinned = input.is_pinned.unwrap_or_else(|| is_auto_pinned_shelf_name(&name));
    let id = new_id();
    let now = now_iso();
    let res = sqlx::query(
        "INSERT INTO shelves (id, user_id, name, color, is_default, is_pinned, filter_rule, created_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(&name)
    .bind(&color)
    .bind(is_pinned)
    .bind(&filter_rule)
    .bind(&now)
    .execute(db)
    .await;
    if let Err(err) = res {
        if err.to_string().contains("UNIQUE") {
            return Err(AppError::bad("Ein Regal mit diesem Namen existiert bereits."));
        }
        return Err(err.into());
    }

    let own_books = if filter_rule.is_some() {
        Some(crate::books::list_own(db, user_id).await?)
    } else {
        None
    };

    Ok(evaluate_smart_shelf_row(
        ShelfRow {
            id,
            name,
            color,
            is_default: false,
            is_pinned,
            book_count: 0,
            created_at: now,
            filter_rule,
        },
        own_books.as_deref(),
    ))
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
    let row = sqlx::query_as::<_, ShelfRow>(
        "SELECT s.id, s.name, s.color, s.is_default, s.is_pinned, s.created_at, s.filter_rule,
                (SELECT COUNT(*) FROM shelf_books sb WHERE sb.shelf_id = s.id) AS book_count
         FROM shelves s
         WHERE s.id = ? AND s.user_id = ?",
    )
    .bind(shelf_id)
    .bind(user_id)
    .fetch_one(db)
    .await?;

    let own_books = if row.filter_rule.as_deref().is_some_and(|s| !s.trim().is_empty()) {
        Some(crate::books::list_own(db, user_id).await?)
    } else {
        None
    };
    Ok(evaluate_smart_shelf_row(row, own_books.as_deref()))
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

    let mut tx = crate::util::begin_write(db).await?;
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
        let shelf_name: Option<String> = sqlx::query_scalar(
            "SELECT name FROM shelves WHERE id = ? AND user_id = ? AND filter_rule IS NULL",
        )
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
    let existing: Option<(String, Option<String>)> = sqlx::query_as(
        "SELECT id, filter_rule FROM shelves WHERE user_id = ? AND name = ? COLLATE NOCASE",
    )
    .bind(user_id)
    .bind(&name)
    .fetch_optional(db)
    .await?;

    let (shelf_id, created) = if let Some((id, rule)) = existing {
        if rule.as_deref().is_some_and(|s| !s.trim().is_empty()) {
            return Ok(false);
        }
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

    async fn insert_test_book(
        db: &SqlitePool,
        user_id: i64,
        title: &str,
        authors: &[&str],
        genres: &[&str],
        page_count: Option<i64>,
        series: Option<&str>,
        shared: bool,
    ) -> String {
        let input = crate::books::BookInput {
            title: title.to_string(),
            authors: authors.iter().map(|s| (*s).to_string()).collect(),
            genres: genres.iter().map(|s| (*s).to_string()).collect(),
            page_count,
            series: series.map(str::to_string),
            ..Default::default()
        };
        let mut tx = db.begin().await.unwrap();
        let bid = crate::books::insert(&mut tx, &input, user_id).await.unwrap();
        tx.commit().await.unwrap();
        if shared {
            sqlx::query("UPDATE books SET shared = 1 WHERE id = ?")
                .bind(&bid)
                .execute(db)
                .await
                .unwrap();
        }
        bid
    }

    #[tokio::test]
    async fn smart_shelf_rule_evaluation_and_auto_updates() {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('smartuser') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();

        // Book 1: matches (unread, digital, 280 pages, prio 8)
        let b1 = insert_test_book(
            &db,
            uid,
            "Kurzer Klassiker",
            &["Ursula K. Le Guin"],
            &["Sci-Fi"],
            Some(280),
            Some("Hainish"),
            false,
        )
        .await;
        crate::books::save_reading(
            &db,
            uid,
            &b1,
            crate::books::ReadingInput {
                status: "unread".into(),
                ownership: Some("digital".into()),
                wishlist_rank: Some(Some(8)),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        // Book 2: matches 'both' ownership + <= 350 pages + prio 6, initially unread
        let b2 = insert_test_book(
            &db,
            uid,
            "Solaris",
            &["Stanislaw Lem"],
            &["Sci-Fi"],
            Some(320),
            None,
            false,
        )
        .await;
        crate::books::save_reading(
            &db,
            uid,
            &b2,
            crate::books::ReadingInput {
                status: "unread".into(),
                ownership: Some("both".into()),
                wishlist_rank: Some(Some(6)),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        // Book 3: too long (500 pages) and already read with rating 9
        let b3 = insert_test_book(
            &db,
            uid,
            "Dune",
            &["Frank Herbert"],
            &["Sci-Fi", "Klassiker"],
            Some(500),
            Some("Dune"),
            false,
        )
        .await;
        crate::books::save_reading(
            &db,
            uid,
            &b3,
            crate::books::ReadingInput {
                status: "read".into(),
                ownership: Some("physical".into()),
                rating: Some(9),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        // Create smart shelf: unread + digital + <=350 pages + prio >= 6
        let smart1 = create_shelf(
            &db,
            uid,
            ShelfInput {
                name: "Kurze Digital-Prio".into(),
                filter_rule: Some(
                    r#"{"status":"unread","ownership":"digital","max_pages":350,"min_wishlist_rank":6}"#.into(),
                ),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(smart1.book_count, 2);
        let ids1 = smart1.book_ids.as_ref().unwrap();
        assert!(ids1.contains(&b1));
        assert!(ids1.contains(&b2));
        assert!(!ids1.contains(&b3));

        // Create smart shelf with min_rating, genre, and q
        let smart2 = create_shelf(
            &db,
            uid,
            ShelfInput {
                name: "Top Herbert".into(),
                filter_rule: Some(r#"{"min_rating":8,"genre":"klassiker","q":"herbert"}"#.into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(smart2.book_count, 1);
        assert_eq!(smart2.book_ids.as_ref().unwrap(), &vec![b3.clone()]);

        // Updating b2 to status='reading' automatically removes it from smart1 on next list_shelves
        crate::books::save_reading(
            &db,
            uid,
            &b2,
            crate::books::ReadingInput {
                status: "reading".into(),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        let listed = list_shelves(&db, uid).await.unwrap();
        let reloaded1 = listed.iter().find(|s| s.id == smart1.id).unwrap();
        assert_eq!(reloaded1.book_count, 1);
        assert_eq!(reloaded1.book_ids.as_ref().unwrap(), &vec![b1.clone()]);

        // Invalid rules are rejected
        assert!(create_shelf(
            &db,
            uid,
            ShelfInput {
                name: "Leer".into(),
                filter_rule: Some("{}".into()),
                ..Default::default()
            },
        )
        .await
        .is_err());
        assert!(create_shelf(
            &db,
            uid,
            ShelfInput {
                name: "Kaputt".into(),
                filter_rule: Some("{not-json".into()),
                ..Default::default()
            },
        )
        .await
        .is_err());
        assert!(create_shelf(
            &db,
            uid,
            ShelfInput {
                name: "BadPages".into(),
                filter_rule: Some(r#"{"max_pages":0}"#.into()),
                ..Default::default()
            },
        )
        .await
        .is_err());
    }

    #[tokio::test]
    async fn smart_shelf_isolation_and_manual_shelves_unchanged() {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let u1: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('alice') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();
        let u2: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('bob') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();

        // Alice owns 1 unread digital book
        let a_book = insert_test_book(&db, u1, "Alice Buch", &["Autor A"], &["Roman"], Some(200), None, false).await;
        crate::books::save_reading(
            &db,
            u1,
            &a_book,
            crate::books::ReadingInput {
                status: "unread".into(),
                ownership: Some("digital".into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        // Bob owns 1 private book and 1 shared book that both match Alice's filter rule
        let b_priv = insert_test_book(&db, u2, "Bob Privat", &["Autor B"], &["Roman"], Some(180), None, false).await;
        let b_shared = insert_test_book(&db, u2, "Bob Geteilt", &["Autor B"], &["Roman"], Some(190), None, true).await;
        for bid in [&b_priv, &b_shared] {
            crate::books::save_reading(
                &db,
                u2,
                bid,
                crate::books::ReadingInput {
                    status: "unread".into(),
                    ownership: Some("digital".into()),
                    is_private: Some(true),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        }

        // Alice creates smart shelf and manual shelf
        let smart = create_shelf(
            &db,
            u1,
            ShelfInput {
                name: "Ungelesen Digital".into(),
                filter_rule: Some(r#"{"status":"unread","ownership":"digital"}"#.into()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let manual = create_shelf(
            &db,
            u1,
            ShelfInput {
                name: "Handverlesen".into(),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        // Passing smart shelf ID into set_book_shelves must NOT create manual shelf_books entries
        let applied = set_book_shelves(&db, u1, &a_book, &[manual.id.clone(), smart.id.clone()])
            .await
            .unwrap();
        assert_eq!(applied, vec![manual.id.clone()]);

        let shelves = list_shelves(&db, u1).await.unwrap();
        let s_smart = shelves.iter().find(|s| s.id == smart.id).unwrap();
        assert_eq!(s_smart.book_count, 1);
        assert_eq!(s_smart.book_ids.as_ref().unwrap(), &vec![a_book.clone()]);
        assert!(!s_smart.book_ids.as_ref().unwrap().contains(&b_priv));
        assert!(!s_smart.book_ids.as_ref().unwrap().contains(&b_shared));

        let s_manual = shelves.iter().find(|s| s.id == manual.id).unwrap();
        assert!(s_manual.filter_rule.is_none());
        assert!(s_manual.book_ids.is_none());
        assert_eq!(s_manual.book_count, 1);

        // Pinning smart shelf preserves its evaluated book_ids and book_count
        let pinned = set_shelf_pinned(&db, u1, &smart.id, true).await.unwrap();
        assert!(pinned.is_pinned);
        assert_eq!(pinned.book_count, 1);
        assert_eq!(pinned.book_ids.as_ref().unwrap(), &vec![a_book]);
    }
}
