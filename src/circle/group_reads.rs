// ─── GEMEINSAM LESEN (Runden im Lesekreis) ───
//
// Regeln (Kurzfassung):
// - Eine Runde gehört dem Ersteller. Titel, Autor, ISBN und Seitenzahl sind eine Kopie aus einem
//   eigenen Buch. Einladen darf der Ersteller nur Nutzer, die er im Lesekreis ohnehin sieht
//   (dieselbe Regel wie `list_members`).
// - Ohne Annahme sieht ein Eingeladener nur Einladung, Titel und Ersteller. Fremde bekommen 404.
// - Ein Mitglied teilt nur den Prozentwert seines verknüpften Buchs (oder einen von Hand
//   eingetragenen Wert). Verlassen entfernt den Fortschritt sofort.
// - Kommentare hängen an einem Fortschritt. Text sehen: der Verfasser, wer den Fortschritt
//   erreicht hat, wer fertig ist (100 % bzw. Status „gelesen“) und wer die Stelle aufdeckt.
//   Alle anderen bekommen den Eintrag ohne Textfeld.
// - Beendete Runden sind nur lesbar. Verlassen und Ablehnen bleiben möglich.

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::{clean, now_iso, today},
};

use super::members::compute_progress_pct;
use super::*;

const TITLE_MAX: usize = 300;
const NOTE_MAX: usize = 2000;
const COMMENT_MAX: usize = 2000;

// ─── VIEW TYPES ───

#[derive(Debug, Serialize, Clone)]
pub struct ReadMemberView {
    pub user_id: i64,
    pub username: String,
    pub display_name: Option<String>,
    pub progress_percent: i64,
    pub finished: bool,
    pub is_owner: bool,
    pub is_me: bool,
}

#[derive(Debug, Serialize, Clone)]
pub struct ReadListItem {
    pub id: i64,
    pub title: String,
    pub authors: Vec<String>,
    pub owner_id: i64,
    pub owner_username: String,
    pub owner_display_name: Option<String>,
    /// "owner" | "accepted" | "invited"
    pub my_state: String,
    pub status: String,
    pub target_date: Option<String>,
    pub page_count: Option<i64>,
    pub my_book_id: Option<String>,
    pub my_book_has_cover: bool,
    pub my_book_cover_version: i64,
    pub my_progress_percent: Option<i64>,
    /// Fortschritt der angenommenen Mitglieder (nur für Teilnehmer, nicht für Eingeladene).
    pub members: Vec<ReadMemberView>,
    pub created_at: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct ReadRoundInfo {
    pub id: i64,
    pub title: String,
    pub authors: Vec<String>,
    pub isbn13: Option<String>,
    pub page_count: Option<i64>,
    pub target_date: Option<String>,
    pub note: Option<String>,
    pub status: String,
    pub owner_id: i64,
    pub owner_username: String,
    pub owner_display_name: Option<String>,
    pub created_at: String,
    pub ended_at: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
pub struct ReadCommentView {
    pub id: i64,
    pub user_id: i64,
    pub username: String,
    pub display_name: Option<String>,
    /// Fortschritt, an dem der Kommentar hängt (Prozent).
    pub progress_percent: i64,
    pub created_at: String,
    pub is_own: bool,
    pub can_delete: bool,
    /// true, wenn der Text dem Betrachter verborgen bleibt.
    pub hidden: bool,
    /// Fehlt in der Antwort, solange der Kommentar verborgen ist.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
pub struct ReadViewer {
    /// "owner" | "accepted" | "invited"
    pub state: String,
    pub my_progress_percent: Option<i64>,
    pub my_book_id: Option<String>,
    pub can_write: bool,
}

#[derive(Debug, Serialize, Clone)]
pub struct ReadDetail {
    pub round: ReadRoundInfo,
    pub viewer: ReadViewer,
    pub members: Vec<ReadMemberView>,
    pub comments: Vec<ReadCommentView>,
}

#[derive(Debug, Serialize, Clone)]
pub struct ReadBookSuggestion {
    pub id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub isbn13: Option<String>,
    pub page_count: Option<i64>,
    pub has_cover: bool,
    pub cover_version: i64,
}

// ─── INPUT TYPES ───

#[derive(Debug, Deserialize)]
pub struct CreateReadInput {
    #[serde(default)]
    pub book_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub authors: Option<Vec<String>>,
    #[serde(default)]
    pub isbn13: Option<String>,
    #[serde(default)]
    pub page_count: Option<i64>,
    #[serde(default)]
    pub target_date: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateReadInput {
    pub title: String,
    #[serde(default)]
    pub authors: Vec<String>,
    #[serde(default)]
    pub isbn13: Option<String>,
    #[serde(default)]
    pub page_count: Option<i64>,
    #[serde(default)]
    pub target_date: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
}

/// Vollständige Angabe des eigenen Fortschritts. `book_id: null` löst die Verknüpfung.
#[derive(Debug, Deserialize)]
pub struct ProgressInput {
    #[serde(default)]
    pub book_id: Option<String>,
    #[serde(default)]
    pub progress_percent: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct AcceptInput {
    #[serde(default)]
    pub book_id: Option<String>,
    #[serde(default)]
    pub progress_percent: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CommentInput {
    pub body: String,
    #[serde(default)]
    pub progress_percent: Option<i64>,
}

// ─── HELPERS ───

fn split_authors(raw: &str) -> Vec<String> {
    serde_json::from_str(raw).unwrap_or_default()
}

fn validate_percent(p: i64) -> AppResult<i64> {
    if (0..=100).contains(&p) {
        Ok(p)
    } else {
        Err(AppError::bad("Der Fortschritt muss zwischen 0 und 100 Prozent liegen."))
    }
}

fn validate_title(raw: &str) -> AppResult<String> {
    let t = raw.trim().to_string();
    if t.is_empty() {
        return Err(AppError::bad("Bitte gib einen Titel für die Runde an."));
    }
    if t.chars().count() > TITLE_MAX {
        return Err(AppError::bad("Der Titel ist zu lang (höchstens 300 Zeichen)."));
    }
    Ok(t)
}

fn validate_note(raw: Option<String>) -> AppResult<Option<String>> {
    match clean(raw) {
        None => Ok(None),
        Some(n) if n.chars().count() > NOTE_MAX => {
            Err(AppError::bad("Die Notiz ist zu lang (höchstens 2000 Zeichen)."))
        }
        Some(n) => Ok(Some(n)),
    }
}

fn validate_target_date(raw: Option<String>) -> AppResult<Option<String>> {
    match clean(raw) {
        None => Ok(None),
        Some(d) => {
            chrono::NaiveDate::parse_from_str(&d, "%Y-%m-%d")
                .map_err(|_| AppError::bad("Das Zieldatum ist ungültig."))?;
            Ok(Some(d))
        }
    }
}

fn validate_page_count(p: Option<i64>) -> AppResult<Option<i64>> {
    match p {
        None => Ok(None),
        Some(n) if (0..=100_000).contains(&n) => Ok(Some(n)),
        Some(_) => Err(AppError::bad("Die Seitenzahl ist ungültig.")),
    }
}

/// Lädt Titel/Autor/ISBN/Seiten eines eigenen Buchs. Fremde oder fehlende Bücher geben 404.
async fn own_book_copy(
    db: &SqlitePool,
    owner_id: i64,
    book_id: &str,
) -> AppResult<(String, Vec<String>, Option<String>, Option<i64>)> {
    let sql = format!(
        "SELECT b.title, b.authors, b.isbn13, b.page_count FROM books b WHERE b.id = ? AND {}",
        crate::visibility::own("b", owner_id)
    );
    let row: Option<(String, String, Option<String>, Option<i64>)> =
        sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str())).bind(book_id).fetch_optional(db).await?;
    let (title, authors, isbn, pages) = row.ok_or(AppError::NotFound)?;
    Ok((title, split_authors(&authors), isbn, pages))
}

/// Fortschritt aus dem eigenen Lesestand: „gelesen“ ergibt 100, sonst KOSync oder Seiten.
async fn derived_progress(db: &SqlitePool, user_id: i64, book_id: &str) -> AppResult<Option<i64>> {
    let row: Option<(Option<String>, Option<i64>, Option<i64>, Option<f64>)> = sqlx::query_as(
        r#"
        SELECT rs.status, rs.current_page, b.page_count,
               (
                   SELECT ks.percentage FROM koreader_sync_history ks
                   WHERE ks.user_id = ? AND ks.book_id = b.id
                   ORDER BY ks.timestamp DESC LIMIT 1
               ) AS ko_pct
        FROM books b
        LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
        WHERE b.id = ?
        "#,
    )
    .bind(user_id)
    .bind(user_id)
    .bind(book_id)
    .fetch_optional(db)
    .await?;
    Ok(match row {
        None => None,
        Some((Some(status), _, _, _)) if status == "read" => Some(100),
        Some((_, cur, total, ko)) => compute_progress_pct(ko, cur, total),
    })
}

/// Übernimmt den aktuellen Lesestand verknüpfter Bücher in die laufenden Runden des Nutzers.
/// Läuft vor jeder Ansicht, damit Balken und Spoilerschutz dem echten Fortschritt folgen.
/// Beendete Runden bleiben auf dem letzten Stand; ohne ableitbaren Stand gilt der bisherige Wert.
async fn sync_linked_progress(db: &SqlitePool, viewer_id: i64) -> AppResult<()> {
    let linked: Vec<(i64, i64, String, i64)> = sqlx::query_as(
        "SELECT m.read_id, m.user_id, m.book_id, m.progress_percent
         FROM group_read_members m
         JOIN group_reads r ON r.id = m.read_id
         WHERE r.status = 'active' AND m.state = 'accepted' AND m.book_id IS NOT NULL
           AND m.read_id IN (SELECT read_id FROM group_read_members WHERE user_id = ? AND state = 'accepted')",
    )
    .bind(viewer_id)
    .fetch_all(db)
    .await?;
    for (read_id, user_id, book_id, stored) in linked {
        let Some(progress) = derived_progress(db, user_id, &book_id).await? else {
            continue;
        };
        if progress != stored {
            sqlx::query(
                "UPDATE group_read_members SET progress_percent = ?, updated_at = ?
                 WHERE read_id = ? AND user_id = ? AND book_id = ?",
            )
            .bind(progress)
            .bind(now_iso())
            .bind(read_id)
            .bind(user_id)
            .bind(&book_id)
            .execute(db)
            .await?;
        }
    }
    Ok(())
}

async fn load_round(db: &SqlitePool, id: i64) -> AppResult<ReadRoundInfo> {
    let row: Option<(i64, String, String, Option<String>, Option<i64>, Option<String>, Option<String>, String, i64, String, Option<String>, String, Option<String>)> =
        sqlx::query_as(
            r#"
            SELECT r.id, r.title, r.authors, r.isbn13, r.page_count, r.target_date, r.note, r.status,
                   r.owner_id, u.username, u.display_name, r.created_at, r.ended_at
            FROM group_reads r
            JOIN users u ON u.id = r.owner_id
            WHERE r.id = ?
            "#,
        )
        .bind(id)
        .fetch_optional(db)
        .await?;
    let r = row.ok_or(AppError::NotFound)?;
    Ok(ReadRoundInfo {
        id: r.0,
        title: r.1,
        authors: split_authors(&r.2),
        isbn13: r.3,
        page_count: r.4,
        target_date: r.5,
        note: r.6,
        status: r.7,
        owner_id: r.8,
        owner_username: r.9,
        owner_display_name: r.10,
        created_at: r.11,
        ended_at: r.12,
    })
}

/// Rolle des Betrachters: Ersteller, angenommen oder eingeladen. Sonst None (fuehrt zu 404).
async fn viewer_state(db: &SqlitePool, read_id: i64, viewer_id: i64) -> AppResult<Option<String>> {
    let owner: Option<i64> = sqlx::query_scalar("SELECT owner_id FROM group_reads WHERE id = ?")
        .bind(read_id)
        .fetch_optional(db)
        .await?;
    let owner = owner.ok_or(AppError::NotFound)?;
    if owner == viewer_id {
        return Ok(Some("owner".into()));
    }
    let state: Option<String> = sqlx::query_scalar(
        "SELECT state FROM group_read_members WHERE read_id = ? AND user_id = ?",
    )
    .bind(read_id)
    .bind(viewer_id)
    .fetch_optional(db)
    .await?;
    Ok(state)
}

/// Schreibrecht: Mitglied mit Annahme oder Ersteller. Eingeladene und Fremde bekommen 404 bzw. 403.
async fn require_participant(db: &SqlitePool, read_id: i64, viewer_id: i64) -> AppResult<String> {
    match viewer_state(db, read_id, viewer_id).await? {
        Some(s) if s == "owner" || s == "accepted" => Ok(s),
        Some(_) => Err(AppError::Forbidden(
            "Nimm die Einladung zuerst an, um mitzumachen.".into(),
        )),
        None => Err(AppError::NotFound),
    }
}

async fn require_owner(db: &SqlitePool, read_id: i64, viewer_id: i64) -> AppResult<ReadRoundInfo> {
    let round = load_round(db, read_id).await?;
    if round.owner_id != viewer_id {
        // Fremde Runden bleiben unsichtbar; Eingeladene dürfen nur lesen.
        return match viewer_state(db, read_id, viewer_id).await? {
            Some(_) => Err(AppError::Forbidden("Nur der Ersteller darf das ändern.".into())),
            None => Err(AppError::NotFound),
        };
    }
    Ok(round)
}

fn ensure_active(round: &ReadRoundInfo) -> AppResult<()> {
    if round.status != "active" {
        return Err(AppError::bad("Diese Runde ist beendet und nur noch lesbar."));
    }
    Ok(())
}

async fn accepted_members(db: &SqlitePool, read_id: i64, viewer_id: i64) -> AppResult<Vec<ReadMemberView>> {
    let sql = format!(
        r#"
        SELECT m.user_id, u.username, u.display_name, m.progress_percent AS progress,
               (r.owner_id = m.user_id) AS is_owner
        FROM group_read_members m
        JOIN group_reads r ON r.id = m.read_id
        JOIN users u ON u.id = m.user_id
        WHERE m.read_id = ? AND m.state = 'accepted'
        ORDER BY is_owner DESC, m.joined_at ASC, m.user_id ASC
        "#
    );
    let rows: Vec<(i64, String, Option<String>, i64, bool)> =
        sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str())).bind(read_id).fetch_all(db).await?;
    Ok(rows
        .into_iter()
        .map(|(uid, username, display_name, progress, is_owner)| ReadMemberView {
            user_id: uid,
            username,
            display_name,
            progress_percent: progress,
            finished: progress >= 100,
            is_owner,
            is_me: uid == viewer_id,
        })
        .collect())
}

/// Eigener Fortschritt und verknüpftes Buch des Betrachters (nur für angenommene Mitglieder).
async fn my_progress(db: &SqlitePool, read_id: i64, viewer_id: i64) -> AppResult<(Option<i64>, Option<String>)> {
    let sql = format!(
        r#"
        SELECT m.progress_percent AS progress, m.book_id
        FROM group_read_members m
        WHERE m.read_id = ? AND m.user_id = ?
        "#
    );
    let row: Option<(i64, Option<String>)> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(read_id)
        .bind(viewer_id)
        .fetch_optional(db)
        .await?;
    Ok(match row {
        Some((p, b)) => (Some(p), b),
        None => (None, None),
    })
}

/// Spoilerregel: Text sichtbar für den Verfasser, Fertige, und wer den Fortschritt erreicht hat.
fn comment_visible(viewer_progress: Option<i64>, comment_progress: i64, is_own: bool, finished: bool) -> bool {
    if is_own || finished {
        return true;
    }
    match viewer_progress {
        Some(p) => p >= comment_progress,
        None => false,
    }
}

async fn load_comments(
    db: &SqlitePool,
    read_id: i64,
    viewer_id: i64,
    viewer_progress: Option<i64>,
    viewer_is_owner: bool,
) -> AppResult<Vec<ReadCommentView>> {
    let rows: Vec<(i64, i64, String, Option<String>, i64, String, String)> = sqlx::query_as(
        r#"
        SELECT c.id, c.user_id, u.username, u.display_name, c.progress_percent, c.body, c.created_at
        FROM group_read_comments c
        JOIN users u ON u.id = c.user_id
        WHERE c.read_id = ?
        ORDER BY c.id ASC
        "#,
    )
    .bind(read_id)
    .fetch_all(db)
    .await?;

    // Wer fertig ist (100 %, inkl. Status „gelesen“), sieht alle Kommentare.
    let finished = viewer_progress.is_some_and(|p| p >= 100);

    Ok(rows
        .into_iter()
        .map(|(id, uid, username, display_name, progress, body, created_at)| {
            let is_own = uid == viewer_id;
            let visible = comment_visible(viewer_progress, progress, is_own, finished);
            ReadCommentView {
                id,
                user_id: uid,
                username,
                display_name,
                progress_percent: progress,
                created_at,
                is_own,
                can_delete: is_own || viewer_is_owner,
                hidden: !visible,
                body: if visible { Some(body) } else { None },
            }
        })
        .collect())
}

async fn notify(state: &AppState, user_id: i64, kind: &str, reference_id: i64) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO notifications (user_id, kind, reference_id, created_at) VALUES (?, ?, ?, ?)",
    )
    .bind(user_id)
    .bind(kind)
    .bind(reference_id)
    .bind(now_iso())
    .execute(&state.db)
    .await?;
    let _ = state.circle_tx.send(CircleBroadcastEvent::Notification {
        user_id,
        kind: kind.to_string(),
        reference_id,
    });
    Ok(())
}

// ─── LISTE & DETAIL ───

pub async fn list_reads(db: &SqlitePool, viewer_id: i64) -> AppResult<Vec<ReadListItem>> {
    sync_linked_progress(db, viewer_id).await?;
    let rounds: Vec<(i64, String, String, i64, String, Option<String>, String, Option<String>, String, Option<i64>)> = sqlx::query_as(
        r#"
        SELECT r.id, r.title, r.authors, r.owner_id, u.username, u.display_name,
               r.status, r.target_date, r.created_at, r.page_count
        FROM group_reads r
        JOIN users u ON u.id = r.owner_id
        WHERE r.owner_id = ?
           OR r.id IN (SELECT read_id FROM group_read_members WHERE user_id = ?)
        ORDER BY (r.status = 'active') DESC, COALESCE(r.target_date, '9999-12-31') ASC, r.id DESC
        LIMIT 200
        "#,
    )
    .bind(viewer_id)
    .bind(viewer_id)
    .fetch_all(db)
    .await?;

    // Eigene Mitgliedschaften (Status, Buch, Fortschritt) in einer Abfrage.
    let own_rows: Vec<(i64, String, Option<String>, i64, Option<String>, Option<i64>, Option<i64>)> = sqlx::query_as(
        sqlx::AssertSqlSafe(format!(
            r#"
            SELECT m.read_id, m.state, m.book_id, m.progress_percent AS progress,
                   b.title, b.has_cover, b.cover_version
            FROM group_read_members m
                LEFT JOIN books b ON b.id = m.book_id
            WHERE m.user_id = ?
            "#
        )),
    )
    .bind(viewer_id)
    .fetch_all(db)
    .await?;
    let mut mine: std::collections::HashMap<i64, (String, Option<String>, i64, bool, i64)> =
        std::collections::HashMap::new();
    for (rid, state, book_id, progress, _title, has_cover, cover_version) in own_rows {
        mine.insert(
            rid,
            (state, book_id, progress, has_cover.unwrap_or(0) == 1, cover_version.unwrap_or(0)),
        );
    }

    // Fortschritt aller angenommenen Mitglieder für die Karten.
    let member_rows: Vec<(i64, i64, String, Option<String>, i64, bool)> = sqlx::query_as(
        sqlx::AssertSqlSafe(format!(
            r#"
            SELECT m.read_id, m.user_id, u.username, u.display_name, m.progress_percent AS progress,
                   (r.owner_id = m.user_id) AS is_owner
            FROM group_read_members m
            JOIN group_reads r ON r.id = m.read_id
            JOIN users u ON u.id = m.user_id
                WHERE m.state = 'accepted'
              AND m.read_id IN (
                  SELECT id FROM group_reads WHERE owner_id = ?
                  UNION
                  SELECT read_id FROM group_read_members WHERE user_id = ?
              )
            ORDER BY is_owner DESC, m.joined_at ASC, m.user_id ASC
            "#
        )),
    )
    .bind(viewer_id)
    .bind(viewer_id)
    .fetch_all(db)
    .await?;
    let mut members_by_round: std::collections::HashMap<i64, Vec<ReadMemberView>> = std::collections::HashMap::new();
    for (rid, uid, username, display_name, progress, is_owner) in member_rows {
        members_by_round.entry(rid).or_default().push(ReadMemberView {
            user_id: uid,
            username,
            display_name,
            progress_percent: progress,
            finished: progress >= 100,
            is_owner,
            is_me: uid == viewer_id,
        });
    }

    let mut out = Vec::with_capacity(rounds.len());
    for (id, title, authors, owner_id, owner_username, owner_display_name, status, target_date, created_at, page_count) in rounds {
        let mem = mine.get(&id).cloned();
        let is_owner = owner_id == viewer_id;
        let my_state = if is_owner {
            "owner".to_string()
        } else {
            mem.as_ref().map(|m| m.0.clone()).unwrap_or_else(|| "invited".into())
        };
        let (my_book_id, my_book_has_cover, my_book_cover_version, my_progress_percent) = match &mem {
            Some((state, book_id, progress, has_cover, cover_version)) if state == "accepted" || is_owner => {
                (book_id.clone(), *has_cover, *cover_version, Some(*progress))
            }
            _ => (None, false, 0, None),
        };
        // Eingeladene sehen keine Mitglieder und keinen Fortschritt.
        let members = if my_state == "invited" {
            Vec::new()
        } else {
            members_by_round.remove(&id).unwrap_or_default()
        };
        out.push(ReadListItem {
            id,
            title,
            authors: split_authors(&authors),
            owner_id,
            owner_username,
            owner_display_name,
            my_state,
            status,
            target_date,
            page_count,
            my_book_id,
            my_book_has_cover,
            my_book_cover_version,
            my_progress_percent,
            members,
            created_at,
        });
    }
    Ok(out)
}

pub async fn get_read(db: &SqlitePool, read_id: i64, viewer_id: i64) -> AppResult<ReadDetail> {
    let state = viewer_state(db, read_id, viewer_id).await?.ok_or(AppError::NotFound)?;
    let round = load_round(db, read_id).await?;

    if state == "invited" {
        // Nur Einladung, Titel und Ersteller.
        return Ok(ReadDetail {
            round: ReadRoundInfo {
                id: round.id,
                title: round.title,
                authors: Vec::new(),
                isbn13: None,
                page_count: None,
                target_date: None,
                note: None,
                status: round.status,
                owner_id: round.owner_id,
                owner_username: round.owner_username,
                owner_display_name: round.owner_display_name,
                created_at: round.created_at,
                ended_at: None,
            },
            viewer: ReadViewer {
                state,
                my_progress_percent: None,
                my_book_id: None,
                can_write: false,
            },
            members: Vec::new(),
            comments: Vec::new(),
        });
    }

    sync_linked_progress(db, viewer_id).await?;
    let (progress, book_id) = my_progress(db, read_id, viewer_id).await?;
    let viewer_is_owner = state == "owner";
    let members = accepted_members(db, read_id, viewer_id).await?;
    let comments = load_comments(db, read_id, viewer_id, progress, viewer_is_owner).await?;

    Ok(ReadDetail {
        viewer: ReadViewer {
            state: state.clone(),
            my_progress_percent: progress,
            my_book_id: book_id,
            can_write: round.status == "active",
        },
        round,
        members,
        comments,
    })
}

// ─── RUNDE ANLEGEN, ÄNDERN, BEENDEN, LÖSCHEN ───

pub async fn create_read(db: &SqlitePool, owner_id: i64, input: CreateReadInput) -> AppResult<ReadDetail> {
    let target_date = validate_target_date(input.target_date)?;
    if let Some(d) = &target_date {
        if d.as_str() < today().as_str() {
            return Err(AppError::bad("Das Zieldatum liegt in der Vergangenheit."));
        }
    }
    let note = validate_note(input.note)?;
    let book_id = clean(input.book_id);

    let (title, authors, isbn13, page_count) = if let Some(bid) = &book_id {
        let (t, a, i, p) = own_book_copy(db, owner_id, bid).await?;
        (t, a, i, p)
    } else {
        let t = validate_title(input.title.as_deref().unwrap_or(""))?;
        let a = input
            .authors
            .unwrap_or_default()
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>();
        (t, a, clean(input.isbn13), validate_page_count(input.page_count)?)
    };
    let title = validate_title(&title)?;
    let page_count = validate_page_count(page_count)?;

    let mut tx = crate::util::begin_write(db).await?;
    let now = now_iso();
    let read_id: i64 = sqlx::query_scalar(
        r#"
        INSERT INTO group_reads (owner_id, title, authors, isbn13, page_count, target_date, note, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
        RETURNING id
        "#,
    )
    .bind(owner_id)
    .bind(&title)
    .bind(serde_json::to_string(&authors).unwrap_or_else(|_| "[]".into()))
    .bind(&isbn13)
    .bind(page_count)
    .bind(&target_date)
    .bind(&note)
    .bind(&now)
    .bind(&now)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO group_read_members (read_id, user_id, state, book_id, progress_percent, invited_at, joined_at, updated_at)
         VALUES (?, ?, 'accepted', NULL, 0, ?, ?, ?)",
    )
    .bind(read_id)
    .bind(owner_id)
    .bind(&now)
    .bind(&now)
    .bind(&now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    if let Some(bid) = &book_id {
        let progress = derived_progress(db, owner_id, bid).await?.unwrap_or(0);
        sqlx::query(
            "UPDATE group_read_members SET book_id = ?, progress_percent = ?, updated_at = ?
             WHERE read_id = ? AND user_id = ?",
        )
        .bind(bid)
        .bind(progress)
        .bind(now_iso())
        .bind(read_id)
        .bind(owner_id)
        .execute(db)
        .await?;
    }

    get_read(db, read_id, owner_id).await
}

pub async fn update_read(db: &SqlitePool, owner_id: i64, read_id: i64, input: UpdateReadInput) -> AppResult<ReadDetail> {
    let round = require_owner(db, read_id, owner_id).await?;
    ensure_active(&round)?;
    let title = validate_title(&input.title)?;
    let target_date = validate_target_date(input.target_date)?;
    let note = validate_note(input.note)?;
    let page_count = validate_page_count(input.page_count)?;
    let authors: Vec<String> = input
        .authors
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    sqlx::query(
        "UPDATE group_reads SET title = ?, authors = ?, isbn13 = ?, page_count = ?, target_date = ?, note = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(&title)
    .bind(serde_json::to_string(&authors).unwrap_or_else(|_| "[]".into()))
    .bind(clean(input.isbn13))
    .bind(page_count)
    .bind(&target_date)
    .bind(&note)
    .bind(now_iso())
    .bind(read_id)
    .execute(db)
    .await?;
    get_read(db, read_id, owner_id).await
}

pub async fn end_read(db: &SqlitePool, owner_id: i64, read_id: i64) -> AppResult<ReadDetail> {
    let round = require_owner(db, read_id, owner_id).await?;
    ensure_active(&round)?;
    sync_linked_progress(db, owner_id).await?;
    let now = now_iso();
    sqlx::query("UPDATE group_reads SET status = 'ended', ended_at = ?, updated_at = ? WHERE id = ?")
        .bind(&now)
        .bind(&now)
        .bind(read_id)
        .execute(db)
        .await?;
    get_read(db, read_id, owner_id).await
}

pub async fn delete_read(db: &SqlitePool, owner_id: i64, read_id: i64) -> AppResult<()> {
    require_owner(db, read_id, owner_id).await?;
    sqlx::query("DELETE FROM group_reads WHERE id = ?")
        .bind(read_id)
        .execute(db)
        .await?;
    Ok(())
}

// ─── EINLADEN, ANNEHMEN, VERLASSEN ───

pub async fn invite(state: &AppState, owner_id: i64, read_id: i64, user_id: i64) -> AppResult<ReadDetail> {
    let round = require_owner(&state.db, read_id, owner_id).await?;
    ensure_active(&round)?;
    if user_id == owner_id {
        return Err(AppError::bad("Du bist bereits Ersteller dieser Runde."));
    }
    // Dieselbe Regel wie `list_members`: nur Nutzer, die der Ersteller im Lesekreis sieht.
    let visible = list_members(&state.db, owner_id).await?.iter().any(|m| m.user_id == user_id);
    if !visible {
        return Err(AppError::NotFound);
    }
    let existing: Option<String> = sqlx::query_scalar(
        "SELECT state FROM group_read_members WHERE read_id = ? AND user_id = ?",
    )
    .bind(read_id)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?;
    match existing.as_deref() {
        Some("accepted") => {
            return Err(AppError::bad("Dieser Nutzer macht bereits mit."));
        }
        Some(_) => {
            // Bereits eingeladen: keine zweite Benachrichtigung.
            return get_read(&state.db, read_id, owner_id).await;
        }
        None => {}
    }
    sqlx::query(
        "INSERT INTO group_read_members (read_id, user_id, state, progress_percent, invited_at, updated_at)
         VALUES (?, ?, 'invited', 0, ?, ?)",
    )
    .bind(read_id)
    .bind(user_id)
    .bind(now_iso())
    .bind(now_iso())
    .execute(&state.db)
    .await?;
    notify(state, user_id, "read_invite", read_id).await?;
    get_read(&state.db, read_id, owner_id).await
}

/// Verknüpftes Buch prüfen und Fortschritt festlegen. Ohne Angabe wird der Buchstand genommen.
async fn resolve_progress(
    db: &SqlitePool,
    user_id: i64,
    book_id: Option<&str>,
    progress: Option<i64>,
) -> AppResult<i64> {
    if let Some(p) = progress {
        return validate_percent(p);
    }
    match book_id {
        Some(bid) => Ok(derived_progress(db, user_id, bid).await?.unwrap_or(0)),
        None => Ok(0),
    }
}

async fn check_own_book(db: &SqlitePool, user_id: i64, book_id: Option<&str>) -> AppResult<()> {
    if let Some(bid) = book_id {
        own_book_copy(db, user_id, bid).await?;
    }
    Ok(())
}

pub async fn accept(db: &SqlitePool, viewer_id: i64, read_id: i64, input: AcceptInput) -> AppResult<ReadDetail> {
    let round = load_round(db, read_id).await?;
    match viewer_state(db, read_id, viewer_id).await? {
        Some(s) if s == "invited" => {}
        Some(_) => return Err(AppError::bad("Du bist bereits dabei.")),
        None => return Err(AppError::NotFound),
    }
    ensure_active(&round)?;
    let book_id = clean(input.book_id);
    check_own_book(db, viewer_id, book_id.as_deref()).await?;
    let progress = resolve_progress(db, viewer_id, book_id.as_deref(), input.progress_percent).await?;
    let now = now_iso();
    sqlx::query(
        "UPDATE group_read_members SET state = 'accepted', book_id = ?, progress_percent = ?, joined_at = ?, updated_at = ?
         WHERE read_id = ? AND user_id = ? AND state = 'invited'",
    )
    .bind(&book_id)
    .bind(progress)
    .bind(&now)
    .bind(&now)
    .bind(read_id)
    .bind(viewer_id)
    .execute(db)
    .await?;
    get_read(db, read_id, viewer_id).await
}

/// Ablehnen (Einladung) oder Verlassen (angenommen). Der Fortschritt verschwindet sofort.
pub async fn leave(db: &SqlitePool, viewer_id: i64, read_id: i64) -> AppResult<()> {
    let round = load_round(db, read_id).await?;
    if round.owner_id == viewer_id {
        return Err(AppError::bad(
            "Der Ersteller kann die Runde nicht verlassen. Beende oder lösche sie stattdessen.",
        ));
    }
    let res = sqlx::query("DELETE FROM group_read_members WHERE read_id = ? AND user_id = ?")
        .bind(read_id)
        .bind(viewer_id)
        .execute(db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

/// Eigener Fortschritt: Buch verknüpfen/lösen und Prozent setzen. Nur angenommene Mitglieder.
pub async fn set_progress(db: &SqlitePool, viewer_id: i64, read_id: i64, input: ProgressInput) -> AppResult<ReadDetail> {
    let round = load_round(db, read_id).await?;
    require_participant(db, read_id, viewer_id).await?;
    ensure_active(&round)?;
    let book_id = clean(input.book_id);
    if book_id.is_none() && input.progress_percent.is_none() {
        return Err(AppError::bad("Bitte gib einen Fortschritt in Prozent an."));
    }
    check_own_book(db, viewer_id, book_id.as_deref()).await?;
    let progress = resolve_progress(db, viewer_id, book_id.as_deref(), input.progress_percent).await?;
    sqlx::query(
        "UPDATE group_read_members SET book_id = ?, progress_percent = ?, updated_at = ?
         WHERE read_id = ? AND user_id = ?",
    )
    .bind(&book_id)
    .bind(progress)
    .bind(now_iso())
    .bind(read_id)
    .bind(viewer_id)
    .execute(db)
    .await?;
    get_read(db, read_id, viewer_id).await
}

/// Eigene Bücher, die zur Runde passen: gleiche ISBN, gleicher Titel, plus Ausgaben derselben Werkgruppe.
pub async fn suggest_books(db: &SqlitePool, viewer_id: i64, read_id: i64) -> AppResult<Vec<ReadBookSuggestion>> {
    require_participant(db, read_id, viewer_id).await?;
    let round = load_round(db, read_id).await?;
    let rows: Vec<(String, String, String, Option<String>, Option<i64>, bool, i64)> = sqlx::query_as(
        r#"
        WITH seed AS (
            SELECT b.id FROM books b
            WHERE b.added_by = ?1
              AND ((?2 IS NOT NULL AND b.isbn13 = ?2) OR LOWER(b.title) = LOWER(?3))
        ),
        seed_works AS (
            SELECT DISTINCT wb.work_id FROM work_books wb
            WHERE wb.user_id = ?1 AND wb.book_id IN (SELECT id FROM seed)
        ),
        cand AS (
            SELECT id FROM seed
            UNION
            SELECT wb.book_id FROM work_books wb
            WHERE wb.user_id = ?1 AND wb.work_id IN (SELECT work_id FROM seed_works)
        )
        SELECT b.id, b.title, b.authors, b.isbn13, b.page_count, b.has_cover, b.cover_version
        FROM books b
        WHERE b.id IN (SELECT id FROM cand) AND b.added_by = ?1
        ORDER BY LOWER(b.title) ASC
        LIMIT 20
        "#,
    )
    .bind(viewer_id)
    .bind(clean(round.isbn13.clone()))
    .bind(&round.title)
    .fetch_all(db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(id, title, authors, isbn13, page_count, has_cover, cover_version)| ReadBookSuggestion {
            id,
            title,
            authors: split_authors(&authors),
            isbn13,
            page_count,
            has_cover,
            cover_version,
        })
        .collect())
}

// ─── KOMMENTARE ───

pub async fn add_comment(state: &AppState, viewer_id: i64, read_id: i64, input: CommentInput) -> AppResult<ReadCommentView> {
    let round = load_round(&state.db, read_id).await?;
    require_participant(&state.db, read_id, viewer_id).await?;
    ensure_active(&round)?;
    let body = input.body.trim().to_string();
    if body.is_empty() {
        return Err(AppError::bad("Der Kommentar ist leer."));
    }
    if body.chars().count() > COMMENT_MAX {
        return Err(AppError::bad("Der Kommentar ist zu lang (höchstens 2000 Zeichen)."));
    }
    sync_linked_progress(&state.db, viewer_id).await?;
    let (own_progress, _) = my_progress(&state.db, read_id, viewer_id).await?;
    let progress = match input.progress_percent {
        Some(p) => validate_percent(p)?,
        None => own_progress.unwrap_or(0),
    };
    let created_at = now_iso();
    let comment_id: i64 = sqlx::query_scalar(
        "INSERT INTO group_read_comments (read_id, user_id, progress_percent, body, created_at)
         VALUES (?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(read_id)
    .bind(viewer_id)
    .bind(progress)
    .bind(&body)
    .bind(&created_at)
    .fetch_one(&state.db)
    .await?;

    // Benachrichtigung: höchstens eine ungelesene je Runde und Nutzer. Ohne Kommentartext.
    let members: Vec<i64> = sqlx::query_scalar(
        "SELECT user_id FROM group_read_members WHERE read_id = ? AND state = 'accepted' AND user_id != ?",
    )
    .bind(read_id)
    .bind(viewer_id)
    .fetch_all(&state.db)
    .await?;
    for uid in members {
        let unread: Option<i64> = sqlx::query_scalar(
            "SELECT id FROM notifications WHERE user_id = ? AND kind = 'read_comment' AND reference_id = ? AND read_at IS NULL LIMIT 1",
        )
        .bind(uid)
        .bind(read_id)
        .fetch_optional(&state.db)
        .await?;
        if unread.is_none() {
            notify(state, uid, "read_comment", read_id).await?;
        }
    }

    let viewer_is_owner = round.owner_id == viewer_id;
    let all = load_comments(&state.db, read_id, viewer_id, own_progress, viewer_is_owner).await?;
    all.into_iter()
        .find(|c| c.id == comment_id)
        .ok_or(AppError::NotFound)
}

pub async fn delete_comment(db: &SqlitePool, viewer_id: i64, read_id: i64, comment_id: i64) -> AppResult<()> {
    let round = load_round(db, read_id).await?;
    require_participant(db, read_id, viewer_id).await?;
    ensure_active(&round)?;
    let author: Option<i64> = sqlx::query_scalar(
        "SELECT user_id FROM group_read_comments WHERE id = ? AND read_id = ?",
    )
    .bind(comment_id)
    .bind(read_id)
    .fetch_optional(db)
    .await?;
    let author = author.ok_or(AppError::NotFound)?;
    if author != viewer_id && round.owner_id != viewer_id {
        return Err(AppError::Forbidden("Du darfst nur deine eigenen Kommentare löschen.".into()));
    }
    sqlx::query("DELETE FROM group_read_comments WHERE id = ?")
        .bind(comment_id)
        .execute(db)
        .await?;
    Ok(())
}

/// Bewusst aufdecken: liefert genau diesen Kommentar mit Text. Nichts wird gespeichert.
pub async fn reveal_comment(db: &SqlitePool, viewer_id: i64, read_id: i64, comment_id: i64) -> AppResult<ReadCommentView> {
    let state = require_participant(db, read_id, viewer_id).await?;
    let row: Option<(i64, String, Option<String>, i64, String, String)> = sqlx::query_as(
        r#"
        SELECT c.user_id, u.username, u.display_name, c.progress_percent, c.body, c.created_at
        FROM group_read_comments c
        JOIN users u ON u.id = c.user_id
        WHERE c.id = ? AND c.read_id = ?
        "#,
    )
    .bind(comment_id)
    .bind(read_id)
    .fetch_optional(db)
    .await?;
    let (uid, username, display_name, progress, body, created_at) = row.ok_or(AppError::NotFound)?;
    let is_own = uid == viewer_id;
    Ok(ReadCommentView {
        id: comment_id,
        user_id: uid,
        username,
        display_name,
        progress_percent: progress,
        created_at,
        is_own,
        can_delete: is_own || state == "owner",
        hidden: false,
        body: Some(body),
    })
}
