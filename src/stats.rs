//! Reading statistics computed from SQLite for the current user.

use std::collections::{BTreeMap, HashMap};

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
    pub totals: Totals,
    pub monthly: Vec<MonthlyPoint>,
    pub genres: Vec<GenreStat>,
    pub ratings: Vec<RatingBucket>,
    pub authors: Vec<AuthorStat>,
    pub recent_finished: Vec<RecentBook>,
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
    has_cover: bool,
    cover_version: i64,
    file_count: i64,
    status: String,
    rating: Option<i64>,
    started_at: Option<String>,
    finished_at: Option<String>,
    genres: Option<String>,
}

pub async fn compute(db: &SqlitePool, user_id: i64, year: Option<i32>, mode: PageMode) -> AppResult<StatsResponse> {
    let rows: Vec<BookStatRow> = sqlx::query_as(
        "SELECT b.id, b.title, b.authors, b.page_count, b.has_cover, b.cover_version,
                (SELECT COUNT(*) FROM book_files f WHERE f.book_id = b.id) AS file_count,
                COALESCE(rs.status, 'unread') AS status,
                rs.rating, rs.started_at, rs.finished_at,
                (SELECT group_concat(g.name, char(31)) FROM book_genres bg
                   JOIN genres g ON g.id = bg.genre_id WHERE bg.book_id = b.id) AS genres
         FROM books b
         LEFT JOIN reading_states rs ON rs.book_id = b.id AND rs.user_id = ?",
    )
    .bind(user_id)
    .fetch_all(db)
    .await?;

    let mut totals = Totals::default();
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
            _ => totals.unread_books += 1,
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
    let mut rating_counts: HashMap<i64, i64> = HashMap::new();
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
            if longest.as_ref().is_none_or(|cur| p > cur.value) {
                longest = Some(NamedCount { id: r.id.clone(), title: r.title.clone(), value: p });
            }
            if shortest.as_ref().is_none_or(|cur| p < cur.value) {
                shortest = Some(NamedCount { id: r.id.clone(), title: r.title.clone(), value: p });
            }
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
        for a in &authors {
            let entry = author_map.entry(a.clone()).or_insert((0, 0, 0, 0));
            entry.0 += 1;
            entry.1 += pages;
            if let Some(rt) = r.rating {
                entry.2 += rt;
                entry.3 += 1;
            }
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

    let ratings: Vec<RatingBucket> = (2..=10)
        .map(|r| RatingBucket {
            rating: r,
            stars: r as f64 / 2.0,
            count: *rating_counts.get(&r).unwrap_or(&0),
        })
        .collect();

    recent.sort_by(|a, b| b.finished_at.cmp(&a.finished_at));
    recent.truncate(20);

    let goal_year = year.unwrap_or(current_year);
    let goal = crate::shelves::get_goal(db, user_id, goal_year).await?;

    Ok(StatsResponse {
        year,
        mode: match mode {
            PageMode::Finished => "finished",
            PageMode::Spread => "spread",
        },
        available_years,
        goal,
        totals,
        monthly,
        genres,
        ratings,
        authors,
        recent_finished: recent,
    })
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
