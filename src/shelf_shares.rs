//! Regale als öffentliche Seite (`/s/r/{token}`): ein Lesejahr, ein eigenes Regal, ein Tag und mehr.
//!
//! `what` sagt, was gezeigt wird, z. B. `jahr/2026` oder `regal/{id}`. Der Inhalt entsteht bei jedem Aufruf neu aus Sicht
//! des Besitzers. Nach außen gehen nur Titel, Autoren, Seitenzahl, Bewertung und Cover, bei einem Lesejahr auch die
//! Seiten je Monat. Bücher, die er als privat markiert hat, fehlen immer.

use std::{
    collections::{BTreeMap, HashMap, HashSet},
    net::SocketAddr,
};

use axum::{
    extract::{ConnectInfo, Extension, Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};

use crate::{
    auth::CurrentUser,
    books::{self, BookSummary},
    cover_tones, covers, diary,
    error::{AppError, AppResult},
    public,
    shares::{compute_expires_at, html_response, new_token, not_found_page, qr_response},
    shelf_gifts::{self, WISHES},
    shelves,
    state::AppState,
    tags, top_ten,
    util::now_iso,
    visibility::Scope,
};

// HTML, Kopfzeile und Adressprüfung der öffentlichen Seite gehören dem Kit.
#[path = "../kit/rust/src/share_page.rs"]
mod share_page;

const MAX_WHAT: usize = 300;
const MAX_LINKS: i64 = 200;
/// Ab so vielen Büchern steht eine Reihe, ein Autor oder ein Genre zur Auswahl.
const MIN_SERIES: usize = 2;
const MIN_NAMED: usize = 3;

/// Feste Auswahl ohne Zusatz: Kennung und Titel.
const LISTS: [(&str, &str); 5] = [
    ("gelesen", "Alle gelesenen Bücher"),
    ("lieblinge", "Lieblingsbücher"),
    ("liest", "Lese ich gerade"),
    (WISHES, "Wunschliste"),
    ("alle", "Alle Bücher"),
];

/// Dieselben Felder wie bei `mountShelf` im Kit.
#[derive(Debug, Serialize)]
pub struct Shelf {
    owner: String,
    title: String,
    mark: Option<String>,
    unit: &'static str,
    nouns: [&'static str; 2],
    /// Name der Reihenfolge, in der die Bücher kommen.
    order: &'static str,
    review: Option<Review>,
    /// Öffentliche Seite: Der Besitzer nimmt Buchvorschläge an.
    tips: bool,
    /// Wunschregal: Besucher können etwas als Geschenk reservieren.
    gifts: bool,
    /// Nur in der Vorschau des Besitzers: wie viele Wünsche reserviert sind.
    #[serde(skip_serializing_if = "Option::is_none")]
    reserved: Option<usize>,
    partner: Option<Partner>,
    items: Vec<Item>,
}

impl Shelf {
    pub fn ids(&self) -> HashSet<String> {
        self.items.iter().map(|i| i.id.clone()).collect()
    }
}

/// Ein zweites Regal auf derselben Seite. Der Browser des Besuchers holt es, nie dieser Server.
#[derive(Debug, Clone, Serialize)]
struct Partner {
    url: String,
    mode: String,
}

/// Zahlen für den Jahresrückblick, den Rest rechnet das Kit aus den Büchern.
#[derive(Debug, Default, Serialize)]
struct Review {
    /// Seiten je Monat, Januar zuerst.
    months: [i64; 12],
    /// Platz 1 der Top 10 dieses Jahres.
    favorite: Option<String>,
}

#[derive(Debug, Serialize)]
struct Item {
    id: String,
    title: String,
    by: Option<String>,
    size: Option<i64>,
    /// 1 bis 10, 10 bekommt das Lesezeichen.
    rating: Option<i64>,
    cover: Option<String>,
    /// Nur bei einem Lesejahr: Monat, in dem das Buch beendet wurde.
    month: Option<u32>,
    /// Farbe des Covers, siehe cover_tones.rs.
    tone: Option<String>,
    #[serde(skip)]
    cover_version: i64,
}

#[derive(Debug, Serialize)]
pub struct Group {
    label: &'static str,
    items: Vec<Choice>,
}

#[derive(Debug, Serialize)]
pub struct Choice {
    what: String,
    label: String,
    count: usize,
}

#[derive(Debug, Serialize, FromRow)]
pub struct Link {
    /// Zugleich der geheime Teil der Adresse.
    id: String,
    what: String,
    expires_at: Option<String>,
    #[sqlx(default)]
    path: String,
    #[serde(skip)]
    partner_url: Option<String>,
    #[serde(skip)]
    mode: String,
    #[sqlx(skip)]
    partner: Option<Partner>,
}

impl Link {
    fn with_path(mut self) -> Self {
        self.path = format!("/s/r/{}", self.id);
        self.partner = self.partner_url.take().map(|url| Partner { url, mode: self.mode.clone() });
        self
    }
}

/// Alles, was der Nutzer sieht und nicht als privat markiert hat.
struct Library {
    books: Vec<BookSummary>,
    diary: Vec<diary::Entry>,
    top: Vec<top_ten::TopBook>,
    shelves: Vec<shelves::Shelf>,
    tags: Vec<tags::Tag>,
}

impl Library {
    async fn load(db: &SqlitePool, user: i64) -> AppResult<Self> {
        let mut books = books::list(db, user, Scope::All, None).await?;
        books.retain(|b| !b.is_private);
        let open: HashSet<&str> = books.iter().map(|b| b.id.as_str()).collect();
        let mut diary = diary::list(db, user).await?;
        diary.retain(|e| open.contains(e.id.as_str()));
        let mut top = top_ten::list(db, user).await?;
        top.retain(|t| t.position.is_some() && open.contains(t.id.as_str()));
        Ok(Self { diary, top, shelves: shelves::list_shelves(db, user).await?, tags: tags::list_tags(db, user).await?, books })
    }

    /// Titel, Zusatz und Bücher in der Reihenfolge, in der sie im Regal stehen, je mit Bewertung.
    fn pick(&self, what: &str) -> AppResult<(String, Option<String>, Vec<(&BookSummary, Option<i64>)>)> {
        let by_author = |keep: &dyn Fn(&BookSummary) -> bool| {
            let mut found: Vec<&BookSummary> = self.books.iter().filter(|b| keep(b)).collect();
            found.sort_by_cached_key(|b| (b.authors.first().map(|a| a.to_lowercase()), b.title.to_lowercase()));
            found
        };
        let own = |title: &str, books| Ok((title.to_string(), None, rated(books)));
        if let Some((_, title)) = LISTS.iter().find(|(key, _)| *key == what) {
            return own(title, match what {
                "gelesen" => {
                    let mut read: Vec<&BookSummary> = self.books.iter().filter(|b| b.status == "read").collect();
                    read.sort_by(|a, b| b.finished_at.cmp(&a.finished_at));
                    read
                }
                "lieblinge" => by_author(&|b| b.rating == Some(10)),
                "liest" => by_author(&|b| b.status == "reading"),
                WISHES => {
                    let list = self.shelves.iter().find(|s| s.is_default).map(|s| s.id.as_str());
                    let mut wishes = by_author(&|b| b.shelf_ids.iter().any(|s| Some(s.as_str()) == list) && !books::is_owned_in_library(&b.ownership));
                    wishes.sort_by_key(|b| std::cmp::Reverse(b.wishlist_rank.unwrap_or(0)));
                    wishes
                }
                _ => by_author(&|b| b.is_mine),
            });
        }
        let (kind, key) = what.split_once('/').ok_or(AppError::NotFound)?;
        match kind {
            "jahr" => {
                let by_id = self.by_id();
                let mut seen = HashSet::new();
                // Zweimal im selben Jahr gelesen: Es zählt der letzte Durchgang, das Tagebuch beginnt mit dem neuesten.
                let mut read: Vec<_> = self
                    .diary
                    .iter()
                    .filter(|e| e.finished_on.get(..4) == Some(key) && seen.insert(e.id.as_str()))
                    .filter_map(|e| Some((*by_id.get(e.id.as_str())?, e.rating)))
                    .collect();
                read.reverse();
                Ok(("Gelesen".into(), Some(year(key)?.to_string()), read))
            }
            "top" => {
                let (wanted, by_id) = (year(key)?, self.by_id());
                let books = self.top.iter().filter(|t| t.year == wanted).filter_map(|t| by_id.get(t.id.as_str()).copied()).collect();
                Ok(("Top 10".into(), Some(wanted.to_string()), rated(books)))
            }
            "regal" => {
                let shelf = self.shelves.iter().find(|s| s.id == key).ok_or(AppError::NotFound)?;
                own(&shelf.name, by_author(&|b| match &shelf.book_ids {
                    Some(ids) => ids.contains(&b.id),
                    None => b.shelf_ids.iter().any(|s| s == key),
                }))
            }
            "tag" => {
                let tag = self.tags.iter().find(|t| t.id == key).ok_or(AppError::NotFound)?;
                own(&tag.name, by_author(&|b| b.tags.iter().any(|t| t.id == key)))
            }
            "reihe" => {
                let mut books = by_author(&|b| b.is_mine && b.series.as_deref() == Some(key));
                books.sort_by(|a, b| a.series_index.unwrap_or(f64::MAX).total_cmp(&b.series_index.unwrap_or(f64::MAX)));
                own(key, books)
            }
            "autor" => own(key, by_author(&|b| b.is_mine && b.authors.iter().any(|a| a == key))),
            "genre" => own(key, by_author(&|b| b.is_mine && b.genres.iter().any(|g| g == key))),
            _ => Err(AppError::NotFound),
        }
    }

    /// Monat, in dem ein Buch im Jahr zuletzt beendet wurde. Das Tagebuch beginnt mit dem neuesten Eintrag.
    fn months(&self, year: &str) -> HashMap<&str, u32> {
        let mut months = HashMap::new();
        for entry in self.diary.iter().filter(|e| e.finished_on.get(..4) == Some(year)) {
            if let Some(month) = entry.finished_on.get(5..7).and_then(|m| m.parse().ok()).filter(|m| (1..=12).contains(m)) {
                months.entry(entry.id.as_str()).or_insert(month);
            }
        }
        months
    }

    /// Gezählt wird in dem Monat, in dem ein Buch beendet wurde, jedes einmal wie im Regal.
    fn review(&self, year: i64) -> Review {
        let mut review = Review { favorite: self.top.iter().find(|t| t.year == year && t.position == Some(1)).map(|t| t.id.clone()), ..Review::default() };
        let (prefix, mut seen) = (format!("{year}-"), HashSet::new());
        for entry in self.diary.iter().filter(|e| e.finished_on.starts_with(&prefix)) {
            let month = entry.finished_on.get(5..7).and_then(|m| m.parse::<usize>().ok()).filter(|m| (1..=12).contains(m));
            if let Some(month) = month.filter(|_| seen.insert(entry.id.as_str())) {
                review.months[month - 1] += entry.page_count.unwrap_or(0);
            }
        }
        review
    }

    fn by_id(&self) -> HashMap<&str, &BookSummary> {
        self.books.iter().map(|b| (b.id.as_str(), b)).collect()
    }

    /// Was sich teilen lässt. Bereits Geteiltes steht auch dann da, wenn es gerade zu wenige Bücher hat.
    fn choices(&self, shared: &HashSet<String>) -> Vec<Group> {
        let choice = |what: String, label: String, min: usize| {
            let count = self.pick(&what).ok()?.2.len();
            (count >= min || shared.contains(&what)).then_some(Choice { what, label, count })
        };
        let with = |kind: &str| shared.iter().filter_map(|w| w.strip_prefix(kind)?.strip_prefix('/')).map(str::to_string).collect::<Vec<_>>();
        let named = |kind: &str, min: usize, names: &mut dyn Iterator<Item = &String>| {
            // Nach Anzahl, bei Gleichstand nach Namen. Gezählt wird hier, damit nicht jeder Name alle Bücher durchläuft.
            let mut counts: BTreeMap<String, usize> = with(kind).into_iter().map(|n| (n, 0)).collect();
            names.for_each(|n| *counts.entry(n.clone()).or_default() += 1);
            let mut out: Vec<Choice> = counts
                .into_iter()
                .map(|(name, count)| Choice { what: format!("{kind}/{name}"), label: name, count })
                .filter(|c| (c.count >= min || shared.contains(&c.what)) && c.what.len() <= MAX_WHAT)
                .collect();
            out.sort_by_key(|c| std::cmp::Reverse(c.count));
            out
        };
        let years = |found: Vec<String>, kind: &str| {
            let mut all: Vec<String> = found.into_iter().chain(with(kind)).collect();
            all.sort_unstable_by(|a, b| b.cmp(a));
            all.dedup();
            all
        };
        let own = || self.books.iter().filter(|b| b.is_mine);
        let read = years(self.diary.iter().filter_map(|e| Some(e.finished_on.get(..4)?.to_string())).collect(), "jahr");
        let top = years(self.top.iter().map(|t| t.year.to_string()).collect(), "top");
        vec![
            Group { label: "Lesejahre", items: read.into_iter().filter_map(|y| choice(format!("jahr/{y}"), format!("Gelesen {y}"), 1)).collect() },
            Group { label: "Listen", items: LISTS.iter().filter_map(|(key, title)| choice(key.to_string(), title.to_string(), 1)).collect() },
            Group { label: "Eigene Regale", items: self.shelves.iter().filter(|s| !s.is_default).filter_map(|s| choice(format!("regal/{}", s.id), s.name.clone(), 1)).collect() },
            Group { label: "Tags", items: self.tags.iter().filter_map(|t| choice(format!("tag/{}", t.id), t.name.clone(), 1)).collect() },
            Group { label: "Top 10", items: top.into_iter().filter_map(|y| choice(format!("top/{y}"), format!("Top 10 aus {y}"), 1)).collect() },
            Group { label: "Reihen", items: named("reihe", MIN_SERIES, &mut own().filter_map(|b| b.series.as_ref())) },
            Group { label: "Genres", items: named("genre", MIN_NAMED, &mut own().flat_map(|b| &b.genres)) },
            Group { label: "Autoren", items: named("autor", MIN_NAMED, &mut own().flat_map(|b| &b.authors)) },
        ]
    }
}

fn rated(books: Vec<&BookSummary>) -> Vec<(&BookSummary, Option<i64>)> {
    books.into_iter().map(|b| (b, b.rating)).collect()
}

fn year(raw: &str) -> AppResult<i64> {
    raw.parse().ok().filter(|y| raw.len() == 4 && (1000..=9999).contains(y)).ok_or(AppError::NotFound)
}

/// `base` ist die Adresse, unter der die Cover liegen: in der Vorschau die der App, sonst die des Links.
async fn shelf(db: &SqlitePool, user: i64, what: &str, cover: impl Fn(&BookSummary) -> String) -> AppResult<Shelf> {
    let owner: String =
        sqlx::query_scalar("SELECT COALESCE(NULLIF(TRIM(display_name), ''), username) FROM users WHERE id = ?").bind(user).fetch_one(db).await?;
    let library = Library::load(db, user).await?;
    let (title, mark, books) = library.pick(what)?;
    let months = what.strip_prefix("jahr/").map(|y| library.months(y)).unwrap_or_default();
    let items = books
        .into_iter()
        .map(|(b, rating)| Item {
            id: b.id.clone(),
            title: b.title.clone(),
            by: Some(b.authors.join(", ")).filter(|a| !a.is_empty()),
            size: b.page_count,
            rating,
            cover: b.has_cover.then(|| cover(b)),
            month: months.get(b.id.as_str()).copied(),
            tone: None,
            cover_version: b.cover_version,
        })
        .collect();
    let order = match what.split('/').next().unwrap_or_default() {
        "jahr" | "gelesen" => "Lesedatum",
        "top" => "Platz",
        "reihe" => "Band",
        WISHES => "Priorität",
        _ => "Autor",
    };
    let review = what.strip_prefix("jahr/").and_then(|y| year(y).ok()).map(|y| library.review(y));
    Ok(Shelf { owner, title, mark, unit: "Seiten", nouns: ["Buch", "Bücher"], order, review, tips: false, gifts: what == WISHES, reserved: None, partner: None, items })
}

/// Ergänzt die Farben der Cover. Scheitert das, zeigt das Regal seine eigenen.
async fn colored(state: &AppState, mut shelf: Shelf) -> Shelf {
    let books = shelf.items.iter().filter(|i| i.cover.is_some()).map(|i| (i.id.clone(), i.cover_version)).collect();
    match cover_tones::of(state, books).await {
        Ok(mut tones) => shelf.items.iter_mut().for_each(|i| i.tone = tones.remove(&i.id)),
        Err(e) => tracing::warn!("Farben der Cover: {e:?}"),
    }
    shelf
}

async fn links(db: &SqlitePool, user: i64) -> AppResult<Vec<Link>> {
    let rows: Vec<Link> = sqlx::query_as(
        "SELECT token AS id, what, expires_at, partner AS partner_url, mode FROM shelf_shares
         WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC, rowid DESC",
    )
    .bind(user)
    .bind(now_iso())
    .fetch_all(db)
    .await?;
    Ok(rows.into_iter().map(Link::with_path).collect())
}

/// Besitzer und Auswahl eines gültigen Links.
pub async fn resolve(db: &SqlitePool, token: &str) -> AppResult<(i64, String)> {
    sqlx::query_as("SELECT user_id, what FROM shelf_shares WHERE token = ? AND (expires_at IS NULL OR expires_at > ?)")
        .bind(token)
        .bind(now_iso())
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)
}

pub async fn public_shelf(db: &SqlitePool, token: &str) -> AppResult<Shelf> {
    let (user, what) = resolve(db, token).await?;
    shelf(db, user, &what, |b| format!("/s/r/{token}/cover/{}?v={}", b.id, b.cover_version)).await
}

// ─── MIT ANMELDUNG ───

pub async fn list_handler(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> AppResult<Json<Vec<Link>>> {
    Ok(Json(links(&state.db, user.id).await?))
}

pub async fn choices_handler(State(state): State<AppState>, Extension(user): Extension<CurrentUser>) -> AppResult<Json<Vec<Group>>> {
    let shared = links(&state.db, user.id).await?.into_iter().map(|l| l.what).collect();
    Ok(Json(Library::load(&state.db, user.id).await?.choices(&shared)))
}

#[derive(Deserialize)]
pub struct What {
    what: String,
}

pub async fn preview_handler(State(state): State<AppState>, Extension(user): Extension<CurrentUser>, Query(q): Query<What>) -> AppResult<Json<Shelf>> {
    let mut found = shelf(&state.db, user.id, &q.what, |b| format!("/api/books/{}/cover?v={}", b.id, b.cover_version)).await?;
    if found.gifts {
        let ids: Vec<&str> = found.items.iter().map(|i| i.id.as_str()).collect();
        found.reserved = Some(shelf_gifts::count(&state.db, user.id, &ids).await?);
    }
    Ok(Json(colored(&state, found).await))
}

#[derive(Deserialize)]
pub struct CreateIn {
    what: String,
    /// Gültigkeit in Tagen, 0 = unbegrenzt. Fehlt sie, bleibt ein bestehender Link, wie er ist.
    expires_days: Option<i64>,
}

/// Gibt es für dieselbe Auswahl schon einen gültigen Link, bleibt es bei dem.
pub async fn create_handler(State(state): State<AppState>, Extension(user): Extension<CurrentUser>, Json(input): Json<CreateIn>) -> AppResult<Json<Link>> {
    let db = &state.db;
    if input.what.len() > MAX_WHAT {
        return Err(AppError::bad("Das lässt sich nicht teilen."));
    }
    Library::load(db, user.id).await?.pick(&input.what)?;
    let expires_at = input.expires_days.map(compute_expires_at).transpose()?;
    let now = now_iso();
    sqlx::query("DELETE FROM shelf_shares WHERE user_id = ? AND expires_at <= ?").bind(user.id).bind(&now).execute(db).await?;
    sqlx::query(
        "INSERT INTO shelf_shares (token, user_id, what, created_at) SELECT ?1, ?2, ?3, ?4
         WHERE (SELECT COUNT(*) FROM shelf_shares WHERE user_id = ?2) < ?5 ON CONFLICT (user_id, what) DO NOTHING",
    )
    .bind(new_token())
    .bind(user.id)
    .bind(&input.what)
    .bind(&now)
    .bind(MAX_LINKS)
    .execute(db)
    .await?;
    if let Some(expires_at) = expires_at {
        sqlx::query("UPDATE shelf_shares SET expires_at = ? WHERE user_id = ? AND what = ?").bind(expires_at).bind(user.id).bind(&input.what).execute(db).await?;
    }
    let link = links(db, user.id).await?.into_iter().find(|l| l.what == input.what);
    link.map(Json).ok_or_else(|| AppError::bad("Mehr Regale lassen sich nicht teilen. Zieh zuerst einen Link zurück."))
}

pub async fn remove_handler(State(state): State<AppState>, Extension(user): Extension<CurrentUser>, Path(token): Path<String>) -> AppResult<StatusCode> {
    let done = sqlx::query("DELETE FROM shelf_shares WHERE token = ? AND user_id = ?").bind(token).bind(user.id).execute(&state.db).await?;
    if done.rows_affected() == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct Change {
    /// Link eines zweiten Regals, leer trennt es wieder.
    partner: String,
    /// `eins` zeigt beide als ein Regal, `vergleich` stellt sie gegenüber.
    mode: String,
}

pub async fn change_handler(State(state): State<AppState>, Extension(user): Extension<CurrentUser>, Path(token): Path<String>, Json(input): Json<Change>) -> AppResult<StatusCode> {
    let raw = input.partner.trim();
    let partner = share_page::partner_url(raw);
    if !["eins", "vergleich"].contains(&input.mode.as_str()) || (partner.is_none() && !raw.is_empty()) {
        return Err(AppError::bad("Das ist kein Link zu einem geteilten Regal."));
    }
    let done = sqlx::query("UPDATE shelf_shares SET partner = ?, mode = ? WHERE token = ? AND user_id = ?").bind(partner).bind(input.mode).bind(token).bind(user.id).execute(&state.db).await?;
    if done.rows_affected() == 0 { Err(AppError::NotFound) } else { Ok(StatusCode::NO_CONTENT) }
}

// ─── ÖFFENTLICH ───

pub async fn page_handler(State(state): State<AppState>, Path(token): Path<String>) -> Response {
    page(&state, &token, "shelf-page").await
}

/// Dasselbe Regal als kleines Element für ein iframe auf einer fremden Seite.
pub async fn embed_handler(State(state): State<AppState>, Path(token): Path<String>) -> Response {
    page(&state, &token, "shelf-embed").await
}

async fn page(state: &AppState, token: &str, script: &str) -> Response {
    let (Ok(shelf), Ok(partner)) = (public_shelf(&state.db, token).await, partner(&state.db, token).await) else {
        return not_found_page();
    };
    let title = [Some(shelf.title.as_str()), shelf.mark.as_deref()].into_iter().flatten().collect::<Vec<_>>().join(" ");
    let count = shelf.items.len();
    let text = format!("{count} {} im Regal", shelf.nouns[usize::from(count != 1)]);
    let mut response = html_response(StatusCode::OK, share_page::html(script, &format!("{title} · {}", shelf.owner), &text));
    if let Ok(csp) = HeaderValue::from_str(&share_page::csp("", partner.as_ref().map(|p| p.url.as_str()), script == "shelf-embed")) {
        response.headers_mut().insert(header::CONTENT_SECURITY_POLICY, csp);
    }
    response
}

async fn partner(db: &SqlitePool, token: &str) -> AppResult<Option<Partner>> {
    let found: Option<(Option<String>, String)> = sqlx::query_as("SELECT partner, mode FROM shelf_shares WHERE token = ?").bind(token).fetch_optional(db).await?;
    Ok(found.and_then(|(url, mode)| url.map(|url| Partner { url, mode })))
}

pub async fn data_handler(State(state): State<AppState>, Path(token): Path<String>) -> AppResult<Response> {
    let mut shelf = colored(&state, public_shelf(&state.db, &token).await?).await;
    shelf.tips = sqlx::query_scalar("SELECT u.accept_suggestions FROM users u JOIN shelf_shares s ON s.user_id = u.id WHERE s.token = ?").bind(&token).fetch_one(&state.db).await?;
    shelf.partner = partner(&state.db, &token).await?;
    // Andere Seiten dürfen die Daten lesen, sonst ließe sich das Regal nicht neben einem zweiten zeigen. Den Link kennen sie
    // dann schon, und eine Anmeldung schickt der Browser dabei nicht mit.
    let headers = [(header::CACHE_CONTROL, "private, no-cache"), (header::HeaderName::from_static("x-robots-tag"), "noindex, nofollow"), (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")];
    Ok((headers, Json(shelf)).into_response())
}

#[derive(Deserialize)]
pub struct Tip {
    title: String,
    name: String,
    by: Option<String>,
    message: Option<String>,
    website: Option<String>,
}

/// Ein Besucher empfiehlt ein Buch. Es landet bei den Buchvorschlägen des Besitzers, mit denselben Grenzen.
pub async fn tip_handler(
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(token): Path<String>,
    headers: HeaderMap,
    Json(tip): Json<Tip>,
) -> AppResult<StatusCode> {
    let (user, _) = resolve(&state.db, &token).await?;
    let target_username = sqlx::query_scalar("SELECT username FROM users WHERE id = ?").bind(user).fetch_one(&state.db).await?;
    let input = public::SubmitSuggestionInput {
        target_username,
        suggester_name: tip.name,
        title: tip.title,
        author: tip.by,
        message: tip.message,
        website: tip.website,
        ..Default::default()
    };
    let _ = public::submit_suggestion(State(state), ConnectInfo(peer), headers, Json(input)).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Nur Cover von Büchern, die gerade in diesem Regal stehen.
pub async fn cover_handler(State(state): State<AppState>, Path((token, book)): Path<(String, String)>) -> AppResult<Response> {
    let shelf = public_shelf(&state.db, &token).await?;
    if !shelf.items.iter().any(|i| i.id == book && i.cover.is_some()) {
        return Err(AppError::NotFound);
    }
    let bytes = covers::read_cover_bytes(&state, &book, false).await?;
    Ok(([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "private, max-age=3600")], bytes).into_response())
}

pub async fn qr_handler(State(state): State<AppState>, Path(token): Path<String>, headers: HeaderMap) -> AppResult<Response> {
    resolve(&state.db, &token).await?;
    qr_response(&headers, &format!("/s/r/{token}"), "QR-Code zum Regal")
}

#[cfg(test)]
mod tests;
