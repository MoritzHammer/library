//! Reading statistics, multi-target goals, Reading DNA & lightweight author continent cache.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{Datelike, Duration, NaiveDate};
use serde::Serialize;
use sqlx::{FromRow, SqlitePool};

use crate::{
    books::parse_authors,
    error::AppResult,
    util::parse_date,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PageMode {
    /// Count all pages of a book in the month it was finished.
    Finished,
    /// Spread pages evenly across days from started_at to finished_at.
    Spread,
}

#[derive(Debug, Serialize)]
pub struct StatsResponse {
    pub year: Option<i32>,
    pub mode: &'static str,
    pub available_years: Vec<i32>,
    pub goal: Option<crate::shelves::ReadingGoal>,
    /// Fortschritt für das Zieljahr (gewähltes Jahr oder aktuelles Jahr bei "Gesamt").
    /// Einzige Quelle für Dashboard und Statistik.
    pub goal_progress: GoalProgress,
    /// Leseliste zum Jahresziel (konkrete Bücher für das Zieljahr).
    pub goal_books: Vec<crate::goal_books::GoalBook>,
    pub totals: Totals,
    pub monthly: Vec<MonthlyPoint>,
    pub genres: Vec<GenreStat>,
    pub ratings: Vec<RatingBucket>,
    pub authors: Vec<AuthorStat>,
    pub continents: Vec<ContinentStat>,
    pub uncached_authors: i64,
    pub reading_dna: ReadingDna,
    pub backlog: BacklogStats,
    pub recent_finished: Vec<RecentBook>,
}

#[derive(Debug, Serialize, Default, PartialEq, Eq)]
pub struct GoalProgress {
    pub year: i32,
    pub books_read: i64,
    pub pages_read: i64,
    pub pages_today: i64,
    pub pages_this_month: i64,
    pub current_streak: i64,
    pub max_streak: i64,
    pub series_completed: i64,
    pub backlog_cleared: i64,
    pub high_rated_read: i64,
}

/// Zählt gelesene Bücher und Seiten, deren Abschlussdatum im Zieljahr liegt.
/// Bücher ohne gültiges Abschlussdatum zählen für kein Jahresziel.
fn goal_progress_for<'a, I>(rows: I, goal_year: i32) -> GoalProgress
where
    I: IntoIterator<Item = (&'a str, Option<&'a str>, Option<i64>)>,
{
    let mut progress = GoalProgress { year: goal_year, ..GoalProgress::default() };
    for (status, finished_at, page_count) in rows {
        if status != "read" {
            continue;
        }
        let in_goal_year = finished_at
            .and_then(parse_date)
            .is_some_and(|d| d.year() == goal_year);
        if !in_goal_year {
            continue;
        }
        progress.books_read += 1;
        if let Some(p) = page_count.filter(|&p| p > 0) {
            progress.pages_read += p;
        }
    }
    progress
}

#[derive(Debug, Serialize, Default)]
pub struct BacklogStats {
    pub unread_books: i64,
    pub unread_pages: i64,
    pub unread_books_with_pages: i64,
    pub estimated_years: Option<f64>,
    pub basis_pages_per_day: f64,
}

#[derive(Debug, Serialize, Default)]
pub struct Totals {
    pub total_books: i64,
    pub read_books: i64,
    pub reading_books: i64,
    pub unread_books: i64,
    pub abandoned_books: i64,
    pub books_with_files: i64,
    pub books_without_files: i64,
    pub period_books_read: i64,
    pub period_pages_read: i64,
    pub all_time_pages_read: i64,
    pub distinct_authors_read: i64,
    pub distinct_genres_read: i64,
    pub distinct_continents_read: i64,
    pub avg_rating: Option<f64>,
    pub avg_pages_per_book: Option<f64>,
    pub avg_days_per_book: Option<f64>,
    pub pages_per_day: Option<f64>,
    pub longest_book: Option<NamedCount>,
    pub shortest_book: Option<NamedCount>,
    pub fastest_read: Option<NamedCount>,
}

#[derive(Debug, Serialize)]
pub struct NamedCount {
    pub id: String,
    pub title: String,
    pub value: i64,
}

#[derive(Debug, Serialize)]
pub struct MonthlyPoint {
    pub month: String, // YYYY-MM
    pub books: i64,
    pub pages: i64,
}

#[derive(Debug, Serialize)]
pub struct GenreStat {
    pub name: String,
    pub books: i64,
    pub pages: i64,
    pub avg_rating: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct RatingBucket {
    pub rating: i64, // 2..=10
    pub stars: f64,  // 1.0..=5.0
    pub count: i64,
}

#[derive(Debug, Serialize)]
pub struct AuthorStat {
    pub name: String,
    pub books: i64,
    pub pages: i64,
    pub avg_rating: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct ContinentStat {
    pub name: String,
    pub books: i64,
    pub authors: i64,
}

#[derive(Debug, Serialize, Clone)]
pub struct DnaShare {
    pub label: String,
    pub count: i64,
    pub share_pct: f64,
}

#[derive(Debug, Serialize, Default)]
pub struct ReadingDna {
    pub archetype: String,
    pub archetype_hint: String,
    pub top_genres: Vec<DnaShare>,
    pub length_buckets: Vec<DnaShare>,
    pub decades: Vec<DnaShare>,
    pub favorite_decade: Option<String>,
    pub avg_pages: Option<i64>,
    pub avg_rating: Option<f64>,
    pub pace_pages_per_day: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct RecentBook {
    pub id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub page_count: Option<i64>,
    pub rating: Option<i64>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub has_cover: bool,
    pub cover_version: i64,
}

#[derive(FromRow)]
struct BookStatRow {
    id: String,
    title: String,
    authors: String,
    page_count: Option<i64>,
    published_date: Option<String>,
    has_cover: bool,
    cover_version: i64,
    series: Option<String>,
    added_at: String,
    file_count: i64,
    status: String,
    rating: Option<i64>,
    started_at: Option<String>,
    finished_at: Option<String>,
    genres: Option<String>,
}

pub(super) fn normalize_author_key(name: &str) -> String {
    name.trim().to_lowercase()
}

fn extract_year_prefix(raw: Option<&str>) -> Option<i32> {
    let s = raw?.trim();
    if s.len() < 4 {
        return None;
    }
    let prefix = &s[..4];
    if prefix.chars().all(|c| c.is_ascii_digit()) {
        prefix.parse().ok()
    } else {
        None
    }
}

fn extract_year_from_pub(raw: Option<&str>) -> Option<i32> {
    extract_year_prefix(raw).filter(|y| (1400..=2100).contains(y))
}

fn compute_book_goal_metrics(rows: &[BookStatRow], goal_year: i32) -> (i64, i64, i64) {
    // Serie -> (alle Bände gelesen, Jahr des zuletzt beendeten Bandes).
    let mut series_status: HashMap<String, (bool, Option<i32>)> = HashMap::new();
    let mut backlog_cleared = 0i64;
    let mut high_rated_read = 0i64;

    for r in rows {
        if let Some(ser) = r.series.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let entry = series_status.entry(ser.to_lowercase()).or_insert((true, None));
            if r.status != "read" {
                entry.0 = false;
            } else {
                let finished = r.finished_at.as_deref().and_then(parse_date).map(|d| d.year());
                entry.1 = entry.1.max(finished);
            }
        }

        if r.status != "read" {
            continue;
        }
        let in_goal_year = r
            .finished_at
            .as_deref()
            .and_then(parse_date)
            .is_some_and(|d| d.year() == goal_year);
        if !in_goal_year {
            continue;
        }
        if extract_year_prefix(Some(r.added_at.as_str())).is_some_and(|added_y| added_y < goal_year) {
            backlog_cleared += 1;
        }
        if r.rating.is_some_and(|rt| rt > 8) {
            high_rated_read += 1;
        }
    }

    // Eine Serie zählt nur für das Jahr, in dem ihr letzter Band beendet wurde.
    let series_completed = series_status
        .values()
        .filter(|(all_read, last_year)| *all_read && *last_year == Some(goal_year))
        .count() as i64;
    (series_completed, backlog_cleared, high_rated_read)
}

pub async fn compute(db: &SqlitePool, user_id: i64, year: Option<i32>, mode: PageMode) -> AppResult<StatsResponse> {
    let own_cond = crate::visibility::own("b", user_id);
    let sql = format!(
        "SELECT b.id, b.title, b.authors, b.page_count, b.published_date, b.has_cover, b.cover_version,
                b.series, COALESCE(NULLIF(TRIM(b.added_at), ''), substr(b.created_at, 1, 10)) AS added_at,
                (SELECT COUNT(*) FROM book_files f WHERE f.book_id = b.id) AS file_count,
                COALESCE(rs.status, 'unread') AS status,
                rs.rating, rs.started_at, rs.finished_at,
                (SELECT group_concat(g.name, char(31)) FROM book_genres bg
                   JOIN genres g ON g.id = bg.genre_id WHERE bg.book_id = b.id) AS genres
         FROM books b
         LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
         WHERE {own_cond}"
    );
    let rows: Vec<BookStatRow> = sqlx::query_as(sqlx::AssertSqlSafe(sql.as_str()))
        .bind(user_id)
        .fetch_all(db)
        .await?;

    let geo_rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT author_key, continent FROM author_geo",
    )
    .fetch_all(db)
    .await
    .unwrap_or_default();
    let geo_map: HashMap<String, Option<String>> = geo_rows.into_iter().collect();

    let mut totals = Totals::default();
    let mut unread_pages_known: i64 = 0;
    let mut unread_books_with_pages: i64 = 0;
    let mut years_set: BTreeMap<i32, ()> = BTreeMap::new();
    let current_year = chrono::Local::now().year();

    // First pass: global library counters & available years.
    for r in &rows {
        totals.total_books += 1;
        if r.file_count > 0 {
            totals.books_with_files += 1;
        } else {
            totals.books_without_files += 1;
        }
        match r.status.as_str() {
            "read" => {
                totals.read_books += 1;
                if let Some(p) = r.page_count {
                    totals.all_time_pages_read += p;
                }
                if let Some(d) = r.finished_at.as_deref().and_then(parse_date) {
                    years_set.insert(d.year(), ());
                }
                if let Some(d) = r.started_at.as_deref().and_then(parse_date) {
                    years_set.insert(d.year(), ());
                }
            }
            "reading" => totals.reading_books += 1,
            "abandoned" => totals.abandoned_books += 1,
            _ => {
                totals.unread_books += 1;
                if let Some(p) = r.page_count.filter(|&v| v > 0) {
                    unread_pages_known += p;
                    unread_books_with_pages += 1;
                }
            }
        }
    }
    // Aktuelles und nächstes Jahr sind immer wählbar, damit Leseziele vorab geplant werden können.
    years_set.insert(current_year, ());
    years_set.insert(current_year + 1, ());
    let mut available_years: Vec<i32> = years_set.keys().copied().collect();
    available_years.sort_by(|a, b| b.cmp(a));

    // Monthly buckets.
    let mut monthly_books: BTreeMap<String, i64> = BTreeMap::new();
    let mut monthly_pages: BTreeMap<String, f64> = BTreeMap::new();
    if let Some(y) = year {
        for m in 1..=12 {
            let key = format!("{y:04}-{m:02}");
            monthly_books.insert(key.clone(), 0);
            monthly_pages.insert(key, 0.0);
        }
    }

    let mut genre_map: HashMap<String, (i64, i64, i64, i64)> = HashMap::new(); // books, pages, rating_sum, rating_cnt
    let mut author_map: HashMap<String, (i64, i64, i64, i64)> = HashMap::new();
    let mut continent_books: HashMap<String, i64> = HashMap::new();
    let mut continent_authors: HashMap<String, HashSet<String>> = HashMap::new();
    let mut uncached_author_keys: HashSet<String> = HashSet::new();
    let mut rating_counts: HashMap<i64, i64> = HashMap::new();
    let mut decade_counts: HashMap<i32, i64> = HashMap::new();
    let mut len_short: i64 = 0;
    let mut len_medium: i64 = 0;
    let mut len_long: i64 = 0;
    let mut len_epic: i64 = 0;

    let mut rating_sum: i64 = 0;
    let mut rating_cnt: i64 = 0;
    let mut pages_with_count_sum: i64 = 0;
    let mut pages_with_count_books: i64 = 0;
    let mut duration_sum_days: i64 = 0;
    let mut duration_books: i64 = 0;
    let mut speed_pages_sum: i64 = 0;
    let mut speed_days_sum: i64 = 0;

    let mut longest: Option<NamedCount> = None;
    let mut shortest: Option<NamedCount> = None;
    let mut fastest: Option<NamedCount> = None;
    let mut recent: Vec<RecentBook> = Vec::new();

    for r in &rows {
        if r.status != "read" {
            continue;
        }
        let started = r.started_at.as_deref().and_then(parse_date);
        let finished = r.finished_at.as_deref().and_then(parse_date);

        let in_year = match year {
            None => true,
            Some(y) => finished.is_some_and(|d| d.year() == y),
        };

        // Spread mode can contribute pages into the selected year even if finished in another year.
        if mode == PageMode::Spread {
            if let (Some(pages), Some(s), Some(f)) = (r.page_count.filter(|&p| p > 0), started, finished) {
                if f >= s {
                    let total_days = (f - s).num_days() + 1;
                    let per_day = pages as f64 / total_days as f64;
                    let mut day = s;
                    while day <= f {
                        if year.is_none() || year == Some(day.year()) {
                            let key = format!("{:04}-{:02}", day.year(), day.month());
                            *monthly_pages.entry(key).or_insert(0.0) += per_day;
                        }
                        day += Duration::days(1);
                    }
                } else if in_year {
                    if let Some(f) = finished {
                        let key = format!("{:04}-{:02}", f.year(), f.month());
                        *monthly_pages.entry(key).or_insert(0.0) += pages as f64;
                    }
                }
            } else if in_year {
                if let (Some(pages), Some(f)) = (r.page_count.filter(|&p| p > 0), finished) {
                    let key = format!("{:04}-{:02}", f.year(), f.month());
                    *monthly_pages.entry(key).or_insert(0.0) += pages as f64;
                }
            }
        }

        if !in_year {
            continue;
        }

        totals.period_books_read += 1;
        let pages = r.page_count.unwrap_or(0);
        if let Some(p) = r.page_count.filter(|&p| p > 0) {
            totals.period_pages_read += p;
            pages_with_count_sum += p;
            pages_with_count_books += 1;
            if p < 250 {
                len_short += 1;
            } else if p < 450 {
                len_medium += 1;
            } else if p < 700 {
                len_long += 1;
            } else {
                len_epic += 1;
            }
            if longest.as_ref().is_none_or(|cur| p > cur.value) {
                longest = Some(NamedCount { id: r.id.clone(), title: r.title.clone(), value: p });
            }
            if shortest.as_ref().is_none_or(|cur| p < cur.value) {
                shortest = Some(NamedCount { id: r.id.clone(), title: r.title.clone(), value: p });
            }
        }

        if let Some(pub_y) = extract_year_from_pub(r.published_date.as_deref()) {
            let dec = (pub_y / 10) * 10;
            *decade_counts.entry(dec).or_insert(0) += 1;
        }

        if let Some(f) = finished {
            let key = format!("{:04}-{:02}", f.year(), f.month());
            *monthly_books.entry(key.clone()).or_insert(0) += 1;
            if mode == PageMode::Finished {
                *monthly_pages.entry(key).or_insert(0.0) += pages as f64;
            }
        }

        if let (Some(s), Some(f)) = (started, finished) {
            if f >= s {
                let days = (f - s).num_days() + 1;
                duration_sum_days += days;
                duration_books += 1;
                if let Some(p) = r.page_count.filter(|&p| p > 0) {
                    speed_pages_sum += p;
                    speed_days_sum += days;
                }
                if fastest.as_ref().is_none_or(|cur| days < cur.value) {
                    fastest = Some(NamedCount { id: r.id.clone(), title: r.title.clone(), value: days });
                }
            }
        }

        if let Some(rating) = r.rating {
            *rating_counts.entry(rating).or_insert(0) += 1;
            rating_sum += rating;
            rating_cnt += 1;
        }

        if let Some(gs) = &r.genres {
            for g in gs.split('\u{1f}').filter(|s| !s.is_empty()) {
                let entry = genre_map.entry(g.to_string()).or_insert((0, 0, 0, 0));
                entry.0 += 1;
                entry.1 += pages;
                if let Some(rt) = r.rating {
                    entry.2 += rt;
                    entry.3 += 1;
                }
            }
        } else {
            let entry = genre_map.entry("Ohne Genre".into()).or_insert((0, 0, 0, 0));
            entry.0 += 1;
            entry.1 += pages;
            if let Some(rt) = r.rating {
                entry.2 += rt;
                entry.3 += 1;
            }
        }

        let authors = parse_authors(&r.authors);
        let mut book_continents: HashSet<String> = HashSet::new();
        for a in &authors {
            let entry = author_map.entry(a.clone()).or_insert((0, 0, 0, 0));
            entry.0 += 1;
            entry.1 += pages;
            if let Some(rt) = r.rating {
                entry.2 += rt;
                entry.3 += 1;
            }
            let key = normalize_author_key(a);
            match geo_map.get(&key) {
                Some(Some(cont)) => {
                    book_continents.insert(cont.clone());
                    continent_authors
                        .entry(cont.clone())
                        .or_default()
                        .insert(key);
                }
                Some(None) => {}
                None => {
                    if !key.is_empty() {
                        uncached_author_keys.insert(key);
                    }
                }
            }
        }
        for c in book_continents {
            *continent_books.entry(c).or_insert(0) += 1;
        }

        recent.push(RecentBook {
            id: r.id.clone(),
            title: r.title.clone(),
            authors,
            page_count: r.page_count,
            rating: r.rating,
            started_at: r.started_at.clone(),
            finished_at: r.finished_at.clone(),
            has_cover: r.has_cover,
            cover_version: r.cover_version,
        });
    }

    // In spread mode with a year filter, period_pages_read reflects the sum of spread pages in that year.
    if mode == PageMode::Spread && year.is_some() {
        totals.period_pages_read = monthly_pages.values().sum::<f64>().round() as i64;
    }

    if rating_cnt > 0 {
        totals.avg_rating = Some((rating_sum as f64 / rating_cnt as f64) / 2.0);
    }
    if pages_with_count_books > 0 {
        totals.avg_pages_per_book = Some(pages_with_count_sum as f64 / pages_with_count_books as f64);
    }
    if duration_books > 0 {
        totals.avg_days_per_book = Some(duration_sum_days as f64 / duration_books as f64);
    }
    if speed_days_sum > 0 {
        totals.pages_per_day = Some(speed_pages_sum as f64 / speed_days_sum as f64);
    }
    totals.distinct_authors_read = author_map.len() as i64;
    totals.distinct_genres_read = genre_map.keys().filter(|k| k.as_str() != "Ohne Genre").count() as i64;
    totals.distinct_continents_read = continent_books.len() as i64;
    totals.longest_book = longest;
    totals.shortest_book = shortest;
    totals.fastest_read = fastest;

    // Fill gaps when year is None so charts have a continuous timeline.
    if year.is_none() {
        fill_month_gaps(&mut monthly_books, &mut monthly_pages);
    }

    let mut all_months: BTreeMap<String, ()> = BTreeMap::new();
    for k in monthly_books.keys().chain(monthly_pages.keys()) {
        all_months.insert(k.clone(), ());
    }
    let monthly: Vec<MonthlyPoint> = all_months
        .into_keys()
        .map(|month| MonthlyPoint {
            books: *monthly_books.get(&month).unwrap_or(&0),
            pages: monthly_pages.get(&month).copied().unwrap_or(0.0).round() as i64,
            month,
        })
        .collect();

    let mut genres: Vec<GenreStat> = genre_map
        .into_iter()
        .map(|(name, (books, pages, rsum, rcnt))| GenreStat {
            name,
            books,
            pages,
            avg_rating: if rcnt > 0 { Some((rsum as f64 / rcnt as f64) / 2.0) } else { None },
        })
        .collect();
    genres.sort_by(|a, b| b.books.cmp(&a.books).then_with(|| b.pages.cmp(&a.pages)).then_with(|| a.name.cmp(&b.name)));

    let mut authors: Vec<AuthorStat> = author_map
        .into_iter()
        .map(|(name, (books, pages, rsum, rcnt))| AuthorStat {
            name,
            books,
            pages,
            avg_rating: if rcnt > 0 { Some((rsum as f64 / rcnt as f64) / 2.0) } else { None },
        })
        .collect();
    authors.sort_by(|a, b| b.books.cmp(&a.books).then_with(|| b.pages.cmp(&a.pages)).then_with(|| a.name.cmp(&b.name)));
    authors.truncate(12);

    let mut continents: Vec<ContinentStat> = continent_books
        .into_iter()
        .map(|(name, books)| ContinentStat {
            authors: continent_authors.get(&name).map(|s| s.len() as i64).unwrap_or(0),
            name,
            books,
        })
        .collect();
    continents.sort_by(|a, b| b.books.cmp(&a.books).then_with(|| a.name.cmp(&b.name)));

    let ratings: Vec<RatingBucket> = (2..=10)
        .map(|r| RatingBucket {
            rating: r,
            stars: r as f64 / 2.0,
            count: *rating_counts.get(&r).unwrap_or(&0),
        })
        .collect();

    recent.sort_by(|a, b| b.finished_at.cmp(&a.finished_at));
    recent.truncate(20);

    let reading_dna = build_reading_dna(
        &genres,
        (len_short, len_medium, len_long, len_epic),
        &decade_counts,
        &totals,
    );

    let avg_fallback_pages = totals
        .avg_pages_per_book
        .filter(|&v| v >= 50.0)
        .unwrap_or(320.0);
    let missing_page_books = (totals.unread_books - unread_books_with_pages).max(0);
    let unread_pages_total =
        unread_pages_known + (missing_page_books as f64 * avg_fallback_pages).round() as i64;
    let basis_ppd = totals
        .pages_per_day
        .filter(|&v| v >= 2.0)
        .unwrap_or(25.0);
    let estimated_years = if unread_pages_total > 0 {
        Some(((unread_pages_total as f64 / (basis_ppd * 365.25)) * 10.0).round() / 10.0)
    } else {
        None
    };
    let backlog = BacklogStats {
        unread_books: totals.unread_books,
        unread_pages: unread_pages_total,
        unread_books_with_pages,
        estimated_years,
        basis_pages_per_day: (basis_ppd * 10.0).round() / 10.0,
    };

    let goal_year = year.unwrap_or(current_year);
    let goal = crate::shelves::get_goal(db, user_id, goal_year).await?;
    let goal_books = crate::goal_books::list(db, user_id, goal_year).await?;
    let mut goal_progress = goal_progress_for(
        rows.iter()
            .map(|r| (r.status.as_str(), r.finished_at.as_deref(), r.page_count)),
        goal_year,
    );
    let now_local = chrono::Local::now();
    let today_str = now_local.format("%Y-%m-%d").to_string();
    let month_prefix = format!("{}-%", now_local.format("%Y-%m"));
    let pages_today: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(pages_read), 0) FROM reading_logs WHERE user_id = ? AND log_date = ?",
    )
    .bind(user_id)
    .bind(&today_str)
    .fetch_one(db)
    .await?;
    let pages_this_month: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(pages_read), 0) FROM reading_logs WHERE user_id = ? AND log_date LIKE ?",
    )
    .bind(user_id)
    .bind(&month_prefix)
    .fetch_one(db)
    .await?;
    let activity = crate::activity::get_summary(db, user_id, 365, None).await?;
    let (series_completed, backlog_cleared, high_rated_read) =
        compute_book_goal_metrics(&rows, goal_year);
    // Seiten heute, Seiten im Monat und laufende Serie gelten nur im laufenden Jahr.
    let is_current_goal_year = goal_year == current_year;
    goal_progress.pages_today = if is_current_goal_year { pages_today } else { 0 };
    goal_progress.pages_this_month = if is_current_goal_year { pages_this_month } else { 0 };
    goal_progress.current_streak = if is_current_goal_year { activity.current_streak } else { 0 };
    goal_progress.max_streak = activity.longest_streak;
    goal_progress.series_completed = series_completed;
    goal_progress.backlog_cleared = backlog_cleared;
    goal_progress.high_rated_read = high_rated_read;

    Ok(StatsResponse {
        year,
        mode: match mode {
            PageMode::Finished => "finished",
            PageMode::Spread => "spread",
        },
        available_years,
        goal,
        goal_progress,
        goal_books,
        totals,
        monthly,
        genres,
        ratings,
        authors,
        continents,
        uncached_authors: uncached_author_keys.len() as i64,
        reading_dna,
        backlog,
        recent_finished: recent,
    })
}

fn build_reading_dna(
    genres: &[GenreStat],
    lengths: (i64, i64, i64, i64),
    decade_counts: &HashMap<i32, i64>,
    totals: &Totals,
) -> ReadingDna {
    let real_genres: Vec<&GenreStat> = genres.iter().filter(|g| g.name != "Ohne Genre").collect();
    let genre_total: i64 = real_genres.iter().map(|g| g.books).sum();
    let top_genres: Vec<DnaShare> = real_genres
        .iter()
        .take(6)
        .map(|g| DnaShare {
            label: g.name.clone(),
            count: g.books,
            share_pct: if genre_total > 0 {
                (g.books as f64 / genre_total as f64) * 100.0
            } else {
                0.0
            },
        })
        .collect();

    let len_total = lengths.0 + lengths.1 + lengths.2 + lengths.3;
    let mk_len = |label: &str, count: i64| DnaShare {
        label: label.into(),
        count,
        share_pct: if len_total > 0 {
            (count as f64 / len_total as f64) * 100.0
        } else {
            0.0
        },
    };
    let length_buckets = vec![
        mk_len("Kurz (<250 S.)", lengths.0),
        mk_len("Mittel (250–450 S.)", lengths.1),
        mk_len("Lang (450–700 S.)", lengths.2),
        mk_len("Epos (700+ S.)", lengths.3),
    ];

    let dec_total: i64 = decade_counts.values().sum();
    let mut dec_vec: Vec<(i32, i64)> = decade_counts.iter().map(|(&d, &c)| (d, c)).collect();
    dec_vec.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));
    let favorite_decade = dec_vec.first().map(|(d, _)| format!("{d}er"));
    let decades: Vec<DnaShare> = dec_vec
        .into_iter()
        .take(5)
        .map(|(d, count)| DnaShare {
            label: format!("{d}er"),
            count,
            share_pct: if dec_total > 0 {
                (count as f64 / dec_total as f64) * 100.0
            } else {
                0.0
            },
        })
        .collect();

    let avg_pages = totals.avg_pages_per_book.map(|v| v.round() as i64);
    let top_genre_lc = top_genres
        .first()
        .map(|g| g.label.to_lowercase())
        .unwrap_or_default();

    let (archetype, archetype_hint) = if totals.period_books_read == 0 {
        ("Lesestart", "Lies dein erstes Buch, um dein Leseprofil zu formen.")
    } else if avg_pages.is_some_and(|p| p >= 520) {
        ("Epos-Verschlinger", "Du greifst bevorzugt zu umfangreichen Werken und tiefen Welten.")
    } else if top_genre_lc.contains("sci") || top_genre_lc.contains("fantasy") || top_genre_lc.contains("phantastik") {
        ("Weltenbauer", "Deine DNA prägt spekulative Fiktion voller eigener Universen.")
    } else if top_genre_lc.contains("krimi") || top_genre_lc.contains("thriller") {
        ("Spannungsjäger", "Hohes Tempo, Rätsel und Pageturner dominieren dein Regal.")
    } else if top_genre_lc.contains("sachbuch") || top_genre_lc.contains("history") || top_genre_lc.contains("geschichte") || top_genre_lc.contains("wissenschaft") {
        ("Wissenssammler", "Sachbücher und tiefe Einblicke stehen bei dir ganz vorn.")
    } else if totals.distinct_genres_read >= 6 {
        ("Genre-Entdecker", "Du liest breit gefächert quer durch viele Kategorien.")
    } else if totals.pages_per_day.is_some_and(|v| v >= 60.0) {
        ("Schnellleser", "Hohes Lesetempo mit starkem Seiten-Durchschnitt pro Tag.")
    } else if totals.avg_rating.is_some_and(|r| r >= 4.2) {
        ("Goldgriff-Leser", "Hohe Trefferquote: deine Buchauswahl begeistert dich fast immer.")
    } else {
        ("Genussleser", "Ausgewogener Mix aus Umfang, Tempo und Genres.")
    };

    ReadingDna {
        archetype: archetype.into(),
        archetype_hint: archetype_hint.into(),
        top_genres,
        length_buckets,
        decades,
        favorite_decade,
        avg_pages,
        avg_rating: totals.avg_rating,
        pace_pages_per_day: totals.pages_per_day,
    }
}

/// Result of on-demand Wikidata author continent lookup.
fn fill_month_gaps(books: &mut BTreeMap<String, i64>, pages: &mut BTreeMap<String, f64>) {
    let first = books.keys().chain(pages.keys()).min().cloned();
    let last = books.keys().chain(pages.keys()).max().cloned();
    let (Some(first), Some(last)) = (first, last) else { return };
    let parse_ym = |ym: &str| -> Option<NaiveDate> {
        let (y, m) = ym.split_once('-')?;
        NaiveDate::from_ymd_opt(y.parse().ok()?, m.parse().ok()?, 1)
    };
    let (Some(mut cur), Some(end)) = (parse_ym(&first), parse_ym(&last)) else { return };
    // Cap gap filling at 60 months so an ancient test date doesn't explode the chart.
    for _ in 0..60 {
        if cur > end {
            break;
        }
        let key = format!("{:04}-{:02}", cur.year(), cur.month());
        books.entry(key.clone()).or_insert(0);
        pages.entry(key).or_insert(0.0);
        let (ny, nm) = if cur.month() == 12 { (cur.year() + 1, 1) } else { (cur.year(), cur.month() + 1) };
        let Some(next) = NaiveDate::from_ymd_opt(ny, nm, 1) else { break };
        cur = next;
    }
}


mod continents;
mod reading_time;
#[cfg(test)]
mod tests;

pub use continents::{enrich_author_continents, EnrichContinentsReport};
pub use reading_time::{attach_reading_time, invalidate_pace, ReadingTime};
#[cfg(test)]
pub(crate) use reading_time::{book_reading_time, pages_per_minute_from_logs, reading_pace, ReadingPace};
