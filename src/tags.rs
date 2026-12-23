//! Eigene, farbige Tags pro Nutzer (Migration 0032).
//!
//! Tags gehören dem Nutzer, der sie angelegt hat. Niemand sieht, ändert oder vergibt fremde Tags.
//! Sie erscheinen nur im Buch-JSON des Besitzers (`BookSummary.tags`), nicht in öffentlichen
//! Antworten oder im Lesekreis.

use axum::{
    extract::{Extension, Path, State},
    http::StatusCode,
    Json,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    state::AppState,
    util::{new_id, now_iso},
    visibility,
};

pub const MAX_NAME_CHARS: usize = 40;

/// Kompakte Form eines Tags im Buch-JSON.
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct BookTag {
    pub id: String,
    pub name: String,
    pub color: String,
}

/// Tag mit Buchanzahl für die Verwaltung.
#[derive(Debug, Serialize, Clone, PartialEq, Eq, FromRow)]
pub struct Tag {
    pub id: String,
    pub name: String,
    pub color: String,
    pub book_count: i64,
    pub created_at: String,
}

#[derive(Debug, Deserialize)]
pub struct TagInput {
    pub name: String,
    pub color: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default)]
pub struct TagPatch {
    pub name: Option<String>,
    pub color: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BookTagsBody {
    pub tag_ids: Vec<String>,
}

/// Prüft und normalisiert einen Tag-Namen (getrimmt, 1 bis 40 Zeichen, keine Steuerzeichen).
pub fn normalize_name(raw: &str) -> AppResult<String> {
    let name = raw.trim().to_string();
    let len = name.chars().count();
    if !(1..=MAX_NAME_CHARS).contains(&len) {
        return Err(AppError::bad("Der Tag-Name muss zwischen 1 und 40 Zeichen lang sein."));
    }
    if name.chars().any(char::is_control) {
        return Err(AppError::bad("Der Tag-Name enthält ungültige Zeichen."));
    }
    Ok(name)
}

/// Erzwingt die Form `#RRGGBB` (serverseitig, weil die Farbe in HTML-Styles landet).
pub fn normalize_color(raw: &str) -> AppResult<String> {
    let bytes = raw.as_bytes();
    let valid = bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(u8::is_ascii_hexdigit);
    if !valid {
        return Err(AppError::bad("Die Farbe muss im Format #RRGGBB angegeben werden."));
    }
    Ok(raw.to_ascii_lowercase())
}

fn duplicate_error(err: sqlx::Error) -> AppError {
    if err.to_string().contains("UNIQUE") {
        return AppError::bad("Ein Tag mit diesem Namen existiert bereits.");
    }
    err.into()
}

async fn fetch_tag(db: &SqlitePool, user_id: i64, tag_id: &str) -> AppResult<Tag> {
    let sql = format!(
        "SELECT t.id, t.name, t.color, t.created_at,
                (SELECT COUNT(*) FROM book_tags bt JOIN books b ON b.id = bt.book_id
                  WHERE bt.tag_id = t.id AND {}) AS book_count
         FROM tags t WHERE t.id = ? AND t.user_id = ?",
        visibility::accessible("b", user_id)
    );
    sqlx::query_as::<_, Tag>(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(tag_id)
        .bind(user_id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)
}

pub async fn list_tags(db: &SqlitePool, user_id: i64) -> AppResult<Vec<Tag>> {
    let sql = format!(
        "SELECT t.id, t.name, t.color, t.created_at,
                (SELECT COUNT(*) FROM book_tags bt JOIN books b ON b.id = bt.book_id
                  WHERE bt.tag_id = t.id AND {}) AS book_count
         FROM tags t WHERE t.user_id = ?
         ORDER BY t.name COLLATE NOCASE",
        visibility::accessible("b", user_id)
    );
    Ok(sqlx::query_as::<_, Tag>(sqlx::AssertSqlSafe(sql.as_str())).bind(user_id).fetch_all(db).await?)
}

pub async fn create_tag(db: &SqlitePool, user_id: i64, input: TagInput) -> AppResult<Tag> {
    let name = normalize_name(&input.name)?;
    let color = normalize_color(&input.color)?;
    let id = new_id();
    sqlx::query("INSERT INTO tags (id, user_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(&id)
        .bind(user_id)
        .bind(&name)
        .bind(&color)
        .bind(now_iso())
        .execute(db)
        .await
        .map_err(duplicate_error)?;
    fetch_tag(db, user_id, &id).await
}

pub async fn update_tag(db: &SqlitePool, user_id: i64, tag_id: &str, patch: TagPatch) -> AppResult<Tag> {
    let current = fetch_tag(db, user_id, tag_id).await?;
    let name = match patch.name {
        Some(n) => normalize_name(&n)?,
        None => current.name.clone(),
    };
    let color = match patch.color {
        Some(c) => normalize_color(&c)?,
        None => current.color.clone(),
    };
    sqlx::query("UPDATE tags SET name = ?, color = ? WHERE id = ? AND user_id = ?")
        .bind(&name)
        .bind(&color)
        .bind(tag_id)
        .bind(user_id)
        .execute(db)
        .await
        .map_err(duplicate_error)?;
    fetch_tag(db, user_id, tag_id).await
}

pub async fn delete_tag(db: &SqlitePool, user_id: i64, tag_id: &str) -> AppResult<()> {
    let res = sqlx::query("DELETE FROM tags WHERE id = ? AND user_id = ?")
        .bind(tag_id)
        .bind(user_id)
        .execute(db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

/// Ersetzt die Tags, die `user_id` an `book_id` vergeben hat. Fremde Tags werden abgelehnt.
pub async fn set_book_tags(
    db: &SqlitePool,
    user_id: i64,
    book_id: &str,
    tag_ids: &[String],
) -> AppResult<Vec<BookTag>> {
    visibility::ensure_accessible(db, user_id, book_id).await?;

    let mut wanted: Vec<String> = Vec::new();
    for id in tag_ids {
        if !wanted.contains(id) {
            wanted.push(id.clone());
        }
    }

    let mut tx = crate::util::begin_write(db).await?;
    for tag_id in &wanted {
        let owned: Option<i64> = sqlx::query_scalar("SELECT 1 FROM tags WHERE id = ? AND user_id = ?")
            .bind(tag_id)
            .bind(user_id)
            .fetch_optional(&mut *tx)
            .await?;
        if owned.is_none() {
            return Err(AppError::bad("Mindestens ein Tag existiert nicht oder gehört nicht dir."));
        }
    }

    sqlx::query(
        "DELETE FROM book_tags WHERE book_id = ? AND tag_id IN (SELECT id FROM tags WHERE user_id = ?)",
    )
    .bind(book_id)
    .bind(user_id)
    .execute(&mut *tx)
    .await?;
    for tag_id in &wanted {
        sqlx::query("INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?, ?)")
            .bind(book_id)
            .bind(tag_id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;

    tags_of_book(db, user_id, book_id).await
}

/// Tags des Nutzers an einem Buch, alphabetisch.
pub async fn tags_of_book(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<Vec<BookTag>> {
    Ok(sqlx::query_as::<_, (String, String, String)>(
        "SELECT t.id, t.name, t.color FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
         WHERE bt.book_id = ? AND t.user_id = ?
         ORDER BY t.name COLLATE NOCASE",
    )
    .bind(book_id)
    .bind(user_id)
    .fetch_all(db)
    .await?
    .into_iter()
    .map(|(id, name, color)| BookTag { id, name, color })
    .collect())
}

// ─── HTTP-HANDLER ───

pub async fn list_tags_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<Tag>>> {
    Ok(Json(list_tags(&state.db, user.id).await?))
}

pub async fn create_tag_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Json(input): Json<TagInput>,
) -> AppResult<(StatusCode, Json<Tag>)> {
    Ok((StatusCode::CREATED, Json(create_tag(&state.db, user.id, input).await?)))
}

pub async fn update_tag_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
    Json(patch): Json<TagPatch>,
) -> AppResult<Json<Tag>> {
    Ok(Json(update_tag(&state.db, user.id, &id, patch).await?))
}

pub async fn delete_tag_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    delete_tag(&state.db, user.id, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn set_book_tags_handler(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
    Json(body): Json<BookTagsBody>,
) -> AppResult<Json<Vec<BookTag>>> {
    Ok(Json(set_book_tags(&state.db, user.id, &book_id, &body.tag_ids).await?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{books, books::BookInput, test_support::test_state};

    async fn second_user(db: &SqlitePool) -> i64 {
        sqlx::query_scalar("INSERT INTO users (username) VALUES ('ben') RETURNING id")
            .fetch_one(db)
            .await
            .unwrap()
    }

    async fn add_book(db: &SqlitePool, owner: i64, title: &str) -> String {
        let input = BookInput { title: title.into(), ..Default::default() };
        let mut conn = db.acquire().await.unwrap();
        books::insert(&mut conn, &input, owner).await.unwrap()
    }

    fn tag_input(name: &str, color: &str) -> TagInput {
        TagInput { name: name.into(), color: color.into() }
    }

    #[test]
    fn name_and_color_validation() {
        assert_eq!(normalize_name("  Krimi  ").unwrap(), "Krimi");
        assert!(normalize_name("   ").is_err());
        assert!(normalize_name(&"x".repeat(41)).is_err());
        assert!(normalize_name(&"x".repeat(40)).is_ok());
        assert!(normalize_name("a\nb").is_err());
        assert_eq!(normalize_color("#ABCDEF").unwrap(), "#abcdef");
        for bad in ["red", "#abc", "#12345g", "#1234567", " #123456", "#12345 "] {
            assert!(normalize_color(bad).is_err(), "{bad} muss abgelehnt werden");
        }
        for c in ["#b3261e", "#c2410c", "#a16207", "#3f7d20", "#0f766e", "#1d4ed8", "#4338ca", "#7e22ce", "#be185d", "#475569"] {
            assert!(normalize_color(c).is_ok());
        }
    }

    #[tokio::test]
    async fn crud_and_duplicate_names() {
        let (state, uid) = test_state("tags_crud").await;
        let db = &state.db;
        let t = create_tag(db, uid, tag_input("Krimi", "#b3261e")).await.unwrap();
        assert_eq!(t.book_count, 0);
        let dup = create_tag(db, uid, tag_input("krimi", "#000000")).await.unwrap_err();
        assert!(dup.user_message().contains("existiert bereits"));

        let renamed = update_tag(db, uid, &t.id, TagPatch { name: Some("Thriller".into()), color: None })
            .await
            .unwrap();
        assert_eq!(renamed.name, "Thriller");
        assert_eq!(renamed.color, "#b3261e");
        let recolored = update_tag(db, uid, &t.id, TagPatch { name: None, color: Some("#1D4ED8".into()) })
            .await
            .unwrap();
        assert_eq!(recolored.color, "#1d4ed8");
        assert!(update_tag(db, uid, &t.id, TagPatch { color: Some("blau".into()), ..Default::default() })
            .await
            .is_err());

        create_tag(db, uid, tag_input("Abenteuer", "#3f7d20")).await.unwrap();
        let all = list_tags(db, uid).await.unwrap();
        assert_eq!(all.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(), vec!["Abenteuer", "Thriller"]);

        delete_tag(db, uid, &t.id).await.unwrap();
        assert!(matches!(delete_tag(db, uid, &t.id).await, Err(AppError::NotFound)));
        assert_eq!(list_tags(db, uid).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn assign_count_isolation_and_cascade() {
        let (state, anna) = test_state("tags_iso").await;
        let db = &state.db;
        let ben = second_user(db).await;
        let book = add_book(db, anna, "Annas Buch").await;
        let anna_tag = create_tag(db, anna, tag_input("Lieblinge", "#3f7d20")).await.unwrap();
        let ben_tag = create_tag(db, ben, tag_input("Lieblinge", "#7e22ce")).await.unwrap();

        // Fremde Tags werden abgelehnt, auch wenn der Name bei Ben identisch ist.
        assert!(set_book_tags(db, anna, &book, &[ben_tag.id.clone()]).await.is_err());
        // Ben kann Annas Buch nicht sehen (nicht freigegeben) und daher nicht taggen.
        assert!(matches!(
            set_book_tags(db, ben, &book, &[ben_tag.id.clone()]).await,
            Err(AppError::NotFound)
        ));

        let tags = set_book_tags(db, anna, &book, &[anna_tag.id.clone(), anna_tag.id.clone()]).await.unwrap();
        assert_eq!(tags, vec![BookTag { id: anna_tag.id.clone(), name: "Lieblinge".into(), color: "#3f7d20".into() }]);
        assert_eq!(list_tags(db, anna).await.unwrap()[0].book_count, 1);

        // Buch-JSON zeigt nur die Tags des anfragenden Nutzers.
        assert_eq!(books::summary(db, anna, &book).await.unwrap().tags.len(), 1);

        // Ersetzen leert die eigenen Tags.
        set_book_tags(db, anna, &book, &[]).await.unwrap();
        assert!(books::summary(db, anna, &book).await.unwrap().tags.is_empty());

        // Löschen eines Tags entfernt die Zuordnung, Löschen des Buchs das ganze Tag-Geflecht.
        set_book_tags(db, anna, &book, &[anna_tag.id.clone()]).await.unwrap();
        delete_tag(db, anna, &anna_tag.id).await.unwrap();
        let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM book_tags").fetch_one(db).await.unwrap();
        assert_eq!(left, 0);

        let t2 = create_tag(db, anna, tag_input("Kurz", "#0f766e")).await.unwrap();
        set_book_tags(db, anna, &book, &[t2.id.clone()]).await.unwrap();
        sqlx::query("DELETE FROM books WHERE id = ?").bind(&book).execute(db).await.unwrap();
        let left: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM book_tags").fetch_one(db).await.unwrap();
        assert_eq!(left, 0);
        assert_eq!(list_tags(db, anna).await.unwrap().len(), 1, "Tag selbst bleibt beim Buch-Löschen erhalten");
    }

    #[tokio::test]
    async fn tags_are_not_visible_to_other_users_via_shared_books() {
        let (state, anna) = test_state("tags_shared").await;
        let db = &state.db;
        let ben = second_user(db).await;
        let book = add_book(db, anna, "Geteiltes Buch").await;
        sqlx::query("UPDATE books SET shared = 1 WHERE id = ?").bind(&book).execute(db).await.unwrap();
        let anna_tag = create_tag(db, anna, tag_input("Annas", "#b3261e")).await.unwrap();
        set_book_tags(db, anna, &book, &[anna_tag.id.clone()]).await.unwrap();
        assert!(books::summary(db, ben, &book).await.unwrap().tags.is_empty());

        // Ben darf das geteilte Buch taggen, sieht aber nur seine eigenen Tags.
        let ben_tag = create_tag(db, ben, tag_input("Bens", "#1d4ed8")).await.unwrap();
        let set = set_book_tags(db, ben, &book, &[ben_tag.id.clone()]).await.unwrap();
        assert_eq!(set.len(), 1);
        assert_eq!(set[0].name, "Bens");
        // Annas Tag bleibt unberührt.
        assert_eq!(books::summary(db, anna, &book).await.unwrap().tags.len(), 1);
        assert_eq!(books::summary(db, ben, &book).await.unwrap().tags[0].name, "Bens");
        // Buchanzahl zählt nur sichtbare Zuordnungen.
        assert_eq!(list_tags(db, ben).await.unwrap()[0].book_count, 1);
    }

    #[tokio::test]
    async fn merge_carries_tags_over() {
        let (state, uid) = test_state("tags_merge").await;
        let db = &state.db;
        let keep = add_book(db, uid, "Dublette").await;
        let drop = add_book(db, uid, "Dublette").await;
        let tag = create_tag(db, uid, tag_input("Merge", "#475569")).await.unwrap();
        set_book_tags(db, uid, &drop, &[tag.id.clone()]).await.unwrap();
        books::merge_books(&state, uid, &keep, &drop).await.unwrap();
        let kept = books::summary(db, uid, &keep).await.unwrap();
        assert_eq!(kept.tags, vec![BookTag { id: tag.id, name: "Merge".into(), color: "#475569".into() }]);
    }
}
