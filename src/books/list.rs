use sqlx::{FromRow, SqlitePool};

use crate::error::{AppError, AppResult};

use super::*;

const LIST_SEP: &str = "\u{1f}";

#[derive(FromRow)]
struct SummaryRow {
    id: String,
    title: String,
    subtitle: Option<String>,
    authors: String,
    isbn13: Option<String>,
    page_count: Option<i64>,
    page_count_source: Option<String>,
    published_date: Option<String>,
    language: Option<String>,
    series: Option<String>,
    series_index: Option<f64>,
    has_cover: bool,
    cover_version: i64,
    added_at: String,
    created_at: String,
    owner_id: Option<i64>,
    owner_name: Option<String>,
    shared: bool,
    status: Option<String>,
    ownership: Option<String>,
    rating: Option<i64>,
    current_page: Option<i64>,
    current_chapter: Option<i64>,
    started_at: Option<String>,
    finished_at: Option<String>,
    is_private: Option<bool>,
    wishlist_rank: Option<i64>,
    library_due_at: Option<String>,
    lent_to: Option<String>,
    lent_at: Option<String>,
    plan_target_date: Option<String>,
    plan_paused: Option<bool>,
    read_count: i64,
    genres: Option<String>,
    formats: Option<String>,
    epub_file_id: Option<String>,
    shelf_ids: Option<String>,
    tags: Option<String>,
}

impl SummaryRow {
    fn into_summary(self, user_id: i64, kindle_shelf_ids: &[String]) -> BookSummary {
        let mut formats: Vec<String> = self
            .formats
            .map(|f| f.split(',').map(str::to_string).collect())
            .unwrap_or_default();
        formats.sort();
        formats.dedup();
        let shelf_ids: Vec<String> = self
            .shelf_ids
            .map(|s| s.split(LIST_SEP).map(str::to_string).collect())
            .unwrap_or_default();
        let in_kindle = shelf_ids.iter().any(|sid| kindle_shelf_ids.iter().any(|k| k == sid));
        let is_digital = !formats.is_empty() || in_kindle;
        let ownership = match self.ownership.as_deref().unwrap_or("none") {
            "both" => "both".to_string(),
            "physical" if is_digital => "both".to_string(),
            "physical" => "physical".to_string(),
            "digital" => "digital".to_string(),
            "library" => "library".to_string(),
            _ if is_digital => "digital".to_string(),
            _ => "none".to_string(),
        };
        BookSummary {
            id: self.id,
            title: self.title,
            subtitle: self.subtitle,
            authors: parse_authors(&self.authors),
            isbn13: self.isbn13,
            page_count: self.page_count,
            page_count_source: self.page_count_source,
            published_date: self.published_date,
            language: self.language,
            series: self.series,
            series_index: self.series_index,
            has_cover: self.has_cover,
            cover_version: self.cover_version,
            genres: self.genres.map(|g| g.split(LIST_SEP).map(str::to_string).collect()).unwrap_or_default(),
            formats,
            epub_file_id: self.epub_file_id,
            shelf_ids,
            tags: self
                .tags
                .as_deref()
                .and_then(|t| serde_json::from_str::<Vec<crate::tags::BookTag>>(t).ok())
                .unwrap_or_default(),
            status: self.status.unwrap_or_else(|| "unread".into()),
            ownership,
            rating: self.rating,
            current_page: self.current_page,
            current_chapter: self.current_chapter,
            started_at: self.started_at,
            finished_at: self.finished_at,
            is_private: self.is_private.unwrap_or(false),
            wishlist_rank: self.wishlist_rank,
            library_due_at: self.library_due_at,
            lent_to: self.lent_to,
            lent_at: self.lent_at,
            plan_target_date: self.plan_target_date,
            plan_paused: self.plan_paused.unwrap_or(false),
            read_count: self.read_count,
            added_at: self.added_at,
            created_at: self.created_at,
            owner_id: self.owner_id,
            owner_name: self.owner_name,
            is_shared: self.shared,
            is_mine: self.owner_id == Some(user_id),
            reading_time: None,
            work_id: None,
            work_size: None,
        }
    }
}

async fn kindle_shelf_ids(db: &SqlitePool, user_id: i64) -> AppResult<Vec<String>> {
    Ok(sqlx::query_scalar(
        "SELECT id FROM shelves WHERE user_id = ? AND LOWER(TRIM(name)) = 'kindle'",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?)
}

/// Wandelt Zeilen um und markiert die Bücher des anfragenden Nutzers.
fn into_summaries(rows: Vec<SummaryRow>, user_id: i64, kindle_ids: &[String]) -> Vec<BookSummary> {
    rows.into_iter()
        .map(|r| r.into_summary(user_id, kindle_ids))
        .collect()
}

#[derive(FromRow)]
struct DetailExtra {
    description: Option<String>,
    publisher: Option<String>,
    isbn10: Option<String>,
    notes: Option<String>,
    updated_at: String,
    internal_visibility: String,
}

const SUMMARY_SELECT: &str = "
    SELECT b.id, b.title, b.subtitle, b.authors, b.isbn13, b.page_count, b.page_count_source, b.published_date,
           b.language, b.series, b.series_index, b.has_cover, b.cover_version,
           COALESCE(b.added_at, substr(b.created_at, 1, 10)) AS added_at,
           b.created_at,
           b.added_by AS owner_id,
           COALESCE(NULLIF(TRIM(u.display_name), ''), u.username) AS owner_name,
           b.shared AS shared,
           rs.status, rs.ownership, rs.rating, rs.current_page, rs.current_chapter,
           rs.started_at, rs.finished_at, rs.is_private, rs.wishlist_rank,
           rs.library_due_at, rs.lent_to, rs.lent_at,
           rs.plan_target_date, rs.plan_paused,
           (SELECT COUNT(*) FROM reading_sessions rses WHERE rses.book_id = b.id AND rses.user_id = ?) AS read_count,
           (SELECT group_concat(g.name, char(31)) FROM book_genres bg JOIN genres g ON g.id = bg.genre_id
             WHERE bg.book_id = b.id) AS genres,
           (SELECT group_concat(f.format) FROM book_files f WHERE f.book_id = b.id) AS formats,
           (SELECT f.id FROM book_files f WHERE f.book_id = b.id AND LOWER(f.format) = 'epub' ORDER BY f.id ASC LIMIT 1) AS epub_file_id,
           (SELECT group_concat(sb.shelf_id, char(31)) FROM shelf_books sb
              JOIN shelves s ON s.id = sb.shelf_id
             WHERE sb.book_id = b.id AND s.user_id = ?) AS shelf_ids,
           (SELECT json_group_array(json_object('id', t.id, 'name', t.name, 'color', t.color))
              FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
             WHERE bt.book_id = b.id AND t.user_id = ?) AS tags
    FROM books b
    LEFT JOIN users u ON u.id = b.added_by
    LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?";

/// Bibliotheksliste nach Filterwahl. Standard (`Scope::Mine`): nur eigene Bücher.
/// `owner_id` schränkt zusätzlich auf einen Besitzer ein, bleibt aber auf sichtbare Bücher begrenzt.
pub async fn list(db: &SqlitePool, user_id: i64, scope: crate::visibility::Scope, owner_id: Option<i64>) -> AppResult<Vec<BookSummary>> {
    let mut cond = crate::visibility::scope_clause(scope, "b", user_id);
    if let Some(o) = owner_id {
        cond.push_str(&format!(" AND b.added_by = {o}"));
    }
    let sql = format!(
        "{SUMMARY_SELECT} WHERE {cond} ORDER BY COALESCE(b.added_at, substr(b.created_at, 1, 10)) DESC, b.created_at DESC"
    );
    let rows: Vec<SummaryRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(user_id)
        .bind(user_id)
        .bind(user_id)
        .bind(user_id)
        .fetch_all(db)
        .await?;
    let kindle_ids = if rows.is_empty() {
        Vec::new()
    } else {
        kindle_shelf_ids(db, user_id).await?
    };
    let mut out = into_summaries(rows, user_id, &kindle_ids);
    crate::works::attach(db, user_id, &mut out).await?;
    Ok(out)
}

/// Eigene Bücher des Nutzers (für Statistik, Empfehlungen, Serienabgleich, Exporte).
pub async fn list_own(db: &SqlitePool, user_id: i64) -> AppResult<Vec<BookSummary>> {
    list(db, user_id, crate::visibility::Scope::Mine, None).await
}

/// Einzelnes Buch; 404, wenn es für den Nutzer weder eigen noch freigegeben ist.
pub async fn summary(db: &SqlitePool, user_id: i64, id: &str) -> AppResult<BookSummary> {
    let sql = format!("{SUMMARY_SELECT} WHERE b.id = ? AND {}", crate::visibility::accessible("b", user_id));
    let row: Option<SummaryRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(user_id)
        .bind(user_id)
        .bind(user_id)
        .bind(user_id)
        .bind(id)
        .fetch_optional(db)
        .await?;
    let Some(r) = row else {
        return Err(AppError::NotFound);
    };
    let kindle_ids = if r.shelf_ids.is_some() {
        kindle_shelf_ids(db, user_id).await?
    } else {
        Vec::new()
    };
    let mut out = vec![r.into_summary(user_id, &kindle_ids)];
    crate::works::attach(db, user_id, &mut out).await?;
    Ok(out.remove(0))
}

pub async fn detail(db: &SqlitePool, user_id: i64, id: &str) -> AppResult<BookDetail> {
    let summary = summary(db, user_id, id).await?;
    let extra: DetailExtra = sqlx::query_as(
        "SELECT b.description, b.publisher, b.isbn10, rs.notes, b.updated_at, b.internal_visibility
         FROM books b LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
         WHERE b.id = ?",
    )
    .bind(user_id)
    .bind(id)
    .fetch_one(db)
    .await?;
    let files: Vec<BookFile> = sqlx::query_as(
        "SELECT id, format, original_name, file_size, uploaded_at,
                original_path IS NOT NULL AS has_original, metadata_written_at, repaired_at
         FROM book_files WHERE book_id = ? ORDER BY uploaded_at",
    )
    .bind(id)
    .fetch_all(db)
    .await?;

    let rating_history: Vec<RatingHistoryEntry> = sqlx::query_as(
        "SELECT id, rating, changed_at FROM rating_history
         WHERE user_id = ? AND book_id = ?
         ORDER BY changed_at DESC, id DESC
         LIMIT 50",
    )
    .bind(user_id)
    .bind(id)
    .fetch_all(db)
    .await?;

    let sessions: Vec<ReadingSession> = sqlx::query_as(
        "SELECT id, started_at, finished_at, rating, notes, created_at FROM reading_sessions
         WHERE user_id = ? AND book_id = ?
         ORDER BY COALESCE(finished_at, started_at, substr(created_at, 1, 10)) DESC, created_at DESC",
    )
    .bind(user_id)
    .bind(id)
    .fetch_all(db)
    .await?;

    let quotes = crate::quotes::list_for_book(db, user_id, id).await?;

    let series_books = if let Some(series) = &summary.series {
        // Nur Bücher desselben Besitzers, die der Nutzer auch sehen darf.
        let sql = format!(
            "{SUMMARY_SELECT} WHERE b.series = ? COLLATE NOCASE AND b.id != ?
               AND b.added_by IS ? AND {}
             ORDER BY COALESCE(b.series_index, 9999), b.title COLLATE NOCASE",
            crate::visibility::accessible("b", user_id)
        );
        let rows: Vec<SummaryRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
            .bind(user_id)
            .bind(user_id)
            .bind(user_id)
            .bind(user_id)
            .bind(series)
            .bind(id)
            .bind(summary.owner_id)
            .fetch_all(db)
            .await?;
        let kindle_ids = if rows.is_empty() {
            Vec::new()
        } else {
            kindle_shelf_ids(db, user_id).await?
        };
        into_summaries(rows, user_id, &kindle_ids)
    } else {
        Vec::new()
    };

    let suggested_by: Vec<BookSuggestionOrigin> = sqlx::query_as(
        "SELECT suggester_name, message, created_at
         FROM book_suggestions
         WHERE accepted_book_id = ? AND target_user_id = ? AND status = 'accepted'
         ORDER BY created_at ASC",
    )
    .bind(id)
    .bind(user_id)
    .fetch_all(db)
    .await
    .unwrap_or_default();

    Ok(BookDetail {
        summary,
        description: extra.description,
        publisher: extra.publisher,
        isbn10: extra.isbn10,
        notes: extra.notes,
        updated_at: extra.updated_at,
        files,
        series_books,
        rating_history,
        sessions,
        quotes,
        suggested_by,
        internal_visibility: extra.internal_visibility,
    })
}

/// ISBN-Suche nur in den eigenen Büchern: Ein Buch eines anderen Nutzers ist kein Duplikat.
pub async fn find_by_isbn(db: &SqlitePool, user_id: i64, isbn13: &str) -> AppResult<Option<String>> {
    let sql = format!("SELECT id FROM books b WHERE b.isbn13 = ? AND {} LIMIT 1", crate::visibility::own("b", user_id));
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(sql.as_str())).bind(isbn13).fetch_optional(db).await?)
}
