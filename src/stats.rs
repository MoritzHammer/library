//! Reading statistics, multi-target goals, Reading DNA & lightweight author continent cache.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{Datelike, Duration, NaiveDate};
use serde::Serialize;
use sqlx::{FromRow, SqlitePool};

use crate::{
    books::parse_authors,
    error::AppResult,
    util::{now_iso, parse_date},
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

fn normalize_author_key(name: &str) -> String {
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
    let mut series_status: HashMap<String, bool> = HashMap::new();
    let mut backlog_cleared = 0i64;
    let mut high_rated_read = 0i64;

    for r in rows {
        if let Some(ser) = r.series.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let entry = series_status.entry(ser.to_lowercase()).or_insert(true);
            if r.status != "read" {
                *entry = false;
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

    let series_completed = series_status.values().filter(|&&all_read| all_read).count() as i64;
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
    let rows: Vec<BookStatRow> = sqlx::query_as(&sql)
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
    if years_set.is_empty() {
        years_set.insert(current_year, ());
    }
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
    goal_progress.pages_today = pages_today;
    goal_progress.pages_this_month = pages_this_month;
    goal_progress.current_streak = activity.current_streak;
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
#[derive(Debug, Serialize)]
pub struct EnrichContinentsReport {
    pub checked: usize,
    pub resolved: usize,
    pub remaining: usize,
}

/// Looks up up to 15 uncached authors of the user's read books on Wikidata (`P27` -> `P30`)
/// and caches their country/continent in `author_geo`. Lightweight & strictly on-demand.
pub async fn enrich_author_continents(
    http: &reqwest::Client,
    db: &SqlitePool,
    user_id: i64,
) -> AppResult<EnrichContinentsReport> {
    let raw_authors: Vec<String> = sqlx::query_scalar(
        "SELECT b.authors
         FROM books b
         JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?
         WHERE rs.status = 'read' AND b.added_by = ?",
    )
    .bind(user_id)
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let cached: HashSet<String> = sqlx::query_scalar::<_, String>("SELECT author_key FROM author_geo")
        .fetch_all(db)
        .await
        .unwrap_or_default()
        .into_iter()
        .collect();

    let mut missing: Vec<(String, String)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for raw in raw_authors {
        for name in parse_authors(&raw) {
            let key = normalize_author_key(&name);
            if key.is_empty() || cached.contains(&key) || !seen.insert(key.clone()) {
                continue;
            }
            missing.push((key, name));
        }
    }

    let total_missing = missing.len();
    let batch: Vec<(String, String)> = missing.into_iter().take(15).collect();
    let checked = batch.len();
    let mut resolved = 0usize;

    for (key, name) in batch {
        let lookup = fetch_author_geo_wikidata(http, &name).await;
        let (country, continent) = match lookup {
            Some((c, cont)) => {
                resolved += 1;
                (c, Some(cont))
            }
            None => (None, None),
        };
        let _ = sqlx::query(
            "INSERT INTO author_geo (author_key, author_name, country, continent, updated_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(author_key) DO UPDATE SET
                country = excluded.country,
                continent = excluded.continent,
                updated_at = excluded.updated_at",
        )
        .bind(&key)
        .bind(&name)
        .bind(&country)
        .bind(&continent)
        .bind(now_iso())
        .execute(db)
        .await;
    }

    tracing::info!(user_id, checked, resolved, remaining = total_missing.saturating_sub(checked), "enriched author continents");

    Ok(EnrichContinentsReport {
        checked,
        resolved,
        remaining: total_missing.saturating_sub(checked),
    })
}

async fn fetch_author_geo_wikidata(http: &reqwest::Client, author_name: &str) -> Option<(Option<String>, String)> {
    // 1. Search Wikidata entity for the author
    let search: serde_json::Value = http
        .get("https://www.wikidata.org/w/api.php")
        .query(&[
            ("action", "wbsearchentities"),
            ("search", author_name),
            ("language", "de"),
            ("uselang", "de"),
            ("limit", "3"),
            ("format", "json"),
        ])
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;

    let qid = search
        .get("search")?
        .as_array()?
        .iter()
        .find_map(|item| item.get("id").and_then(|v| v.as_str()).map(str::to_string))?;

    // 2. Query SPARQL for P27 (country of citizenship) -> P30 (continent)
    let sparql = format!(
        "SELECT ?countryLabel ?continent ?continentLabel WHERE {{
            wd:{qid} wdt:P27 ?country .
            ?country wdt:P30 ?continent .
            SERVICE wikibase:label {{ bd:serviceParam wikibase:language \"de,en\". }}
        }} LIMIT 3"
    );
    let resp: serde_json::Value = http
        .get("https://query.wikidata.org/sparql")
        .query(&[("query", sparql.as_str()), ("format", "json")])
        .header("Accept", "application/sparql-results+json")
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;

    let bindings = resp.get("results")?.get("bindings")?.as_array()?;
    for row in bindings {
        let cont_uri = row.get("continent").and_then(|v| v.get("value")).and_then(|v| v.as_str()).unwrap_or("");
        let cont_label = row.get("continentLabel").and_then(|v| v.get("value")).and_then(|v| v.as_str()).unwrap_or("");
        let country_label = row.get("countryLabel").and_then(|v| v.get("value")).and_then(|v| v.as_str()).map(str::to_string);
        if let Some(norm) = normalize_continent(cont_uri, cont_label) {
            return Some((country_label, norm.into()));
        }
    }
    None
}

fn normalize_continent(uri: &str, label: &str) -> Option<&'static str> {
    // Canonical Wikidata QIDs for continents
    if uri.ends_with("/Q46") {
        return Some("Europa");
    }
    if uri.ends_with("/Q49") {
        return Some("Nordamerika");
    }
    if uri.ends_with("/Q18") {
        return Some("Südamerika");
    }
    if uri.ends_with("/Q48") {
        return Some("Asien");
    }
    if uri.ends_with("/Q15") {
        return Some("Afrika");
    }
    if uri.ends_with("/Q55643") || uri.ends_with("/Q3960") {
        return Some("Ozeanien");
    }
    let l = label.to_lowercase();
    if l.contains("europ") {
        Some("Europa")
    } else if l.contains("nordamerika") || l.contains("north america") {
        Some("Nordamerika")
    } else if l.contains("südamerika") || l.contains("south america") {
        Some("Südamerika")
    } else if l.contains("asien") || l.contains("asia") {
        Some("Asien")
    } else if l.contains("afrika") || l.contains("africa") {
        Some("Afrika")
    } else if l.contains("ozean") || l.contains("ocean") || l.contains("austral") {
        Some("Ozeanien")
    } else {
        None
    }
}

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

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    #[tokio::test]
    async fn computes_multi_goals_continents_and_reading_dna() {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('reader') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();

        crate::shelves::save_goal(
            &db,
            uid,
            2026,
            crate::shelves::GoalInput {
                target_books: Some(12),
                target_pages: Some(5000),
                target_authors: Some(10),
                target_genres: Some(4),
                target_continents: Some(3),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        sqlx::query("INSERT INTO genres (id, name) VALUES (1, 'Science-Fiction'), (2, 'Fantasy')")
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO books (id, title, authors, page_count, published_date, created_at, updated_at)
             VALUES
             ('b1', 'Dune', '[\"Frank Herbert\"]', 720, '1965', '2026-01-01', '2026-01-01'),
             ('b2', 'Der letzte Wunsch', '[\"Andrzej Sapkowski\"]', 380, '1993', '2026-02-01', '2026-02-01')",
        )
        .execute(&db)
        .await
        .unwrap();
        sqlx::query("INSERT INTO book_genres (book_id, genre_id) VALUES ('b1', 1), ('b2', 2)")
            .execute(&db)
            .await
            .unwrap();
        sqlx::query("UPDATE books SET added_by = ?")
            .bind(uid)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, rating, started_at, finished_at, updated_at)
             VALUES
             (?, 'b1', 'read', 10, '2026-01-02', '2026-01-12', '2026-01-12'),
             (?, 'b2', 'read', 8, '2026-02-01', '2026-02-05', '2026-02-05')",
        )
        .bind(uid)
        .bind(uid)
        .execute(&db)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO author_geo (author_key, author_name, country, continent, updated_at)
             VALUES
             ('frank herbert', 'Frank Herbert', 'USA', 'Nordamerika', '2026-01-01'),
             ('andrzej sapkowski', 'Andrzej Sapkowski', 'Polen', 'Europa', '2026-01-01')",
        )
        .execute(&db)
        .await
        .unwrap();

        let res = compute(&db, uid, Some(2026), PageMode::Finished).await.unwrap();
        assert_eq!(res.totals.distinct_authors_read, 2);
        assert_eq!(res.totals.distinct_genres_read, 2);
        assert_eq!(res.totals.distinct_continents_read, 2);
        assert_eq!(res.continents.len(), 2);
        assert_eq!(res.goal.as_ref().unwrap().target_continents, Some(3));
        assert_eq!(res.goal_progress.high_rated_read, 1);
        assert_eq!(res.reading_dna.archetype, "Epos-Verschlinger");
        assert_eq!(res.reading_dna.top_genres.len(), 2);
        assert_eq!(res.reading_dna.length_buckets[3].count, 1); // Dune 720p -> Epos
        assert_eq!(res.reading_dna.length_buckets[1].count, 1); // 380p -> Mittel
    }

    #[test]
    fn goal_progress_counts_only_finishes_in_goal_year() {
        let rows = [
            ("read", Some("2025-12-31"), Some(300)),
            ("read", Some("2026-01-01"), Some(200)),
            ("read", Some("2026-06-15"), None),
            ("read", None, Some(150)),
            ("reading", Some("2026-03-01"), Some(400)),
            ("read", Some("kein datum"), Some(100)),
        ];
        let p2026 = goal_progress_for(rows.iter().copied(), 2026);
        assert_eq!(
            p2026,
            GoalProgress { year: 2026, books_read: 2, pages_read: 200, ..GoalProgress::default() }
        );
        let p2025 = goal_progress_for(rows.iter().copied(), 2025);
        assert_eq!(
            p2025,
            GoalProgress { year: 2025, books_read: 1, pages_read: 300, ..GoalProgress::default() }
        );
        let empty = goal_progress_for(rows.iter().copied(), 2024);
        assert_eq!(
            empty,
            GoalProgress { year: 2024, books_read: 0, pages_read: 0, ..GoalProgress::default() }
        );
    }

    #[tokio::test]
    async fn goal_progress_matches_selected_year_and_ignores_total() {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();
        let uid: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('reader') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO books (id, title, authors, page_count, created_at, updated_at)
             VALUES
             ('a', 'A', '[\"X\"]', 100, '2025-01-01', '2025-01-01'),
             ('b', 'B', '[\"X\"]', 200, '2025-01-01', '2025-01-01'),
             ('c', 'C', '[\"Y\"]', 300, '2026-01-01', '2026-01-01')",
        )
        .execute(&db)
        .await
        .unwrap();
        sqlx::query("UPDATE books SET added_by = ?")
            .bind(uid)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, started_at, finished_at, updated_at)
             VALUES
             (?, 'a', 'read', '2025-02-01', '2025-02-10', '2025-02-10'),
             (?, 'b', 'read', '2025-05-01', '2025-05-10', '2025-05-10'),
             (?, 'c', 'read', '2026-03-01', '2026-03-10', '2026-03-10')",
        )
        .bind(uid)
        .bind(uid)
        .bind(uid)
        .execute(&db)
        .await
        .unwrap();

        // Ohne gespeichertes Ziel: Fortschritt trotzdem jahresbezogen.
        let res = compute(&db, uid, Some(2026), PageMode::Finished).await.unwrap();
        assert!(res.goal.is_none());
        assert_eq!(res.totals.read_books, 3);
        assert_eq!(
            res.goal_progress,
            GoalProgress { year: 2026, books_read: 1, pages_read: 300, max_streak: 10, ..GoalProgress::default() }
        );
        assert_eq!(res.goal_progress.books_read, res.totals.period_books_read);

        let res = compute(&db, uid, Some(2025), PageMode::Finished).await.unwrap();
        assert_eq!(
            res.goal_progress,
            GoalProgress { year: 2025, books_read: 2, pages_read: 300, max_streak: 10, ..GoalProgress::default() }
        );

        // Jahr ohne Abschlüsse.
        let res = compute(&db, uid, Some(2024), PageMode::Finished).await.unwrap();
        assert_eq!(res.goal_progress.books_read, 0);
        assert_eq!(res.totals.read_books, 3);
    }

    #[tokio::test]
    async fn extra_goal_progress_metrics_and_isolation() {
        let db = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::migrate!("./migrations").run(&db).await.unwrap();

        let u1: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('u1') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();
        let u2: i64 = sqlx::query_scalar("INSERT INTO users (username) VALUES ('u2') RETURNING id")
            .fetch_one(&db)
            .await
            .unwrap();

        let today_date = chrono::Local::now().date_naive();
        let today_str = today_date.format("%Y-%m-%d").to_string();
        let other_day_in_month = if today_date.day() > 10 {
            NaiveDate::from_ymd_opt(today_date.year(), today_date.month(), 1).unwrap()
        } else {
            NaiveDate::from_ymd_opt(today_date.year(), today_date.month(), 20).unwrap()
        };
        let other_day_str = other_day_in_month.format("%Y-%m-%d").to_string();
        let prev_month_str = if today_date.month() == 1 {
            format!("{:04}-12-15", today_date.year() - 1)
        } else {
            format!("{:04}-{:02}-15", today_date.year(), today_date.month() - 1)
        };

        // Logs for pages_today, pages_this_month, current_streak (3 days), max_streak (4 days).
        let yest_str = (today_date - Duration::days(1)).format("%Y-%m-%d").to_string();
        let two_days_ago_str = (today_date - Duration::days(2)).format("%Y-%m-%d").to_string();
        let log_entries = [
            ("l1", u1, today_str.as_str(), 25i64),
            ("l2", u1, today_str.as_str(), 15),
            ("l3", u1, other_day_str.as_str(), 40),
            ("l4", u1, prev_month_str.as_str(), 100),
            ("l5", u1, yest_str.as_str(), 10),
            ("l6", u1, two_days_ago_str.as_str(), 10),
            ("l7", u1, "2025-01-01", 20),
            ("l8", u1, "2025-01-02", 20),
            ("l9", u1, "2025-01-03", 20),
            ("l10", u1, "2025-01-04", 20),
            // Another user's log today must not leak into u1.
            ("l11", u2, today_str.as_str(), 500),
        ];
        for (id, uid, d, pages) in log_entries {
            sqlx::query(
                "INSERT INTO reading_logs (id, user_id, log_date, pages_read, minutes_read, source, created_at)
                 VALUES (?, ?, ?, ?, 0, 'manual', '2026-01-01T00:00:00Z')",
            )
            .bind(id)
            .bind(uid)
            .bind(d)
            .bind(pages)
            .execute(&db)
            .await
            .unwrap();
        }

        // Books for series_completed, backlog_cleared, high_rated_read.
        let books_seed = [
            // Series "Alpha" (2 own books, both read) -> completed
            ("s1", "Alpha 1", u1, 0, Some("Alpha"), "2024-05-01", "read", Some(9), Some("2026-04-01")),
            ("s2", "Alpha 2", u1, 0, Some("Alpha"), "2026-01-10", "read", Some(8), Some("2026-05-01")),
            // Series "Beta" (1 read, 1 unread) -> not completed
            ("s3", "Beta 1", u1, 0, Some("Beta"), "2025-06-01", "read", Some(10), Some("2026-06-01")),
            ("s4", "Beta 2", u1, 0, Some("Beta"), "2026-02-01", "unread", None, None),
            // Series "Gamma" (own book read; u2's shared book unread) -> completed for u1 (visibility::own)
            ("s5", "Gamma 1", u1, 0, Some("Gamma"), "2026-01-01", "read", Some(6), Some("2026-03-01")),
            ("s6", "Gamma 2", u2, 1, Some("Gamma"), "2024-01-01", "unread", None, None),
            // Previous year finish with rating 10 -> does not count toward 2026 high_rated_read or backlog_cleared
            ("s7", "Old High", u1, 0, None, "2024-01-01", "read", Some(10), Some("2025-12-31")),
        ];
        for (id, title, owner, shared, series, added_at, status, rating, finished_at) in books_seed {
            sqlx::query(
                "INSERT INTO books (id, title, authors, page_count, series, added_by, shared, added_at, created_at, updated_at)
                 VALUES (?, ?, '[\"Autor\"]', 250, ?, ?, ?, ?, ?, ?)",
            )
            .bind(id)
            .bind(title)
            .bind(series)
            .bind(owner)
            .bind(shared)
            .bind(added_at)
            .bind(added_at)
            .bind(added_at)
            .execute(&db)
            .await
            .unwrap();

            if status != "unread" {
                sqlx::query(
                    "INSERT INTO reading_states (user_id, book_id, status, rating, finished_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, '2026-06-01')",
                )
                .bind(owner)
                .bind(id)
                .bind(status)
                .bind(rating)
                .bind(finished_at)
                .execute(&db)
                .await
                .unwrap();
            }
        }

        let res = compute(&db, u1, Some(2026), PageMode::Finished).await.unwrap();
        let gp = &res.goal_progress;

        // pages_today: 25 + 15 = 40
        assert_eq!(gp.pages_today, 40);
        // pages_this_month: today (40) + other_day_in_month (40) + any streak days that fell in current month
        let mut expected_month_pages = 40 + 40;
        if (today_date - Duration::days(1)).month() == today_date.month()
            && (today_date - Duration::days(1)).year() == today_date.year()
        {
            expected_month_pages += 10;
        }
        if (today_date - Duration::days(2)).month() == today_date.month()
            && (today_date - Duration::days(2)).year() == today_date.year()
        {
            expected_month_pages += 10;
        }
        assert_eq!(gp.pages_this_month, expected_month_pages);

        assert_eq!(gp.current_streak, 3);
        assert_eq!(gp.max_streak, 4);
        // Alpha and Gamma completed
        assert_eq!(gp.series_completed, 2);
        // s1 (added 2024, finished 2026) and s3 (added 2025, finished 2026)
        assert_eq!(gp.backlog_cleared, 2);
        // s1 (rating 9) and s3 (rating 10); s2 has rating 8 (4.0 stars, not > 8)
        assert_eq!(gp.high_rated_read, 2);
    }
}
