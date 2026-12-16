use sqlx::SqlitePool;

use crate::util::new_id;

use super::*;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use std::str::FromStr;
use std::time::{Duration, Instant};

struct BenchEnv {
    db: SqlitePool,
    uid: i64,
    dir: std::path::PathBuf,
}

impl Drop for BenchEnv {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn read_proc_mem_kb() -> (Option<u64>, Option<u64>) {
    let Ok(raw) = std::fs::read_to_string("/proc/self/status") else {
        return (None, None);
    };
    let mut rss = None;
    let mut hwm = None;
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("VmRSS:") {
            rss = rest.split_whitespace().next().and_then(|v| v.parse().ok());
        } else if let Some(rest) = line.strip_prefix("VmHWM:") {
            hwm = rest.split_whitespace().next().and_then(|v| v.parse().ok());
        }
    }
    (rss, hwm)
}

fn stats_ms(samples: &[Duration]) -> (f64, f64, f64) {
    let mut ms: Vec<f64> = samples.iter().map(|d| d.as_secs_f64() * 1000.0).collect();
    ms.sort_by(|a, b| a.total_cmp(b));
    let mean = ms.iter().sum::<f64>() / ms.len().max(1) as f64;
    let p50 = ms[ms.len() / 2];
    let max = ms.last().copied().unwrap_or(0.0);
    (p50, mean, max)
}

async fn seed_catalog(book_count: usize) -> BenchEnv {
    let dir = std::env::temp_dir().join(format!("lib_bench_{book_count}_{}", new_id()));
    std::fs::create_dir_all(&dir).unwrap();
    let db_file = dir.join("library.sqlite");
    let db_url = format!("sqlite://{}?mode=rwc", db_file.display());
    let opts = SqliteConnectOptions::from_str(&db_url)
        .unwrap()
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(5));
    let db = SqlitePoolOptions::new().max_connections(8).connect_with(opts).await.unwrap();
    sqlx::migrate!("./migrations").run(&db).await.unwrap();

    let uid: i64 = sqlx::query_scalar(
        "INSERT INTO users (username, display_name, public_profile, public_wishlist)
         VALUES ('moritz', 'Moritz', 1, 1) RETURNING id",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    let other_uid: i64 = sqlx::query_scalar(
        "INSERT INTO users (username, display_name) VALUES ('anna', 'Anna') RETURNING id",
    )
    .fetch_one(&db)
    .await
    .unwrap();

    let wl_id = crate::shelves::ensure_default_wishlist(&db, uid).await.unwrap();
    let fav = crate::shelves::create_shelf(
        &db,
        uid,
        crate::shelves::ShelfInput { name: "Favoriten".into(), color: Some("yellow".into()), is_pinned: Some(true), ..Default::default() },
    )
    .await
    .unwrap();
    let kindle = crate::shelves::create_shelf(
        &db,
        uid,
        crate::shelves::ShelfInput { name: "Kindle".into(), color: Some("blue".into()), is_pinned: Some(true), ..Default::default() },
    )
    .await
    .unwrap();
    let sach = crate::shelves::create_shelf(
        &db,
        uid,
        crate::shelves::ShelfInput { name: "Sachbuch".into(), color: Some("ink".into()), is_pinned: Some(false), ..Default::default() },
    )
    .await
    .unwrap();
    let shelf_ids = [&wl_id, &fav.id, &kindle.id, &sach.id];

    let genre_names = [
        "Science-Fiction",
        "Fantasy",
        "Krimi",
        "Sachbuch",
        "Klassiker",
        "Geschichte",
        "Biografie",
        "Thriller",
    ];
    let mut genre_ids = Vec::with_capacity(genre_names.len());
    for g in genre_names {
        let gid: i64 = sqlx::query_scalar("INSERT INTO genres (name) VALUES (?) RETURNING id")
            .bind(g)
            .fetch_one(&db)
            .await
            .unwrap();
        genre_ids.push(gid);
    }

    let mut tx = db.begin().await.unwrap();
    for i in 0..book_count {
        let book_id = format!("bk_{i:05}");
        let title = format!("Benchmark Buch {i:04}: Die lange Reise durch die Datenwelt");
        let subtitle = if i % 3 == 0 { Some("Erweiterte Ausgabe".to_string()) } else { None };
        let authors_json = if i % 7 == 0 {
            format!("[\"Autor {:03}\", \"Co-Autor {:03}\"]", i % 180, (i + 17) % 180)
        } else {
            format!("[\"Autor {:03}\"]", i % 180)
        };
        let isbn13 = format!("97831614{:05}", i % 100_000);
        let page_count = 160 + (i as i64 % 640);
        let year = 1980 + (i % 46);
        let month = 1 + (i % 12);
        let day = 1 + (i % 28);
        let added_year = 2022 + (i % 5);
        let added_at = format!("{added_year}-{month:02}-{day:02}");
        let created_at = format!("{added_at}T10:15:30Z");
        let series = if i % 10 < 3 { Some(format!("Reihe {:03}", i / 10)) } else { None };
        let series_index = if i % 10 < 3 { Some(((i % 10) + 1) as f64) } else { None };
        let has_cover = i % 5 != 0;
        let shared = i % 5 == 0;

        sqlx::query(
            "INSERT INTO books (id, title, subtitle, authors, isbn13, published_date, language,
                                page_count, page_count_source, series, series_index, has_cover,
                                cover_version, added_by, shared, added_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'metadata', ?, ?, ?, 1, ?, ?, ?, ?, ?)",
        )
        .bind(&book_id)
        .bind(&title)
        .bind(&subtitle)
        .bind(&authors_json)
        .bind(&isbn13)
        .bind(format!("{year}-{month:02}-{day:02}"))
        .bind(if i % 4 == 0 { "en" } else { "de" })
        .bind(page_count)
        .bind(&series)
        .bind(series_index)
        .bind(has_cover)
        .bind(uid)
        .bind(shared)
        .bind(&added_at)
        .bind(&created_at)
        .bind(&created_at)
        .execute(&mut *tx)
        .await
        .unwrap();

        // 1-2 Genres pro Buch
        let g1 = genre_ids[i % genre_ids.len()];
        sqlx::query("INSERT INTO book_genres (book_id, genre_id) VALUES (?, ?)")
            .bind(&book_id)
            .bind(g1)
            .execute(&mut *tx)
            .await
            .unwrap();
        if i % 2 == 0 {
            let g2 = genre_ids[(i + 3) % genre_ids.len()];
            if g2 != g1 {
                sqlx::query("INSERT INTO book_genres (book_id, genre_id) VALUES (?, ?)")
                    .bind(&book_id)
                    .bind(g2)
                    .execute(&mut *tx)
                    .await
                    .unwrap();
            }
        }

        let status = match i % 20 {
            0 => "reading",
            1..=10 => "read",
            11 => "abandoned",
            _ => "unread",
        };
        let ownership = match i % 10 {
            0 => "none",
            1..=4 => "digital",
            5..=6 => "physical",
            7..=8 => "both",
            _ => "library",
        };
        let rating: Option<i64> = if status == "read" { Some(6 + ((i as i64 % 3) * 2)) } else { None };
        let current_page: Option<i64> = if status == "reading" { Some(page_count / 2) } else { None };
        let started_at: Option<String> = if status == "read" || status == "reading" {
            Some(format!("{added_year}-{month:02}-01"))
        } else {
            None
        };
        let finished_at: Option<String> = if status == "read" {
            Some(format!("{added_year}-{month:02}-{day:02}"))
        } else {
            None
        };
        let wishlist_rank: Option<i64> = if ownership == "none" { Some(1 + (i as i64 % 10)) } else { None };

        sqlx::query(
            "INSERT INTO reading_states (user_id, book_id, status, ownership, rating, current_page,
                                         started_at, finished_at, is_private, wishlist_rank, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
        )
        .bind(uid)
        .bind(&book_id)
        .bind(status)
        .bind(ownership)
        .bind(rating)
        .bind(current_page)
        .bind(&started_at)
        .bind(&finished_at)
        .bind(wishlist_rank)
        .bind(&created_at)
        .execute(&mut *tx)
        .await
        .unwrap();

        if matches!(ownership, "digital" | "both") {
            sqlx::query(
                "INSERT INTO book_files (id, book_id, format, file_path, original_name, file_size, sha256, uploaded_by, uploaded_at)
                 VALUES (?, ?, 'epub', ?, ?, 524288, ?, ?, ?)",
            )
            .bind(format!("bf_{i:05}"))
            .bind(&book_id)
            .bind(format!("{book_id}/book.epub"))
            .bind(format!("buch_{i:04}.epub"))
            .bind(format!("sha_{i:05}"))
            .bind(uid)
            .bind(&created_at)
            .execute(&mut *tx)
            .await
            .unwrap();
        }

        // 4 Regale abdecken: Wunschliste (wenn ownership == none) + Favoriten/Kindle/Sachbuch
        if ownership == "none" {
            sqlx::query("INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
                .bind(shelf_ids[0])
                .bind(&book_id)
                .bind(&created_at)
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        if i % 4 == 0 {
            sqlx::query("INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
                .bind(shelf_ids[1])
                .bind(&book_id)
                .bind(&created_at)
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        if i % 5 == 1 {
            sqlx::query("INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
                .bind(shelf_ids[2])
                .bind(&book_id)
                .bind(&created_at)
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        if i % 6 == 0 {
            sqlx::query("INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?, ?, ?)")
                .bind(shelf_ids[3])
                .bind(&book_id)
                .bind(&created_at)
                .execute(&mut *tx)
                .await
                .unwrap();
        }

        // Ca. 20 % der Bücher erhalten Zitate
        if i % 5 == 0 {
            sqlx::query(
                "INSERT INTO book_quotes (id, user_id, book_id, quote_text, page_ref, is_favorite, is_shared, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
            )
            .bind(format!("qt_{i:05}"))
            .bind(uid)
            .bind(&book_id)
            .bind(format!("Ein längeres literarisches Zitat aus Buch {i} über die Struktur großer Kataloge und ruhiges Lesen."))
            .bind(format!("S. {}", 20 + (i % 200)))
            .bind(i % 25 == 0)
            .bind(&created_at)
            .execute(&mut *tx)
            .await
            .unwrap();
        }
    }

    // 20 Bücher eines zweiten Nutzers (10 davon geteilt), um list_accessible real zu prüfen.
    for j in 0..20usize {
        let book_id = format!("other_{j:03}");
        sqlx::query(
            "INSERT INTO books (id, title, authors, added_by, shared, added_at, created_at, updated_at)
             VALUES (?, ?, '[\"Fremdautor\"]', ?, ?, '2026-01-01', '2026-01-01T10:00:00Z', '2026-01-01T10:00:00Z')",
        )
        .bind(&book_id)
        .bind(format!("Fremdbuch {j:02}"))
        .bind(other_uid)
        .bind(j < 10)
        .execute(&mut *tx)
        .await
        .unwrap();
    }

    tx.commit().await.unwrap();
    let _ = sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&db).await;
    BenchEnv { db, uid, dir }
}

async fn measure_tier(book_count: usize, runs: usize) {
    let t_seed = Instant::now();
    let env = seed_catalog(book_count).await;
    let seed_ms = t_seed.elapsed().as_secs_f64() * 1000.0;

    let sqlite_ver: String = sqlx::query_scalar("SELECT sqlite_version()")
        .fetch_one(&env.db)
        .await
        .unwrap();
    let db_size_bytes = std::fs::metadata(env.dir.join("library.sqlite"))
        .map(|m| m.len())
        .unwrap_or(0);

    // Warmup
    let _ = list_own(&env.db, env.uid).await.unwrap();
    let _ = list(&env.db, env.uid, crate::visibility::Scope::All, None).await.unwrap();
    let _ = crate::stats::compute(&env.db, env.uid, None, crate::stats::PageMode::Finished).await.unwrap();
    let _ = crate::quotes::list_quotes(&env.db, env.uid, None, false, None, None, None, None).await.unwrap();
    let _ = crate::public::benchmark_partition_catalog(&env.db, env.uid).await.unwrap();

    let mut t_own = Vec::with_capacity(runs);
    let mut t_acc = Vec::with_capacity(runs);
    let mut t_json = Vec::with_capacity(runs);
    let mut t_stats = Vec::with_capacity(runs);
    let mut t_quotes = Vec::with_capacity(runs);
    let mut t_pub = Vec::with_capacity(runs);

    let mut payload_bytes = 0usize;
    let mut quotes_payload_bytes = 0usize;
    let mut own_len = 0usize;
    let mut acc_len = 0usize;
    let mut quotes_len = 0usize;
    let mut pub_counts = (0usize, 0usize, 0usize);

    for _ in 0..runs {
        let s = Instant::now();
        let books_own = list_own(&env.db, env.uid).await.unwrap();
        t_own.push(s.elapsed());
        own_len = books_own.len();

        let s = Instant::now();
        let json = serde_json::to_vec(&books_own).unwrap();
        t_json.push(s.elapsed());
        payload_bytes = json.len();

        let s = Instant::now();
        let books_acc = list(&env.db, env.uid, crate::visibility::Scope::All, None).await.unwrap();
        t_acc.push(s.elapsed());
        acc_len = books_acc.len();

        let s = Instant::now();
        let _stats = crate::stats::compute(&env.db, env.uid, None, crate::stats::PageMode::Finished)
            .await
            .unwrap();
        t_stats.push(s.elapsed());

        let s = Instant::now();
        let q = crate::quotes::list_quotes(&env.db, env.uid, None, false, None, None, None, None).await.unwrap();
        t_quotes.push(s.elapsed());
        quotes_len = q.len();
        quotes_payload_bytes = serde_json::to_vec(&q).unwrap().len();

        let s = Instant::now();
        pub_counts = crate::public::benchmark_partition_catalog(&env.db, env.uid).await.unwrap();
        t_pub.push(s.elapsed());
    }

    let (own_p50, own_mean, own_max) = stats_ms(&t_own);
    let (acc_p50, acc_mean, acc_max) = stats_ms(&t_acc);
    let (json_p50, json_mean, _) = stats_ms(&t_json);
    let (st_p50, st_mean, _) = stats_ms(&t_stats);
    let (qt_p50, qt_mean, _) = stats_ms(&t_quotes);
    let (pub_p50, pub_mean, pub_max) = stats_ms(&t_pub);

    let (rss_kb, hwm_kb) = read_proc_mem_kb();

    // DOM-Knoten-Modell aus web/js/app.js (renderBookCard: ~15 Element-Knoten / ~26 DOM-Knoten inkl. Text)
    // und web/js/public.js (T08: 24 Bestand + 8 Wunschliste + aktuell gelesene).
    let elem_per_card_avg = 15usize;
    let dom_unpaginated_grid_elems = own_len * elem_per_card_avg;
    let dom_paginated_60_elems = own_len.min(60) * elem_per_card_avg;
    let dom_paginated_120_elems = own_len.min(120) * elem_per_card_avg;
    let pub_rendered_cards = pub_counts.0 + pub_counts.1.min(24) + pub_counts.2.min(8);

    println!("=== BENCHMARK {book_count} BUECHER (SQLite {sqlite_ver}, seed {seed_ms:.1} ms, DB {:.1} KiB) ===", db_size_bytes as f64 / 1024.0);
    println!("  books::list_own ({own_len} B.):         p50={own_p50:.2} ms  mean={own_mean:.2} ms  max={own_max:.2} ms");
    println!("  books::list(All) ({acc_len} B.):        p50={acc_p50:.2} ms  mean={acc_mean:.2} ms  max={acc_max:.2} ms");
    println!("  JSON-Payload (/api/books):              {} B ({:.1} KiB / {:.2} MiB), ser p50={json_p50:.2} ms mean={json_mean:.2} ms",
        payload_bytes, payload_bytes as f64 / 1024.0, payload_bytes as f64 / (1024.0 * 1024.0));
    println!("  stats::compute:                         p50={st_p50:.2} ms  mean={st_mean:.2} ms");
    println!("  quotes::list_quotes ({quotes_len} Z.):  p50={qt_p50:.2} ms  mean={qt_mean:.2} ms, payload={:.1} KiB",
        quotes_payload_bytes as f64 / 1024.0);
    println!("  public::partition_catalog (r={},l={},w={}): p50={pub_p50:.2} ms  mean={pub_mean:.2} ms  max={pub_max:.2} ms",
        pub_counts.0, pub_counts.1, pub_counts.2);
    println!("  DOM-Schaetzung app.js Raster-Karten:    voll={dom_unpaginated_grid_elems} Elem. | cap60={dom_paginated_60_elems} Elem. | cap120={dom_paginated_120_elems} Elem.");
    println!("  DOM-Schaetzung public.js (T08 cap):     {pub_rendered_cards} Karten (~{} Elem.)", pub_rendered_cards * 14);
    println!("  Speicher (/proc/self/status):           VmRSS={:?} KiB, VmHWM={:?} KiB", rss_kb, hwm_kb);
}

#[tokio::test]
async fn benchmark_smoke_350_books() {
    let env = seed_catalog(350).await;
    let own = list_own(&env.db, env.uid).await.unwrap();
    assert_eq!(own.len(), 350);
    let acc = list(&env.db, env.uid, crate::visibility::Scope::All, None).await.unwrap();
    assert_eq!(acc.len(), 360);
    let q = crate::quotes::list_quotes(&env.db, env.uid, None, false, None, None, None, None).await.unwrap();
    assert_eq!(q.len(), 70);
    let st = crate::stats::compute(&env.db, env.uid, None, crate::stats::PageMode::Finished).await.unwrap();
    assert_eq!(st.totals.total_books, 350);
    let payload = serde_json::to_vec(&own).unwrap();
    assert!(!payload.is_empty());
}

#[tokio::test]
#[ignore]
async fn benchmark_catalog_growth_350_1000_5000() {
    for n in [350usize, 1_000, 5_000] {
        measure_tier(n, 9).await;
    }
}
