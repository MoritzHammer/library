//! Bestenlisten (T65) und Startseiten-Regale mit Listencovern (T67).
//!
//! Die Listen liegen als JSON unter `src/booklists/` und werden per `include_str!` eingebettet.
//! Eine neue Liste braucht nur eine neue JSON-Datei und eine Zeile in `SOURCES`.
//! Abgleich mit der Bibliothek: ISBN zuerst, sonst Schlüssel aus Titel und Nachname des ersten Autors.

use std::{
    collections::{HashMap, HashSet},
    sync::OnceLock,
};

use axum::{
    extract::{Extension, Path, State},
    http::header,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    shelves::DEFAULT_WISHLIST_NAME,
    state::AppState,
    util::{normalize_isbn, now_iso},
    visibility,
};

/// Register aller Bestenlisten in Anzeigereihenfolge.
const SOURCES: &[&str] = &[
    include_str!("booklists/dw-100.json"),
    include_str!("booklists/zeit-bibliothek.json"),
    include_str!("booklists/nyt-21st-century.json"),
    include_str!("booklists/guardian-100-novels.json"),
    include_str!("booklists/modern-library-100.json"),
    include_str!("booklists/time-100.json"),
    include_str!("booklists/greatest-books.json"),
    include_str!("booklists/bbc-100-novels.json"),
];

/// Gemeinsame Alias-Tabelle (T77): deutsche und englische Ausgaben, Autorenschreibweisen.
const ALIASES: &str = include_str!("booklists/aliases.json");

/// Einträge pro Regal auf der öffentlichen Startseite.
pub const FEATURED_SHELF_SIZE: usize = 14;
/// Höchstens so viele Cover-Auflösungen pro Durchlauf (Start und täglich).
const COVER_PASS_LIMIT: usize = 120;
/// Nach so vielen Fehlschlägen wird ein Cover nicht mehr versucht.
const MAX_COVER_ATTEMPTS: i64 = 5;

const ARTICLES: &[&str] = &["der", "die", "das", "the", "a", "an", "le", "la"];

// ─── DATENMODELL ───

#[derive(Deserialize)]
struct RawList {
    id: String,
    title: String,
    source_label: String,
    source_url: String,
    language: String,
    #[serde(default = "default_true")]
    ranked: bool,
    #[serde(default)]
    pending: bool,
    entries: Vec<RawEntry>,
}

fn default_true() -> bool {
    true
}

#[derive(Deserialize)]
struct RawAliases {
    authors: Vec<Vec<String>>,
    works: Vec<RawWork>,
}

#[derive(Deserialize)]
struct RawWork {
    author: String,
    titles: Vec<String>,
}

/// Zuordnung für den sprachübergreifenden Abgleich.
#[derive(Debug, Default, PartialEq)]
pub struct AliasMaps {
    /// Nachname (normalisiert) -> kanonischer Nachname.
    authors: HashMap<String, String>,
    /// Schlüssel (Titel|Nachname) -> kanonischer Schlüssel des Werks.
    works: HashMap<String, String>,
}

/// Baut die Zuordnung. Ein Schlüssel darf nur einem Werk zugeordnet sein.
fn build_alias_maps(raw: &str) -> Result<AliasMaps, String> {
    let r: RawAliases = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let mut maps = AliasMaps::default();
    for group in &r.authors {
        let Some(canon) = group.first() else { continue };
        let canon = fold(canon).split_whitespace().collect::<Vec<_>>().join(" ");
        for name in group {
            maps.authors.insert(fold(name).split_whitespace().collect::<Vec<_>>().join(" "), canon.clone());
        }
    }
    for work in &r.works {
        let Some(first) = work.titles.first() else {
            return Err(format!("Werk ohne Titel: {}", work.author));
        };
        let canonical = match_key_raw(first, &work.author, &maps);
        for title in &work.titles {
            let key = match_key_raw(title, &work.author, &maps);
            match maps.works.get(&key) {
                Some(existing) if *existing != canonical => {
                    return Err(format!("Alias „{title}“ gehört zu zwei Werken"));
                }
                _ => {
                    maps.works.insert(key, canonical.clone());
                }
            }
        }
    }
    Ok(maps)
}

fn alias_maps() -> &'static AliasMaps {
    static MAPS: OnceLock<AliasMaps> = OnceLock::new();
    MAPS.get_or_init(|| build_alias_maps(ALIASES).expect("Alias-Tabelle ist ungültig"))
}

#[derive(Deserialize)]
struct RawEntry {
    rank: u32,
    title: String,
    author: String,
    #[serde(default)]
    year: Option<i32>,
    #[serde(default)]
    isbn: Option<String>,
}

#[derive(Debug)]
pub struct Entry {
    pub rank: u32,
    pub title: String,
    pub author: String,
    pub year: Option<i32>,
    pub isbn13: Option<String>,
    key: String,
}

#[derive(Debug)]
pub struct BookList {
    pub id: String,
    pub title: String,
    pub source_label: String,
    pub source_url: String,
    pub language: String,
    pub ranked: bool,
    /// Liste ist angelegt, die Einträge folgen noch. Wird in der UI ausgegraut.
    pub pending: bool,
    pub entries: Vec<Entry>,
}

fn parse_list(raw: &str) -> Result<BookList, String> {
    let r: RawList = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let entries = r
        .entries
        .into_iter()
        .map(|e| {
            let isbn13 = e.isbn.as_deref().and_then(normalize_isbn).map(|(i13, _)| i13);
            let key = canon_key(&match_key(&e.title, &e.author));
            Entry {
                rank: e.rank,
                title: e.title,
                author: e.author,
                year: e.year,
                isbn13,
                key,
            }
        })
        .collect();
    Ok(BookList {
        id: r.id,
        title: r.title,
        source_label: r.source_label,
        source_url: r.source_url,
        language: r.language,
        ranked: r.ranked,
        pending: r.pending,
        entries,
    })
}

/// Alle Listen, einmal geparst.
pub fn lists() -> &'static [BookList] {
    static LISTS: OnceLock<Vec<BookList>> = OnceLock::new();
    LISTS.get_or_init(|| {
        SOURCES
            .iter()
            .map(|raw| parse_list(raw).expect("Bestenliste ist ungültig"))
            .collect()
    })
}

fn index() -> &'static Index {
    static INDEX: OnceLock<Index> = OnceLock::new();
    INDEX.get_or_init(|| build_index(lists()))
}

// ─── NORMALISIERUNG & ABGLEICH ───

/// Verweis auf einen Eintrag: (Index der Liste, Index des Eintrags).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Hit {
    pub list: usize,
    pub entry: usize,
}

#[derive(Default)]
pub struct Index {
    by_key: HashMap<String, Vec<Hit>>,
    by_isbn: HashMap<String, Vec<Hit>>,
}

pub fn build_index(lists: &[BookList]) -> Index {
    let mut idx = Index::default();
    for (li, list) in lists.iter().enumerate() {
        for (ei, entry) in list.entries.iter().enumerate() {
            let hit = Hit { list: li, entry: ei };
            idx.by_key.entry(entry.key.clone()).or_default().push(hit);
            if let Some(i13) = &entry.isbn13 {
                idx.by_isbn.entry(i13.clone()).or_default().push(hit);
            }
        }
    }
    idx
}

/// Ein eigenes Buch für den Abgleich.
#[derive(Debug, Clone)]
pub struct OwnedBook {
    pub id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub isbn13: Option<String>,
    pub isbn10: Option<String>,
    /// Steht in der Bibliothek (nicht nur als Wunsch).
    pub in_library: bool,
    pub on_wishlist: bool,
    /// Werk-Gruppe des Nutzers (T16).
    pub work_id: Option<String>,
}

#[derive(Default)]
pub struct Matches {
    /// Eintrag -> Index des passenden Buchs in der Eingabeliste (nur Bibliotheksbücher).
    pub owned: HashMap<Hit, usize>,
    /// Einträge, die auf der Wunschliste stehen -> Index des Wunsch-Buchs.
    pub wished: HashMap<Hit, usize>,
}

/// Schlüssel aus Titel und Nachname des ersten Autors (Autorenschreibweise vereinheitlicht).
pub fn match_key(title: &str, author: &str) -> String {
    match_key_raw(title, author, alias_maps())
}

fn match_key_raw(title: &str, author: &str, maps: &AliasMaps) -> String {
    let surname = surname_key(author);
    let surname = maps.authors.get(&surname).cloned().unwrap_or(surname);
    format!("{}|{}", title_key(title), surname)
}

/// Führt einen Schlüssel auf das kanonische Werk der Alias-Tabelle zurück.
pub fn canon_key(key: &str) -> String {
    alias_maps().works.get(key).cloned().unwrap_or_else(|| key.to_string())
}

/// Kleinschreibung, Diakritika und Satzzeichen weg, führender Artikel weg, Untertitel abgeschnitten.
pub fn title_key(raw: &str) -> String {
    let folded = fold(cut_subtitle(raw));
    let mut words: Vec<&str> = folded.split_whitespace().collect();
    if words.len() > 1 && ARTICLES.contains(&words[0]) {
        words.remove(0);
    }
    words.join(" ")
}

/// Nachname: vor dem Komma bei „Nachname, Vorname“, sonst das letzte Wort.
pub fn surname_key(author: &str) -> String {
    let first = author.split(';').next().unwrap_or("").trim();
    let name = match first.split_once(',') {
        Some((sur, _)) => sur,
        None => first.split_whitespace().last().unwrap_or(""),
    };
    fold(name).split_whitespace().collect::<Vec<_>>().join(" ")
}

fn cut_subtitle(raw: &str) -> &str {
    let mut end = raw.len();
    if let Some(i) = raw.find(':') {
        end = end.min(i);
    }
    if let Some(i) = raw.find(". ") {
        end = end.min(i);
    }
    &raw[..end]
}

fn fold(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for c in raw.to_lowercase().chars() {
        match c {
            'ä' | 'à' | 'á' | 'â' | 'ã' | 'å' => out.push('a'),
            'ö' | 'ò' | 'ó' | 'ô' | 'õ' | 'ø' => out.push('o'),
            'ü' | 'ù' | 'ú' | 'û' => out.push('u'),
            'è' | 'é' | 'ê' | 'ë' => out.push('e'),
            'ì' | 'í' | 'î' | 'ï' => out.push('i'),
            'ç' => out.push('c'),
            'ñ' => out.push('n'),
            'ý' | 'ÿ' => out.push('y'),
            'ł' => out.push('l'),
            'ß' => out.push_str("ss"),
            'æ' => out.push_str("ae"),
            'œ' => out.push_str("oe"),
            c if c.is_alphanumeric() => out.push(c),
            _ => out.push(' '),
        }
    }
    out
}

fn hits_for(index: &Index, book: &OwnedBook) -> Vec<Hit> {
    let mut out: Vec<Hit> = Vec::new();
    for raw in [book.isbn13.as_deref(), book.isbn10.as_deref()].into_iter().flatten() {
        if let Some((i13, _)) = normalize_isbn(raw) {
            if let Some(hits) = index.by_isbn.get(&i13) {
                out.extend(hits.iter().copied());
            }
        }
    }
    if out.is_empty() {
        let author = book.authors.first().map(String::as_str).unwrap_or("");
        if let Some(hits) = index.by_key.get(&canon_key(&match_key(&book.title, author))) {
            out.extend(hits.iter().copied());
        }
    }
    out.sort_by_key(|h| (h.list, h.entry));
    out.dedup();
    out
}

/// Ordnet jedem Listeneintrag höchstens ein eigenes Buch zu (ISBN vor Titelschlüssel).
/// Ein Werk (T16) gilt als vorhanden, wenn eine seiner Ausgaben in der Bibliothek steht:
/// Treffer einer Ausgabe zählen dann auch für die übrigen Ausgaben derselben Gruppe.
pub fn match_books(index: &Index, books: &[OwnedBook]) -> Matches {
    let mut m = Matches::default();
    let direct: Vec<Vec<Hit>> = books.iter().map(|b| hits_for(index, b)).collect();
    for (bi, book) in books.iter().enumerate() {
        for hit in &direct[bi] {
            if book.on_wishlist {
                m.wished.entry(*hit).or_insert(bi);
            }
            if book.in_library {
                m.owned.entry(*hit).or_insert(bi);
            }
        }
    }
    // Gruppen-Treffer: Treffer einer Ausgabe (auch Wunschbuch) gelten für das ganze Werk.
    // Ist eine Ausgabe in der Bibliothek, wird der Eintrag ihr zugeordnet.
    let mut anchors: HashMap<&str, usize> = HashMap::new();
    let mut work_hits: HashMap<&str, Vec<Hit>> = HashMap::new();
    for (bi, book) in books.iter().enumerate() {
        if let Some(work) = book.work_id.as_deref() {
            if book.in_library {
                anchors.entry(work).or_insert(bi);
            }
            work_hits.entry(work).or_default().extend(direct[bi].iter().copied());
        }
    }
    for (work, hits) in &work_hits {
        if let Some(&anchor) = anchors.get(work) {
            for hit in hits {
                m.owned.entry(*hit).or_insert(anchor);
            }
        }
    }
    m
}

// ─── DATENBANK ───

/// Lädt alle eigenen Bücher mit einer Abfrage (Bibliothek und Wunschliste).
async fn load_owned_books(db: &SqlitePool, user_id: i64) -> AppResult<Vec<OwnedBook>> {
    let sql = format!(
        "SELECT b.id, b.title, b.authors, b.isbn13, b.isbn10, COALESCE(rs.ownership, 'none') AS ownership,
                wb.work_id,
                EXISTS (
                    SELECT 1 FROM shelf_books sb JOIN shelves s ON s.id = sb.shelf_id
                    WHERE sb.book_id = b.id AND s.user_id = {user_id}
                      AND (s.is_default = 1 OR s.name = ? COLLATE NOCASE)
                ) AS on_wishlist
         FROM books b
         LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = {user_id}
         LEFT JOIN work_books wb ON wb.book_id = b.id AND wb.user_id = {user_id}
         WHERE {}",
        visibility::own("b", user_id)
    );
    let rows: Vec<(String, String, String, Option<String>, Option<String>, String, Option<String>, i64)> =
        sqlx::query_as(&sql).bind(DEFAULT_WISHLIST_NAME).fetch_all(db).await?;
    Ok(rows
        .into_iter()
        .map(|(id, title, authors, isbn13, isbn10, ownership, work_id, wish)| {
            let on_wishlist = wish != 0;
            OwnedBook {
                id,
                title,
                authors: serde_json::from_str(&authors).unwrap_or_default(),
                isbn13,
                isbn10,
                in_library: !(ownership == "none" && on_wishlist),
                on_wishlist,
                work_id,
            }
        })
        .collect())
}

// ─── HTTP: BESTENLISTEN ───

#[derive(Serialize)]
pub struct ListSummary {
    pub id: String,
    pub title: String,
    pub source_label: String,
    pub source_url: String,
    pub language: String,
    pub ranked: bool,
    pub pending: bool,
    pub count: usize,
    pub owned_count: usize,
}

fn owned_count(list_idx: usize, list: &BookList, m: &Matches) -> usize {
    (0..list.entries.len())
        .filter(|&ei| m.owned.contains_key(&Hit { list: list_idx, entry: ei }))
        .count()
}

pub async fn list_booklists(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
) -> AppResult<Json<Vec<ListSummary>>> {
    let books = load_owned_books(&state.db, user.id).await?;
    let m = match_books(index(), &books);
    let out = lists()
        .iter()
        .enumerate()
        .map(|(li, l)| ListSummary {
            id: l.id.clone(),
            title: l.title.clone(),
            source_label: l.source_label.clone(),
            source_url: l.source_url.clone(),
            language: l.language.clone(),
            ranked: l.ranked,
            pending: l.pending,
            count: l.entries.len(),
            owned_count: owned_count(li, l, &m),
        })
        .collect();
    Ok(Json(out))
}

#[derive(Serialize)]
pub struct EntryOut {
    pub rank: Option<u32>,
    pub title: String,
    pub author: String,
    pub year: Option<i32>,
    pub isbn13: Option<String>,
    pub owned_book_id: Option<String>,
    pub on_wishlist: bool,
    /// Buch auf der Wunschliste (ohne Besitz), damit ein Import es umwidmet statt zu duplizieren.
    pub wishlist_book_id: Option<String>,
}

#[derive(Serialize)]
pub struct ListDetail {
    #[serde(flatten)]
    pub summary: ListSummary,
    pub entries: Vec<EntryOut>,
}

pub async fn get_booklist(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(id): Path<String>,
) -> AppResult<Json<ListDetail>> {
    let (li, list) = lists()
        .iter()
        .enumerate()
        .find(|(_, l)| l.id == id)
        .ok_or(AppError::NotFound)?;
    let books = load_owned_books(&state.db, user.id).await?;
    let m = match_books(index(), &books);
    let entries = list
        .entries
        .iter()
        .enumerate()
        .map(|(ei, e)| {
            let hit = Hit { list: li, entry: ei };
            EntryOut {
                rank: list.ranked.then_some(e.rank),
                title: e.title.clone(),
                author: e.author.clone(),
                year: e.year,
                isbn13: e.isbn13.clone(),
                owned_book_id: m.owned.get(&hit).map(|&bi| books[bi].id.clone()),
                on_wishlist: m.wished.contains_key(&hit),
                wishlist_book_id: m.wished.get(&hit).map(|&bi| books[bi].id.clone()),
            }
        })
        .collect();
    Ok(Json(ListDetail {
        summary: ListSummary {
            id: list.id.clone(),
            title: list.title.clone(),
            source_label: list.source_label.clone(),
            source_url: list.source_url.clone(),
            language: list.language.clone(),
            ranked: list.ranked,
            pending: list.pending,
            count: list.entries.len(),
            owned_count: owned_count(li, list, &m),
        },
        entries,
    }))
}

#[derive(Serialize)]
pub struct BookListHit {
    pub list_id: String,
    pub title: String,
    pub ranked: bool,
    pub rank: Option<u32>,
}

/// Listen und Rang eines eigenen Buchs (404 für fremde oder unbekannte Bücher).
pub async fn book_booklists(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path(book_id): Path<String>,
) -> AppResult<Json<Vec<BookListHit>>> {
    let books = load_owned_books(&state.db, user.id).await?;
    let book = books.into_iter().find(|b| b.id == book_id).ok_or(AppError::NotFound)?;
    let out = hits_for(index(), &book)
        .into_iter()
        .map(|h| {
            let list = &lists()[h.list];
            BookListHit {
                list_id: list.id.clone(),
                title: list.title.clone(),
                ranked: list.ranked,
                rank: list.ranked.then(|| list.entries[h.entry].rank),
            }
        })
        .collect();
    Ok(Json(out))
}

/// Andere Listen, in denen derselbe Eintrag (ISBN oder Titel + Nachname) vorkommt.
pub fn other_hits(index: &Index, lists: &[BookList], li: usize, ei: usize) -> Vec<Hit> {
    let e = &lists[li].entries[ei];
    let mut out: Vec<Hit> = Vec::new();
    if let Some(i13) = &e.isbn13 {
        if let Some(h) = index.by_isbn.get(i13) {
            out.extend(h.iter().copied());
        }
    }
    if let Some(h) = index.by_key.get(&e.key) {
        out.extend(h.iter().copied());
    }
    out.retain(|h| h.list != li);
    out.sort_by_key(|h| (h.list, h.entry));
    out.dedup_by_key(|h| h.list);
    out
}

#[derive(Serialize)]
pub struct EntryDetail {
    pub list: ListSummary,
    pub index: usize,
    pub entry: EntryOut,
    pub cover_url: Option<String>,
    pub also_in: Vec<BookListHit>,
}

/// Ein einzelner Listeneintrag für die Detailseite (Besitz/Wunschliste des Nutzers, Cover, weitere Listen).
pub async fn get_booklist_entry(
    State(state): State<AppState>,
    Extension(user): Extension<CurrentUser>,
    Path((id, ei)): Path<(String, usize)>,
) -> AppResult<Json<EntryDetail>> {
    let all = lists();
    let (li, list) = all.iter().enumerate().find(|(_, l)| l.id == id).ok_or(AppError::NotFound)?;
    let e = list.entries.get(ei).ok_or(AppError::NotFound)?;
    let books = load_owned_books(&state.db, user.id).await?;
    let m = match_books(index(), &books);
    let hit = Hit { list: li, entry: ei };
    let has_cover: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM booklist_covers WHERE list_id = ? AND rank = ? AND status = 'ok'",
    )
    .bind(&list.id)
    .bind(e.rank as i64)
    .fetch_optional(&state.db)
    .await?;
    let also_in = other_hits(index(), all, li, ei)
        .into_iter()
        .map(|h| {
            let l = &all[h.list];
            BookListHit {
                list_id: l.id.clone(),
                title: l.title.clone(),
                ranked: l.ranked,
                rank: l.ranked.then(|| l.entries[h.entry].rank),
            }
        })
        .collect();
    Ok(Json(EntryDetail {
        list: ListSummary {
            id: list.id.clone(),
            title: list.title.clone(),
            source_label: list.source_label.clone(),
            source_url: list.source_url.clone(),
            language: list.language.clone(),
            ranked: list.ranked,
            pending: list.pending,
            count: list.entries.len(),
            owned_count: owned_count(li, list, &m),
        },
        index: ei,
        entry: EntryOut {
            rank: list.ranked.then_some(e.rank),
            title: e.title.clone(),
            author: e.author.clone(),
            year: e.year,
            isbn13: e.isbn13.clone(),
            owned_book_id: m.owned.get(&hit).map(|&bi| books[bi].id.clone()),
            on_wishlist: m.wished.contains_key(&hit),
            wishlist_book_id: m.wished.get(&hit).map(|&bi| books[bi].id.clone()),
        },
        cover_url: has_cover.map(|_| format!("/api/public/booklist-covers/{}/{}", list.id, e.rank)),
        also_in,
    }))
}

// ─── STARTSEITE: REGALE OHNE NUTZER (T67) ───

#[derive(Serialize)]
pub struct FeaturedBook {
    pub rank: Option<u32>,
    pub title: String,
    pub author: String,
    pub year: Option<i32>,
    pub cover_url: Option<String>,
}

#[derive(Serialize)]
pub struct FeaturedShelf {
    pub list_id: String,
    pub title: String,
    pub source_label: String,
    pub source_url: String,
    pub books: Vec<FeaturedBook>,
}

fn u64_of(seed: &str) -> u64 {
    let digest = Sha256::digest(seed.as_bytes());
    u64::from_be_bytes(<[u8; 8]>::try_from(&digest[..8]).unwrap_or([0; 8]))
}

/// Wählt die Regale für ein Datum (deterministisch). Mit einer befüllten Liste teilen sich
/// beide Regale deren Einträge ohne Überschneidung; mit mehreren Listen kommen zwei verschiedene Listen.
pub fn featured_for_date(
    lists: &[BookList],
    covers: &HashSet<(String, u32)>,
    date: &str,
    size: usize,
) -> Vec<FeaturedShelf> {
    let candidates: Vec<usize> = lists
        .iter()
        .enumerate()
        .filter(|(_, l)| !l.pending && !l.entries.is_empty())
        .map(|(i, _)| i)
        .collect();
    if candidates.is_empty() || size == 0 {
        return Vec::new();
    }
    let seed = u64_of(&format!("seed|{date}"));
    let n = candidates.len() as u64;
    // Paare aus (Liste, Scheibe): Scheibe 0 und 1 bedeuten die ersten zwei Abschnitte der Ordnung.
    let slots: Vec<(usize, usize)> = if n == 1 {
        vec![(candidates[0], 0), (candidates[0], 1)]
    } else {
        let first = (seed % n) as usize;
        let offset = 1 + ((seed / n) % (n - 1)) as usize;
        let second = (first + offset) % candidates.len();
        vec![(candidates[first], 0), (candidates[second], 0)]
    };

    slots
        .into_iter()
        .filter_map(|(li, slot)| {
            let list = &lists[li];
            let mut order: Vec<usize> = (0..list.entries.len()).collect();
            order.sort_by_cached_key(|&i| u64_of(&format!("{date}|{}|{}", list.id, list.entries[i].rank)));
            let books: Vec<FeaturedBook> = order
                .into_iter()
                .skip(slot * size)
                .take(size)
                .map(|i| {
                    let e = &list.entries[i];
                    let has_cover = covers.contains(&(list.id.clone(), e.rank));
                    FeaturedBook {
                        rank: list.ranked.then_some(e.rank),
                        title: e.title.clone(),
                        author: e.author.clone(),
                        year: e.year,
                        cover_url: has_cover.then(|| format!("/api/public/booklist-covers/{}/{}", list.id, e.rank)),
                    }
                })
                .collect();
            (!books.is_empty()).then(|| FeaturedShelf {
                list_id: list.id.clone(),
                title: list.title.clone(),
                source_label: list.source_label.clone(),
                source_url: list.source_url.clone(),
                books,
            })
        })
        .collect()
}

fn seconds_until_midnight() -> i64 {
    let now = chrono::Local::now().naive_local();
    let next = (now.date() + chrono::Days::new(1))
        .and_hms_opt(0, 0, 0)
        .unwrap_or(now);
    (next - now).num_seconds().max(60)
}

/// Öffentlich, ohne Nutzerdaten: nur generische Listeneinträge und Cover-Pfade.
pub async fn featured_shelves(State(state): State<AppState>) -> AppResult<Response> {
    let date = chrono::Local::now().format("%Y-%m-%d").to_string();
    let rows: Vec<(String, i64)> =
        sqlx::query_as("SELECT list_id, rank FROM booklist_covers WHERE status = 'ok'")
            .fetch_all(&state.db)
            .await?;
    let covers: HashSet<(String, u32)> = rows
        .into_iter()
        .map(|(list, rank)| (list, rank as u32))
        .collect();
    let shelves = featured_for_date(lists(), &covers, &date, FEATURED_SHELF_SIZE);
    let body = serde_json::json!({ "date": date, "shelves": shelves });
    Ok((
        [(header::CACHE_CONTROL, format!("public, max-age={}", seconds_until_midnight()))],
        Json(body),
    )
        .into_response())
}

/// Öffentliches Listencover (Thumbnail) nur für als „ok“ gespeicherte Einträge.
pub async fn get_booklist_cover(
    State(state): State<AppState>,
    Path((list_id, rank)): Path<(String, u32)>,
) -> AppResult<Response> {
    if !lists().iter().any(|l| l.id == list_id) {
        return Err(AppError::NotFound);
    }
    let file: Option<String> = sqlx::query_scalar(
        "SELECT cover_path FROM booklist_covers WHERE list_id = ? AND rank = ? AND status = 'ok'",
    )
    .bind(&list_id)
    .bind(rank as i64)
    .fetch_optional(&state.db)
    .await?;
    let name = file.ok_or(AppError::NotFound)?;
    let bytes = tokio::fs::read(state.config.covers_dir().join(&name))
        .await
        .map_err(|_| AppError::NotFound)?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/jpeg"),
            (header::CACHE_CONTROL, "public, max-age=86400"),
        ],
        bytes,
    )
        .into_response())
}

// ─── COVER-AUFLÖSUNG IM HINTERGRUND ───

fn cover_file_name(list_id: &str, rank: u32) -> String {
    format!("booklist_{list_id}_{rank}_thumb.jpg")
}

fn parse_ts(raw: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(raw).ok().map(|d| d.timestamp())
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct CoverPassReport {
    pub tried: usize,
    pub ok: usize,
    pub failed: usize,
}

/// Fälligkeit: fehlende und ausstehende Einträge sofort, Fehlschläge mit wachsendem Abstand (2 Tage je Versuch).
fn is_due(status: Option<(&str, i64, Option<i64>)>, now: i64) -> bool {
    match status {
        None => true,
        Some(("ok", _, _)) => false,
        Some(("pending", _, _)) => true,
        Some((_, attempts, at)) => {
            attempts < MAX_COVER_ATTEMPTS
                && at.map_or(true, |t| now >= t + attempts * 2 * 86_400)
        }
    }
}

async fn fetch_list_cover(state: &AppState, title: &str, author: &str, isbn13: Option<&str>) -> Option<Vec<u8>> {
    let mut urls: Vec<String> = Vec::new();
    if let Some(i13) = isbn13 {
        urls.push(format!("https://portal.dnb.de/opac/mvb/cover?isbn={i13}"));
    }
    if let Ok(Some(cand)) = crate::providers::bookcover::search_cover(state, title, Some(author), isbn13).await {
        urls.push(cand.url);
    }
    if let Ok(cands) = crate::providers::itunes::search_covers(state, &format!("{title} {author}")).await {
        if let Some(cand) = cands.into_iter().next() {
            urls.push(cand.url);
        }
    }
    if let Some(i13) = isbn13 {
        urls.push(format!("https://covers.openlibrary.org/b/isbn/{i13}-L.jpg?default=false"));
    }
    for url in urls {
        if let Ok((bytes, _)) = crate::net::fetch_image(state, &url, crate::covers::MAX_COVER_BYTES).await {
            return Some(bytes);
        }
    }
    None
}

/// Löst fällige Cover auf (höchstens `limit`), speichert Thumbnails im Cover-Ordner und merkt den Status.
pub async fn resolve_pending_covers(state: &AppState, limit: usize) -> AppResult<CoverPassReport> {
    let rows: Vec<(String, i64, String, i64, Option<String>)> =
        sqlx::query_as("SELECT list_id, rank, status, attempts, resolved_at FROM booklist_covers")
            .fetch_all(&state.db)
            .await?;
    let known: HashMap<(String, u32), (String, i64, Option<String>)> = rows
        .into_iter()
        .map(|(l, r, s, a, t)| ((l, r as u32), (s, a, t)))
        .collect();

    let now = chrono::Utc::now().timestamp();
    let mut due: Vec<(&'static BookList, &'static Entry)> = Vec::new();
    'outer: for list in lists().iter().filter(|l| !l.pending) {
        for entry in &list.entries {
            let status = known
                .get(&(list.id.clone(), entry.rank))
                .map(|(s, a, t)| (s.as_str(), *a, t.as_deref().and_then(parse_ts)));
            if is_due(status, now) {
                due.push((list, entry));
                if due.len() >= limit {
                    break 'outer;
                }
            }
        }
    }

    let mut report = CoverPassReport::default();
    for (list, entry) in due {
        let attempts = known
            .get(&(list.id.clone(), entry.rank))
            .map(|(_, a, _)| *a)
            .unwrap_or(0);
        let _permit = state.cover_semaphore.acquire().await.ok();
        let stored = match fetch_list_cover(state, &entry.title, &entry.author, entry.isbn13.as_deref()).await {
            Some(bytes) => store_list_cover(state, &list.id, entry.rank, bytes).await,
            None => None,
        };
        report.tried += 1;
        let at = now_iso();
        match stored {
            Some(name) => {
                report.ok += 1;
                upsert_cover_row(state, &list.id, entry.rank, "ok", attempts, &at, Some(&name)).await?;
            }
            None => {
                report.failed += 1;
                upsert_cover_row(state, &list.id, entry.rank, "failed", attempts + 1, &at, None).await?;
            }
        }
    }
    Ok(report)
}

async fn store_list_cover(state: &AppState, list_id: &str, rank: u32, bytes: Vec<u8>) -> Option<String> {
    let (_, thumb) = tokio::task::spawn_blocking(move || crate::covers::process(&bytes))
        .await
        .ok()?
        .ok()?;
    let name = cover_file_name(list_id, rank);
    tokio::fs::write(state.config.covers_dir().join(&name), thumb).await.ok()?;
    Some(name)
}

async fn upsert_cover_row(
    state: &AppState,
    list_id: &str,
    rank: u32,
    status: &str,
    attempts: i64,
    resolved_at: &str,
    cover_path: Option<&str>,
) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO booklist_covers (list_id, rank, status, attempts, resolved_at, cover_path)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(list_id, rank) DO UPDATE SET
             status = excluded.status, attempts = excluded.attempts,
             resolved_at = excluded.resolved_at, cover_path = excluded.cover_path",
    )
    .bind(list_id)
    .bind(rank as i64)
    .bind(status)
    .bind(attempts)
    .bind(resolved_at)
    .bind(cover_path)
    .execute(&state.db)
    .await?;
    Ok(())
}

/// Ein Durchlauf für den Scheduler (beim Start und einmal pro Tag).
pub async fn run_cover_pass(state: &AppState) {
    match resolve_pending_covers(state, COVER_PASS_LIMIT).await {
        Ok(r) => tracing::info!(tried = r.tried, ok = r.ok, failed = r.failed, "booklist cover pass"),
        Err(err) => tracing::warn!(error = %err, "booklist cover pass failed"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Synthetische Testlisten (keine echten Listendaten).
    fn synthetic(json_lists: &[&str]) -> Vec<BookList> {
        json_lists.iter().map(|raw| parse_list(raw).unwrap()).collect()
    }

    const LIST_A: &str = r#"{
        "id": "test-a", "title": "Testliste A", "source_label": "Test", "source_url": "https://example.invalid/a",
        "language": "de", "ranked": true,
        "entries": [
            {"rank": 1, "title": "Der Testroman: Ein Untertitel", "author": "Max Muster"},
            {"rank": 2, "title": "Zweites Probebuch", "author": "Lena Beispiel", "isbn": "978-3-16-148410-0"},
            {"rank": 3, "title": "Übungsfall", "author": "Ana Örtlich"}
        ]
    }"#;

    const LIST_B: &str = r#"{
        "id": "test-b", "title": "Testliste B", "source_label": "Test", "source_url": "https://example.invalid/b",
        "language": "en", "ranked": false,
        "entries": [
            {"rank": 1, "title": "The Sample Book", "author": "Kim Probe"},
            {"rank": 2, "title": "Another Sample", "author": "Kim Probe"}
        ]
    }"#;

    fn owned(id: &str, title: &str, author: &str, isbn13: Option<&str>, in_library: bool, on_wishlist: bool) -> OwnedBook {
        OwnedBook {
            id: id.into(),
            title: title.into(),
            authors: vec![author.into()],
            isbn13: isbn13.map(String::from),
            isbn10: None,
            in_library,
            on_wishlist,
            work_id: None,
        }
    }

    #[test]
    fn work_counts_as_owned_when_any_edition_is_in_library() {
        let lists = synthetic(&[LIST_A]);
        let index = build_index(&lists);
        // Bibliotheksausgabe ohne Treffer, Wunschausgabe desselben Werks trifft Eintrag 3.
        let mut lib = owned("own-lib", "Ganz anderer Titel", "Ohne Bezug", None, true, false);
        lib.work_id = Some("w1".into());
        let mut wish = owned("own-wish", "Übungsfall", "Ana Örtlich", None, false, true);
        wish.work_id = Some("w1".into());
        let books = vec![lib, wish];
        let m = match_books(&index, &books);
        let hit = Hit { list: 0, entry: 2 };
        assert_eq!(m.owned.get(&hit), Some(&0), "Werk zählt als vorhanden");
        assert_eq!(m.wished.get(&hit), Some(&1));
        // Ohne Werkzuordnung bleibt es beim Einzelbuch.
        let mut alone = owned("own-wish", "Übungsfall", "Ana Örtlich", None, false, true);
        alone.work_id = None;
        let m2 = match_books(&index, &[owned("own-lib", "Ganz anderer Titel", "Ohne Bezug", None, true, false), alone]);
        assert!(!m2.owned.contains_key(&hit));
    }

    fn entry_hit(list_id: &str, title: &str) -> Hit {
        let list = lists().iter().position(|l| l.id == list_id).expect("Liste fehlt");
        let entry = lists()[list].entries.iter().position(|e| e.title == title).expect("Eintrag fehlt");
        Hit { list, entry }
    }

    #[test]
    fn alias_table_is_valid_and_each_key_belongs_to_one_work() {
        let maps = build_alias_maps(ALIASES).expect("Alias-Tabelle muss gültig sein");
        // Zwei Werke derselben Autorin bzw. desselben Autors dürfen nie denselben Schlüssel teilen.
        let raw: RawAliases = serde_json::from_str(ALIASES).unwrap();
        let mut seen: HashMap<String, String> = HashMap::new();
        for work in &raw.works {
            let canonical = canon_key(&match_key(&work.titles[0], &work.author));
            for title in &work.titles {
                let key = match_key_raw(title, &work.author, &maps);
                let previous = seen.insert(key.clone(), canonical.clone());
                assert!(previous.is_none_or(|p| p == canonical), "Schlüssel {key} gehört zu zwei Werken");
            }
        }
        // Jeder Titel eines Werks führt auf dasselbe kanonische Werk.
        for work in &raw.works {
            let canonical = match_key(&work.titles[0], &work.author);
            for title in &work.titles {
                assert_eq!(canon_key(&match_key(title, &work.author)), canonical, "{title}");
            }
        }
    }

    #[test]
    fn alias_conflict_is_rejected() {
        let raw = r#"{"authors": [], "works": [
            {"author": "Franz Kafka", "titles": ["The Trial", "Der Prozess"]},
            {"author": "Franz Kafka", "titles": ["Der Prozess"]}
        ]}"#;
        assert!(build_alias_maps(raw).is_err());
    }

    #[test]
    fn german_edition_in_library_matches_english_list_entry() {
        let book = owned("own-de", "Der Prozess", "Franz Kafka", None, true, false);
        assert!(hits_for(index(), &book).contains(&entry_hit("greatest-books", "The Trial")));
        let book = owned("own-de2", "Die Verwandlung", "Kafka, Franz", None, true, false);
        assert!(hits_for(index(), &book).contains(&entry_hit("greatest-books", "The Metamorphosis")));
    }

    #[test]
    fn english_title_matches_german_list_entry_with_author_spelling() {
        let book = owned("own-en", "Crime and Punishment", "Fjodor Dostojewski", None, true, false);
        assert!(hits_for(index(), &book).contains(&entry_hit("greatest-books", "Crime and Punishment")));
        let book = owned("own-ru", "Krieg und Frieden", "Leo Tolstoi", None, true, false);
        assert!(hits_for(index(), &book).contains(&entry_hit("greatest-books", "War and Peace")));
        let book = owned("own-h", "Harry Potter und der Stein der Weisen", "J. K. Rowling", None, true, false);
        assert!(hits_for(index(), &book).contains(&entry_hit("bbc-100-novels", "Harry Potter and the Philosopher's Stone")));
    }

    #[test]
    fn alias_does_not_match_same_title_by_other_author() {
        let book = owned("own-x", "Der Prozess", "Anna Mustermann", None, true, false);
        assert!(hits_for(index(), &book).is_empty());
        let book = owned("own-y", "The Trial", "Someone Else", None, true, false);
        assert!(hits_for(index(), &book).is_empty());
    }

    #[test]
    fn other_hits_finds_same_book_in_other_lists_only() {
        const LIST_C: &str = r#"{
            "id": "test-c", "title": "Testliste C", "source_label": "Test", "source_url": "https://example.invalid/c",
            "language": "de", "ranked": true,
            "entries": [
                {"rank": 1, "title": "Der Testroman", "author": "M. Muster"},
                {"rank": 2, "title": "Ganz anderes Buch", "author": "Max Muster"}
            ]
        }"#;
        let lists = synthetic(&[LIST_A, LIST_B, LIST_C]);
        let idx = build_index(&lists);
        // „Der Testroman: Ein Untertitel“ (A, Eintrag 0) steht auch in C als Eintrag 0.
        let hits = other_hits(&idx, &lists, 0, 0);
        assert_eq!(hits, vec![Hit { list: 2, entry: 0 }]);
        // Kein Treffer in der eigenen Liste und keiner für ein Buch, das nur einmal vorkommt.
        assert!(other_hits(&idx, &lists, 1, 0).is_empty());
    }

    #[test]
    fn title_key_strips_article_subtitle_and_diacritics() {
        assert_eq!(title_key("Der Testroman: Ein Untertitel"), "testroman");
        assert_eq!(title_key("Die Probe. Der Rest"), "probe");
        assert_eq!(title_key("The Sample Book"), "sample book");
        assert_eq!(title_key("Übungsfall"), "ubungsfall");
        assert_eq!(title_key("Straße"), "strasse");
        // Ein einzelnes Wort wird nicht als Artikel gewertet.
        assert_eq!(title_key("Der"), "der");
    }

    #[test]
    fn surname_key_handles_both_name_orders() {
        assert_eq!(surname_key("Max Muster"), "muster");
        assert_eq!(surname_key("Muster, Max"), "muster");
        assert_eq!(surname_key("Anna Maria Örtlich"), "ortlich");
        assert_eq!(surname_key("Kim Probe; Zweiter Autor"), "probe");
    }

    #[test]
    fn match_by_key_and_isbn_with_single_assignment() {
        let lists = synthetic(&[LIST_A, LIST_B]);
        let index = build_index(&lists);
        let books = vec![
            // Titel mit anderer Schreibweise und Untertitel trifft Eintrag 1 der Liste A.
            owned("own-1", "Testroman", "Max Muster", None, true, false),
            // ISBN trifft Eintrag 2 auch bei abweichendem Titel.
            owned("own-2", "Ganz anderer Titel", "Ohne Bezug", Some("9783161484100"), true, false),
            // Nur Wunschliste: zählt nicht als Besitz, aber als Wunsch.
            owned("own-3", "The Sample Book", "Kim Probe", None, false, true),
        ];
        let m = match_books(&index, &books);

        let a1 = Hit { list: 0, entry: 0 };
        let a2 = Hit { list: 0, entry: 1 };
        let b1 = Hit { list: 1, entry: 0 };
        assert_eq!(m.owned.get(&a1), Some(&0));
        assert_eq!(m.owned.get(&a2), Some(&1));
        assert!(!m.owned.contains_key(&b1), "Wunschbuch zählt nicht als im Besitz");
        assert_eq!(m.wished.get(&b1), Some(&2));
        assert!(!m.wished.contains_key(&a1));
    }

    #[test]
    fn book_matching_one_hit_per_list_entry_and_unmatched_untouched() {
        let lists = synthetic(&[LIST_A]);
        let index = build_index(&lists);
        let books = vec![owned("own-x", "Völlig Anderes", "Niemand Bekannt", None, true, false)];
        let m = match_books(&index, &books);
        assert!(m.owned.is_empty());
        assert!(hits_for(&index, &books[0]).is_empty());
    }

    #[test]
    fn featured_single_list_gives_two_disjoint_shelves() {
        let lists = synthetic(&[LIST_A]);
        let covers = HashSet::new();
        let shelves = featured_for_date(&lists, &covers, "2026-12-16", 2);
        assert_eq!(shelves.len(), 2);
        let first: Vec<&str> = shelves[0].books.iter().map(|b| b.title.as_str()).collect();
        let second: Vec<&str> = shelves[1].books.iter().map(|b| b.title.as_str()).collect();
        assert_eq!(first.len(), 2);
        assert_eq!(second.len(), 1, "nur drei Einträge: zweites Regal bekommt den Rest");
        assert!(first.iter().all(|t| !second.contains(t)));
    }

    #[test]
    fn featured_is_deterministic_and_uses_pending_free_lists() {
        let mut pending = synthetic(&[LIST_A, LIST_B]);
        pending[1].pending = true;
        let covers = HashSet::new();
        let a = featured_for_date(&pending, &covers, "2026-12-16", 14);
        let b = featured_for_date(&pending, &covers, "2026-12-16", 14);
        // Nur eine befüllte Liste mit drei Einträgen: das zweite Regal bliebe leer und entfällt.
        assert_eq!(a.len(), 1);
        assert_eq!(a[0].list_id, "test-a");
        assert_eq!(a[0].books.len(), 3);
        assert_eq!(a[0].books[0].title, b[0].books[0].title);
        // Mit zwei befüllten Listen kommen zwei verschiedene Listen.
        let both = synthetic(&[LIST_A, LIST_B]);
        let shelves = featured_for_date(&both, &covers, "2026-12-16", 14);
        assert_eq!(shelves.len(), 2);
        assert_ne!(shelves[0].list_id, shelves[1].list_id);
    }

    #[test]
    fn featured_cover_url_only_for_resolved_covers() {
        let lists = synthetic(&[LIST_A]);
        let covers: HashSet<(String, u32)> = [("test-a".to_string(), 1)].into_iter().collect();
        let shelves = featured_for_date(&lists, &covers, "2026-12-16", 14);
        let with_cover: Vec<&FeaturedBook> = shelves
            .iter()
            .flat_map(|s| s.books.iter())
            .filter(|b| b.cover_url.is_some())
            .collect();
        assert_eq!(with_cover.len(), 1);
        assert_eq!(with_cover[0].cover_url.as_deref(), Some("/api/public/booklist-covers/test-a/1"));
    }

    #[test]
    fn cover_due_rules() {
        let now = 1_000_000_000;
        assert!(is_due(None, now));
        assert!(is_due(Some(("pending", 0, None)), now));
        assert!(!is_due(Some(("ok", 0, Some(now))), now));
        assert!(!is_due(Some(("failed", 1, Some(now))), now), "Backoff läuft noch");
        assert!(is_due(Some(("failed", 1, Some(now - 3 * 86_400))), now));
        assert!(!is_due(Some(("failed", MAX_COVER_ATTEMPTS, Some(0))), now), "nach Höchstzahl keine Versuche mehr");
    }

    #[test]
    fn registry_lists_parse_with_unique_ids_and_ranks() {
        let all = lists();
        assert_eq!(all.len(), SOURCES.len());
        let ids: HashSet<&str> = all.iter().map(|l| l.id.as_str()).collect();
        assert_eq!(ids.len(), all.len(), "Listen-IDs müssen eindeutig sein");
        assert_eq!(all[0].id, "dw-100", "Reihenfolge der Oberfläche beginnt mit dw-100");
        for list in all {
            let ranks: HashSet<u32> = list.entries.iter().map(|e| e.rank).collect();
            assert_eq!(ranks.len(), list.entries.len(), "Ränge müssen eindeutig sein: {}", list.id);
            if list.pending {
                assert!(list.entries.is_empty(), "Platzhalter ohne Einträge: {}", list.id);
            }
        }
    }

    #[tokio::test]
    async fn owned_books_and_book_endpoint_are_private() {
        let (state, uid) = crate::test_support::test_state("booklists_private").await;
        let other: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('anna') RETURNING id")
            .fetch_one(&state.db)
            .await
            .unwrap();
        let now = now_iso();
        for (id, owner) in [("bk_own", uid), ("bk_other", other)] {
            sqlx::query(
                "INSERT INTO books (id, title, authors, added_by, created_at, updated_at) VALUES (?, ?, '[\"Max Muster\"]', ?, ?, ?)",
            )
            .bind(id)
            .bind(id)
            .bind(owner)
            .bind(&now)
            .bind(&now)
            .execute(&state.db)
            .await
            .unwrap();
        }
        let books = load_owned_books(&state.db, uid).await.unwrap();
        let ids: Vec<&str> = books.iter().map(|b| b.id.as_str()).collect();
        assert_eq!(ids, vec!["bk_own"], "fremde Bücher dürfen nicht im Abgleich landen");
        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}
