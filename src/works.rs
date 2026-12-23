//! Werke (T16): Ausgaben desselben Werks zusammenfassen, ohne Bücher zu verschmelzen.
//!
//! Regeln:
//! - Ein Buch-Datensatz bleibt eine Ausgabe (Datei, ISBN, Lesedurchgänge, Notizen, Zitate,
//!   Regale und Tags bleiben unberührt). Die Gruppe `works` ist nur eine Zuordnung je Nutzer.
//! - Verbunden werden ausschließlich eigene Bücher (`books.added_by`). Geteilte Bücher anderer
//!   landen daher nie in fremden Gruppen; Lesen und Anzeige filtern zusätzlich auf eigene Bücher.
//! - Vorschläge ("Gehört zum selben Werk?") werden nie automatisch verbunden. Abgelehnte Paare
//!   stehen in `work_rejections` und kommen nicht wieder.
//! - Eine Gruppe mit weniger als zwei Ausgaben löst sich per Trigger (Migration 0038) auf.
//! - Zählregeln: Statistik und Jahresziele zählen weiterhin Lesedurchgänge je Buch. Bestenlisten
//!   werten ein Werk als vorhanden, wenn eine seiner Ausgaben in der Bibliothek steht.

use std::collections::HashMap;

use axum::{
    extract::{Extension, Path, State},
    http::StatusCode,
    Json,
};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::{
    auth::CurrentUser,
    booklists::{canon_key, match_key},
    books::{parse_authors, BookSummary},
    error::{AppError, AppResult},
    state::AppState,
    util::{new_id, now_iso},
    visibility,
};

/// Eine Ausgabe in der Gruppe oder als Vorschlag.
#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct EditionCard {
    pub id: String,
    pub title: String,
    pub subtitle: Option<String>,
    pub authors: Vec<String>,
    pub language: Option<String>,
    pub formats: Vec<String>,
    pub ownership: String,
    pub status: String,
    pub has_cover: bool,
    pub cover_version: i64,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct WorkSuggestion {
    pub edition: EditionCard,
    pub reason: String,
}

/// Antwort für die Detailseite: die Gruppe des Buchs und offene Vorschläge.
#[derive(Debug, Serialize, Clone, PartialEq, Eq, Default)]
pub struct WorkView {
    pub work_id: Option<String>,
    /// Alle Ausgaben der Gruppe inklusive des angefragten Buchs, nach Titel sortiert.
    pub editions: Vec<EditionCard>,
    pub suggestions: Vec<WorkSuggestion>,
}

#[derive(Deserialize)]
pub struct LinkBody {
    pub book_id: String,
}

#[derive(Deserialize)]
pub struct RejectBody {
    pub book_a: String,
    pub book_b: String,
}

const EDITION_SELECT: &str = "
    SELECT b.id, b.title, b.subtitle, b.authors, b.language, b.has_cover, b.cover_version,
           (SELECT group_concat(f.format) FROM book_files f WHERE f.book_id = b.id) AS formats,
           COALESCE(rs.status, 'unread') AS status,
           COALESCE(rs.ownership, 'none') AS ownership
    FROM books b
    LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?";

type EditionRow = (
    String,
    String,
    Option<String>,
    String,
    Option<String>,
    bool,
    i64,
    Option<String>,
    String,
    String,
);

fn edition_from_row(row: EditionRow) -> EditionCard {
    let mut formats: Vec<String> = row
        .7
        .map(|f| f.split(',').map(str::to_string).collect())
        .unwrap_or_default();
    formats.sort();
    formats.dedup();
    EditionCard {
        id: row.0,
        title: row.1,
        subtitle: row.2,
        authors: parse_authors(&row.3),
        language: row.4,
        has_cover: row.5,
        cover_version: row.6,
        formats,
        status: row.8,
        ownership: row.9,
    }
}

/// Eigene Ausgaben eines Nutzers zu einer Liste von Buch-IDs (eine Abfrage).
async fn load_editions(db: &SqlitePool, user_id: i64, ids: &[String]) -> AppResult<Vec<EditionCard>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = vec!["?"; ids.len()].join(", ");
    let sql = format!(
        "{EDITION_SELECT} WHERE b.added_by = ? AND b.id IN ({placeholders}) ORDER BY b.title COLLATE NOCASE"
    );
    let mut query = sqlx::query_as::<_, EditionRow>(sqlx::AssertSqlSafe(sql.as_str())).bind(user_id).bind(user_id);
    for id in ids {
        query = query.bind(id);
    }
    Ok(query.fetch_all(db).await?.into_iter().map(edition_from_row).collect())
}

/// Setzt `work_id` und `work_size` auf den Listeneinträgen des Nutzers (eine Abfrage, kein N+1).
pub async fn attach(db: &SqlitePool, user_id: i64, books: &mut [BookSummary]) -> AppResult<()> {
    if books.is_empty() {
        return Ok(());
    }
    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT wb.book_id, wb.work_id,
                (SELECT COUNT(*) FROM work_books w2 WHERE w2.work_id = wb.work_id AND w2.user_id = wb.user_id)
         FROM work_books wb WHERE wb.user_id = ?",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;
    let map: HashMap<String, (String, i64)> = rows
        .into_iter()
        .map(|(book_id, work_id, size)| (book_id, (work_id, size)))
        .collect();
    for book in books.iter_mut().filter(|b| b.is_mine) {
        if let Some((work_id, size)) = map.get(&book.id) {
            book.work_id = Some(work_id.clone());
            book.work_size = Some(*size);
        }
    }
    Ok(())
}

/// Liefert die Gruppe eines eigenen Buchs samt offenen Vorschlägen.
pub async fn view(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<WorkView> {
    let work_id: Option<String> = sqlx::query_scalar(
        "SELECT wb.work_id FROM work_books wb JOIN books b ON b.id = wb.book_id
         WHERE wb.user_id = ? AND wb.book_id = ? AND b.added_by = ?",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(user_id)
    .fetch_optional(db)
    .await?;

    let mut out = WorkView {
        work_id: work_id.clone(),
        ..WorkView::default()
    };
    if let Some(work_id) = &work_id {
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT wb.book_id FROM work_books wb JOIN books b ON b.id = wb.book_id
             WHERE wb.user_id = ? AND wb.work_id = ? AND b.added_by = ?",
        )
        .bind(user_id)
        .bind(work_id)
        .bind(user_id)
        .fetch_all(db)
        .await?;
        out.editions = load_editions(db, user_id, &ids).await?;
    }
    out.suggestions = suggestions(db, user_id, book_id).await?;
    Ok(out)
}

/// Vorschläge: eigene Bücher mit gleichem Titel- und Autorenschlüssel (inkl. Alias-Tabelle),
/// die noch nicht in derselben Gruppe stehen und nicht abgelehnt wurden.
async fn suggestions(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<Vec<WorkSuggestion>> {
    let base: Option<(String, String)> =
        sqlx::query_as("SELECT title, authors FROM books WHERE id = ? AND added_by = ?")
            .bind(book_id)
            .bind(user_id)
            .fetch_optional(db)
            .await?;
    let Some((title, authors)) = base else {
        return Ok(Vec::new());
    };
    let Some(author) = parse_authors(&authors).into_iter().next() else {
        return Ok(Vec::new());
    };
    let key = canon_key(&match_key(&title, &author));

    let others: Vec<(String, String, String)> =
        sqlx::query_as("SELECT id, title, authors FROM books WHERE added_by = ? AND id != ?")
            .bind(user_id)
            .bind(book_id)
            .fetch_all(db)
            .await?;
    let memberships: HashMap<String, String> = sqlx::query_as::<_, (String, String)>(
        "SELECT book_id, work_id FROM work_books WHERE user_id = ?",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?
    .into_iter()
    .collect();
    let rejected: Vec<(String, String)> = sqlx::query_as(
        "SELECT book_a, book_b FROM work_rejections WHERE user_id = ? AND (book_a = ? OR book_b = ?)",
    )
    .bind(user_id)
    .bind(book_id)
    .bind(book_id)
    .fetch_all(db)
    .await?;
    let my_work = memberships.get(book_id);

    let mut candidate_ids = Vec::new();
    let mut reasons: HashMap<String, String> = HashMap::new();
    for (other_id, other_title, other_authors) in others {
        let Some(other_author) = parse_authors(&other_authors).into_iter().next() else {
            continue;
        };
        if canon_key(&match_key(&other_title, &other_author)) != key {
            continue;
        }
        if my_work.is_some() && my_work == memberships.get(&other_id) {
            continue;
        }
        let pair = pair_key(book_id, &other_id);
        if rejected.iter().any(|(a, b)| (a.as_str(), b.as_str()) == (pair.0.as_str(), pair.1.as_str())) {
            continue;
        }
        let reason = if crate::booklists::title_key(&other_title) == crate::booklists::title_key(&title) {
            "Gleicher Titel und Autor"
        } else {
            "Gleiches Werk laut Titelabgleich"
        };
        reasons.insert(other_id.clone(), reason.to_string());
        candidate_ids.push(other_id);
    }

    let cards = load_editions(db, user_id, &candidate_ids).await?;
    Ok(cards
        .into_iter()
        .map(|edition| {
            let reason = reasons.get(&edition.id).cloned().unwrap_or_default();
            WorkSuggestion { edition, reason }
        })
        .collect())
}

/// Sortiertes Paar (kleinere ID zuerst), wie es in `work_rejections` gespeichert wird.
pub fn pair_key(a: &str, b: &str) -> (String, String) {
    if a < b {
        (a.to_string(), b.to_string())
    } else {
        (b.to_string(), a.to_string())
    }
}

/// Verbindet zwei eigene Ausgaben. Gehören beide schon zu verschiedenen Gruppen, werden die
/// Gruppen zusammengeführt. Die Bücher selbst bleiben unverändert.
pub async fn link(db: &SqlitePool, user_id: i64, a: &str, b: &str) -> AppResult<WorkView> {
    let a = a.trim();
    let b = b.trim();
    if a.is_empty() || b.is_empty() || a == b {
        return Err(AppError::bad("Bitte zwei unterschiedliche Ausgaben wählen."));
    }
    let owned: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM books WHERE added_by = ? AND id IN (?, ?)",
    )
    .bind(user_id)
    .bind(a)
    .bind(b)
    .fetch_one(db)
    .await?;
    if owned != 2 {
        return Err(AppError::NotFound);
    }

    let mut tx = crate::util::begin_write(db).await?;
    let wa = member_work(&mut tx, user_id, a).await?;
    let wb = member_work(&mut tx, user_id, b).await?;
    let work_id = match (wa, wb) {
        (Some(x), Some(y)) if x == y => x,
        (Some(x), Some(y)) => {
            sqlx::query("UPDATE work_books SET work_id = ? WHERE user_id = ? AND work_id = ?")
                .bind(&x)
                .bind(user_id)
                .bind(&y)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM works WHERE id = ? AND user_id = ?")
                .bind(&y)
                .bind(user_id)
                .execute(&mut *tx)
                .await?;
            x
        }
        (Some(x), None) => {
            insert_member(&mut tx, user_id, b, &x).await?;
            x
        }
        (None, Some(y)) => {
            insert_member(&mut tx, user_id, a, &y).await?;
            y
        }
        (None, None) => {
            let id = new_id();
            sqlx::query("INSERT INTO works (id, user_id, title, created_at) VALUES (?, ?, NULL, ?)")
                .bind(&id)
                .bind(user_id)
                .bind(now_iso())
                .execute(&mut *tx)
                .await?;
            insert_member(&mut tx, user_id, a, &id).await?;
            insert_member(&mut tx, user_id, b, &id).await?;
            id
        }
    };
    tx.commit().await?;
    tracing::info!(user_id, work_id = %work_id, "editions linked");
    view(db, user_id, a).await
}

async fn member_work(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    user_id: i64,
    book_id: &str,
) -> AppResult<Option<String>> {
    Ok(sqlx::query_scalar("SELECT work_id FROM work_books WHERE user_id = ? AND book_id = ?")
        .bind(user_id)
        .bind(book_id)
        .fetch_optional(&mut **tx)
        .await?)
}

async fn insert_member(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    user_id: i64,
    book_id: &str,
    work_id: &str,
) -> AppResult<()> {
    sqlx::query("INSERT INTO work_books (user_id, book_id, work_id, created_at) VALUES (?, ?, ?, ?)")
        .bind(user_id)
        .bind(book_id)
        .bind(work_id)
        .bind(now_iso())
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Trennt ein eigenes Buch von seiner Gruppe. Bleibt nur eine Ausgabe, löst sich die Gruppe auf.
pub async fn detach(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<()> {
    sqlx::query("DELETE FROM work_books WHERE user_id = ? AND book_id = ? AND book_id IN (SELECT id FROM books WHERE added_by = ?)")
        .bind(user_id)
        .bind(book_id)
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}

/// Merkt einen abgelehnten Vorschlag. Beide Bücher müssen dem Nutzer gehören.
pub async fn reject(db: &SqlitePool, user_id: i64, a: &str, b: &str) -> AppResult<()> {
    let a = a.trim();
    let b = b.trim();
    if a.is_empty() || b.is_empty() || a == b {
        return Err(AppError::bad("Ungültiges Buchpaar."));
    }
    let owned: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM books WHERE added_by = ? AND id IN (?, ?)")
        .bind(user_id)
        .bind(a)
        .bind(b)
        .fetch_one(db)
        .await?;
    if owned != 2 {
        return Err(AppError::NotFound);
    }
    let (first, second) = pair_key(a, b);
    sqlx::query(
        "INSERT OR IGNORE INTO work_rejections (user_id, book_a, book_b, created_at) VALUES (?, ?, ?, ?)",
    )
    .bind(user_id)
    .bind(first)
    .bind(second)
    .bind(now_iso())
    .execute(db)
    .await?;
    Ok(())
}

// ─── HTTP ───

pub async fn get_view(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<Json<WorkView>> {
    visibility::ensure_accessible(&state.db, user.id, &id).await?;
    Ok(Json(view(&state.db, user.id, &id).await?))
}

pub async fn post_link(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(body): Json<LinkBody>,
) -> AppResult<Json<WorkView>> {
    Ok(Json(link(&state.db, user.id, &id, &body.book_id).await?))
}

pub async fn delete_detach(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    detach(&state.db, user.id, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn post_reject(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(body): Json<RejectBody>,
) -> AppResult<StatusCode> {
    reject(&state.db, user.id, &body.book_a, &body.book_b).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{books, test_support::test_state};

    async fn add_user(db: &SqlitePool, name: &str) -> i64 {
        sqlx::query_scalar("INSERT INTO users (username) VALUES (?) RETURNING id")
            .bind(name)
            .fetch_one(db)
            .await
            .unwrap()
    }

    async fn add_book(db: &SqlitePool, owner: i64, id: &str, title: &str, author: &str) {
        sqlx::query("INSERT INTO books (id, title, authors, added_by) VALUES (?, ?, ?, ?)")
            .bind(id)
            .bind(title)
            .bind(serde_json::json!([author]).to_string())
            .bind(owner)
            .execute(db)
            .await
            .unwrap();
    }

    async fn work_rows(db: &SqlitePool) -> (i64, i64) {
        let works: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM works").fetch_one(db).await.unwrap();
        let members: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM work_books").fetch_one(db).await.unwrap();
        (works, members)
    }

    /// Testdatenbank mit aktiven Fremdschlüsseln wie in Produktion (Kaskaden und Trigger).
    async fn setup(tag: &str) -> (crate::state::AppState, i64) {
        let (state, uid) = test_state(tag).await;
        sqlx::query("PRAGMA foreign_keys = ON").execute(&state.db).await.unwrap();
        (state, uid)
    }

    #[tokio::test]
    async fn link_keeps_editions_and_counts_group() {
        let (state, uid) = setup("works_link").await;
        let db = &state.db;
        add_book(db, uid, "de", "Der Hobbit", "Tolkien").await;
        add_book(db, uid, "en", "The Hobbit", "Tolkien").await;

        let v = link(db, uid, "de", "en").await.unwrap();
        assert!(v.work_id.is_some());
        assert_eq!(v.editions.len(), 2);
        assert_eq!(work_rows(db).await, (1, 2));

        let mut list = books::list_own(db, uid).await.unwrap();
        assert_eq!(list.len(), 2, "Ausgaben bleiben zwei Datensätze");
        assert!(list.iter().all(|b| b.work_size == Some(2) && b.work_id == v.work_id));
        list.clear();

        // Gleiches Paar nochmals verbinden ist ein No-op.
        link(db, uid, "en", "de").await.unwrap();
        assert_eq!(work_rows(db).await, (1, 2));
    }

    #[tokio::test]
    async fn detach_and_delete_dissolve_group_with_single_edition() {
        let (state, uid) = setup("works_detach").await;
        let db = &state.db;
        for id in ["a", "b", "c"] {
            add_book(db, uid, id, "Dune", "Herbert").await;
        }
        link(db, uid, "a", "b").await.unwrap();
        link(db, uid, "a", "c").await.unwrap();
        assert_eq!(work_rows(db).await, (1, 3));

        // Ausgabe löschen: Gruppe bleibt mit zwei Ausgaben.
        sqlx::query("DELETE FROM books WHERE id = 'b'").execute(db).await.unwrap();
        assert_eq!(work_rows(db).await, (1, 2));

        // Trennen auf eine Ausgabe: Gruppe löst sich auf, die Restausgabe bleibt bestehen.
        detach(db, uid, "c").await.unwrap();
        assert_eq!(work_rows(db).await, (0, 0));
        assert!(books::list_own(db, uid).await.unwrap().iter().all(|b| b.work_id.is_none()));
        assert_eq!(books::list_own(db, uid).await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn merging_keeps_group_consistent() {
        let (state, uid) = setup("works_merge").await;
        let db = &state.db;
        add_book(db, uid, "keep", "Dune", "Herbert").await;
        add_book(db, uid, "drop", "Dune", "Herbert").await;
        add_book(db, uid, "other", "Dune Messiah", "Herbert").await;
        link(db, uid, "drop", "other").await.unwrap();

        // Behaltenes Buch ohne Gruppe übernimmt die Gruppe des entfernten Buchs.
        books::merge_books(&state, uid, "keep", "drop").await.unwrap();
        assert_eq!(work_rows(db).await, (1, 2));
        let v = view(db, uid, "keep").await.unwrap();
        assert_eq!(v.editions.len(), 2);

        // Gehören beide schon zur selben Gruppe, bleibt nach dem Merge kein Rest.
        add_book(db, uid, "x", "Dune", "Herbert").await;
        link(db, uid, "keep", "x").await.unwrap();
        books::merge_books(&state, uid, "keep", "x").await.unwrap();
        assert_eq!(view(db, uid, "keep").await.unwrap().editions.len(), 2);
    }

    #[tokio::test]
    async fn isolation_only_own_books_and_revoked_shares_disappear() {
        let (state, ben) = setup("works_iso").await;
        let db = &state.db;
        let anna = add_user(db, "anna").await;
        add_book(db, ben, "mine", "Dune", "Herbert").await;
        add_book(db, anna, "theirs", "Dune", "Herbert").await;
        sqlx::query("UPDATE books SET shared = 1 WHERE id = 'theirs'").execute(db).await.unwrap();

        // Fremdes (geteiltes) Buch lässt sich nicht verbinden.
        assert!(matches!(link(db, ben, "mine", "theirs").await, Err(AppError::NotFound)));
        // Direkt in die Tabelle geschriebene fremde Zuordnung taucht nicht auf.
        let w: String = sqlx::query_scalar("INSERT INTO works (id, user_id) VALUES ('w-x', ?) RETURNING id")
            .bind(ben)
            .fetch_one(db)
            .await
            .unwrap();
        sqlx::query("INSERT INTO work_books (user_id, book_id, work_id) VALUES (?, 'theirs', ?)")
            .bind(ben)
            .bind(&w)
            .execute(db)
            .await
            .unwrap();
        assert!(view(db, ben, "theirs").await.unwrap().work_id.is_none());
        let shown = books::list(db, ben, crate::visibility::Scope::All, None).await.unwrap();
        assert!(shown.iter().filter(|b| b.id == "theirs").all(|b| b.work_id.is_none()));

        // Anna sieht das Buch in ihrer Ansicht nicht als Teil einer Gruppe von Ben.
        assert!(view(db, anna, "mine").await.unwrap().work_id.is_none());
    }

    #[tokio::test]
    async fn suggestions_never_auto_link_and_rejections_are_remembered() {
        let (state, uid) = setup("works_suggest").await;
        let db = &state.db;
        add_book(db, uid, "p1", "Siddhartha", "Hermann Hesse").await;
        add_book(db, uid, "p2", "Siddhartha", "Hesse, Hermann").await;
        add_book(db, uid, "p3", "Siddhartha", "Anderer Autor").await;

        let v = view(db, uid, "p1").await.unwrap();
        assert!(v.work_id.is_none(), "Vorschlag verbindet nie automatisch");
        assert_eq!(v.suggestions.len(), 1);
        assert_eq!(v.suggestions[0].edition.id, "p2");
        assert_eq!(v.suggestions[0].reason, "Gleicher Titel und Autor");
        assert_eq!(work_rows(db).await, (0, 0));

        reject(db, uid, "p2", "p1").await.unwrap();
        assert!(view(db, uid, "p1").await.unwrap().suggestions.is_empty());
        assert!(view(db, uid, "p2").await.unwrap().suggestions.is_empty());

        // Verbundene Ausgaben werden nicht mehr vorgeschlagen.
        add_book(db, uid, "p4", "Siddhartha", "Hermann Hesse").await;
        link(db, uid, "p1", "p4").await.unwrap();
        let v = view(db, uid, "p1").await.unwrap();
        assert!(v.suggestions.iter().all(|s| s.edition.id != "p4"));
    }

    #[tokio::test]
    async fn duplicate_view_skips_linked_editions() {
        let (state, uid) = setup("works_dupes").await;
        let db = &state.db;
        add_book(db, uid, "d1", "Siddhartha", "Hesse").await;
        add_book(db, uid, "d2", "Siddhartha", "Hesse").await;
        assert_eq!(books::find_duplicate_candidates(db, uid).await.unwrap().len(), 1);
        link(db, uid, "d1", "d2").await.unwrap();
        assert!(books::find_duplicate_candidates(db, uid).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn counting_is_unchanged_by_linking() {
        let (state, uid) = setup("works_count").await;
        let db = &state.db;
        add_book(db, uid, "r1", "Dune", "Herbert").await;
        add_book(db, uid, "r2", "Dune", "Herbert").await;
        sqlx::query("INSERT INTO reading_states (user_id, book_id, status, updated_at) VALUES (?, 'r1', 'read', ?)")
            .bind(uid)
            .bind(now_iso())
            .execute(db)
            .await
            .unwrap();
        let before = books::summary(db, uid, "r1").await.unwrap();
        link(db, uid, "r1", "r2").await.unwrap();
        let after = books::summary(db, uid, "r1").await.unwrap();
        assert_eq!(before.status, after.status);
        assert_eq!(before.read_count, after.read_count);
        assert_eq!(after.status, "read");
        assert_eq!(books::summary(db, uid, "r2").await.unwrap().status, "unread");
    }
}
