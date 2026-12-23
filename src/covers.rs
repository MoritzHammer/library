//! Cover storage. Every cover is normalised to two JPEG files:
//! `{id}.jpg` (max 900 px wide) and `{id}_thumb.jpg` (max 360 px wide).
//! JPEG instead of WebP because the `image` crate only encodes lossless WebP,
//! which is larger than a quality-85 JPEG for photos of book covers.

use std::{io::Cursor, path::PathBuf};

use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage};

use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::now_iso,
};

pub const MAX_COVER_BYTES: usize = 20 * 1024 * 1024;

pub fn cover_path(state: &AppState, book_id: &str, thumb: bool) -> PathBuf {
    let name = if thumb { format!("{book_id}_thumb.jpg") } else { format!("{book_id}.jpg") };
    state.config.covers_dir().join(name)
}

fn encode(img: &DynamicImage, max_w: u32, max_h: u32) -> anyhow::Result<Vec<u8>> {
    let resized = if img.width() > max_w || img.height() > max_h {
        img.resize(max_w, max_h, FilterType::Lanczos3)
    } else {
        img.clone()
    };
    let rgb = DynamicImage::ImageRgb8(resized.to_rgb8());
    let mut buf = Cursor::new(Vec::new());
    JpegEncoder::new_with_quality(&mut buf, 85).encode_image(&rgb)?;
    Ok(buf.into_inner())
}

/// Detects Google Books' generic "image not available" placeholder (all grayscale,
/// pure white border, mostly bright white background, and light-gray text with virtually
/// no truly dark pixels; real B&W cover photos contain substantial dark shadow pixels).
pub fn is_placeholder_image(img: &DynamicImage) -> bool {
    let sample = img.thumbnail(120, 180).to_rgb8();
    let (w, h) = sample.dimensions();
    if w < 20 || h < 20 {
        return true;
    }
    let total = (w as usize) * (h as usize);
    let mut colorful = 0usize;
    let mut bright = 0usize;
    let mut dark = 0usize;
    let mut border_total = 0usize;
    let mut border_white = 0usize;

    for (x, y, px) in sample.enumerate_pixels() {
        let [r, g, b] = px.0;
        let max_c = r.max(g).max(b);
        let min_c = r.min(g).min(b);
        if max_c - min_c > 12 {
            colorful += 1;
        }
        let lum = (r as u32 * 299 + g as u32 * 587 + b as u32 * 114) / 1000;
        if lum >= 230 {
            bright += 1;
        }
        if lum < 90 {
            dark += 1;
        }
        if x < 3 || x + 3 >= w || y < 3 || y + 3 >= h {
            border_total += 1;
            if r >= 238 && g >= 238 && b >= 238 {
                border_white += 1;
            }
        }
    }

    let is_grayscale = colorful * 100 <= total * 2;
    let has_white_border = border_total > 0 && border_white * 100 >= border_total * 95;
    let mostly_white = bright * 100 >= total * 72;
    let no_dark_tones = dark * 1000 <= total * 5;
    is_grayscale && has_white_border && mostly_white && no_dark_tones
}

/// Grenzen beim Dekodieren: Ein winziges PNG kann entpackt mehrere hundert MB belegen und den
/// Container (512 MB) beenden. 40 Megapixel reichen für jeden Cover-Scan.
const MAX_IMAGE_PIXELS: u64 = 40_000_000;
const MAX_DECODE_BYTES: u64 = 170 * 1024 * 1024;

/// Dekodiert ein Bild mit festen Grenzen für Fläche und Speicher.
pub fn decode_image(bytes: &[u8]) -> image::ImageResult<DynamicImage> {
    let reader = || image::ImageReader::new(Cursor::new(bytes)).with_guessed_format();
    let (w, h) = reader()?.into_dimensions()?;
    if u64::from(w) * u64::from(h) > MAX_IMAGE_PIXELS {
        return Err(image::ImageError::Limits(image::error::LimitError::from_kind(
            image::error::LimitErrorKind::DimensionError,
        )));
    }
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    let mut full = reader()?;
    full.limits(limits);
    full.decode()
}

pub fn process(bytes: &[u8]) -> AppResult<(Vec<u8>, Vec<u8>)> {
    let img = decode_image(bytes).map_err(|e| match e {
        image::ImageError::Limits(_) => AppError::bad("Das Bild ist zu groß (höchstens 40 Megapixel)."),
        _ => AppError::bad("Das Bild konnte nicht gelesen werden (unterstützt: JPEG, PNG, WebP, GIF)."),
    })?;
    if img.width() < 40 || img.height() < 40 {
        return Err(AppError::bad("Das Bild ist zu klein für ein Cover."));
    }
    if is_placeholder_image(&img) {
        return Err(AppError::bad("Das Bild ist nur ein Platzhalter („image not available“)."));
    }
    let full = encode(&img, 900, 1400)?;
    let thumb = encode(&img, 360, 560)?;
    Ok((full, thumb))
}

async fn write_atomic(path: PathBuf, data: Vec<u8>) -> std::io::Result<()> {
    let tmp = path.with_extension("jpg.tmp");
    tokio::fs::write(&tmp, data).await?;
    tokio::fs::rename(&tmp, &path).await
}

/// Normalises and stores a cover, then bumps `cover_version` for cache busting.
pub async fn store_cover(state: &AppState, book_id: &str, bytes: Vec<u8>) -> AppResult<i64> {
    let (full, thumb) = tokio::task::spawn_blocking(move || process(&bytes)).await??;
    write_atomic(cover_path(state, book_id, false), full).await?;
    write_atomic(cover_path(state, book_id, true), thumb).await?;
    let version: i64 = sqlx::query_scalar(
        "UPDATE books SET has_cover = 1, cover_version = cover_version + 1, updated_at = ?
         WHERE id = ? RETURNING cover_version",
    )
    .bind(now_iso())
    .bind(book_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    Ok(version)
}

pub async fn remove_cover_files(state: &AppState, book_id: &str) {
    let _ = tokio::fs::remove_file(cover_path(state, book_id, false)).await;
    let _ = tokio::fs::remove_file(cover_path(state, book_id, true)).await;
}

/// Reads the requested cover variant and falls back to the other variant if one file is missing.
pub async fn read_cover_bytes(state: &AppState, book_id: &str, thumb: bool) -> AppResult<Vec<u8>> {
    let primary = cover_path(state, book_id, thumb);
    if let Ok(bytes) = tokio::fs::read(&primary).await {
        return Ok(bytes);
    }
    let fallback = cover_path(state, book_id, !thumb);
    tokio::fs::read(&fallback).await.map_err(|_| AppError::NotFound)
}

async fn try_fetch_and_store(state: &AppState, book_id: &str, url: &str) -> bool {
    let trimmed = url.trim();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return false;
    }
    if let Ok((bytes, _)) = crate::net::fetch_image(state, trimmed, MAX_COVER_BYTES).await {
        if store_cover(state, book_id, bytes).await.is_ok() {
            return true;
        }
    }
    // If a Google Books URL used zoom=0 or fife=, retry with standard zoom=1.
    if trimmed.contains("books.google.") && (trimmed.contains("zoom=0") || trimmed.contains("fife=")) {
        let fallback = trimmed
            .replace("zoom=0", "zoom=1")
            .replace("&fife=w800", "")
            .replace("&edge=curl", "");
        if fallback != trimmed {
            if let Ok((bytes, _)) = crate::net::fetch_image(state, &fallback, MAX_COVER_BYTES).await {
                if store_cover(state, book_id, bytes).await.is_ok() {
                    return true;
                }
            }
        }
    }
    false
}

/// Attempts to download and store a valid cover for a book using preferred URLs first,
/// then falling back across DNB/MVB (DE publisher covers), Goodreads Bookcover API,
/// Apple Books (iTunes), and OpenLibrary.
pub async fn resolve_and_store_cover(
    state: &AppState,
    book_id: &str,
    preferred_urls: &[String],
    title: &str,
    author: Option<&str>,
    isbn: Option<&str>,
) -> bool {
    for url in preferred_urls {
        if try_fetch_and_store(state, book_id, url).await {
            return true;
        }
    }

    let normalized_isbn = isbn.and_then(|raw| crate::util::normalize_isbn(raw).map(|(i13, _)| i13));

    // 1. Official German publisher cover via DNB / MVB (VLB)
    if let Some(ref i13) = normalized_isbn {
        let dnb_url = format!("https://portal.dnb.de/opac/mvb/cover?isbn={i13}");
        if try_fetch_and_store(state, book_id, &dnb_url).await {
            return true;
        }
    }

    // 2. Goodreads Bookcover API (ISBN first, then title + author)
    if let Ok(Some(cand)) = crate::providers::bookcover::search_cover(
        state,
        title,
        author,
        normalized_isbn.as_deref(),
    )
    .await
    {
        if try_fetch_and_store(state, book_id, &cand.url).await {
            return true;
        }
    }
    if normalized_isbn.is_some() && author.is_some() {
        if let Ok(Some(cand)) = crate::providers::bookcover::search_cover(state, title, author, None).await {
            if try_fetch_and_store(state, book_id, &cand.url).await {
                return true;
            }
        }
    }

    // 3. Apple Books / iTunes high-res cover search
    let clean_title = title.trim();
    if !clean_title.is_empty() {
        let term = match author.map(str::trim).filter(|a| !a.is_empty()) {
            Some(a) => format!("{clean_title} {a}"),
            None => clean_title.to_string(),
        };
        if let Ok(cands) = crate::providers::itunes::search_covers(state, &term).await {
            let needle = clean_title.to_lowercase();
            // Prefer a candidate whose title closely matches the book title.
            let best = cands
                .iter()
                .find(|c| {
                    let t = c.title.to_lowercase();
                    t == needle || t.starts_with(&needle) || needle.starts_with(&t)
                })
                .or_else(|| cands.first());
            if let Some(cand) = best {
                if try_fetch_and_store(state, book_id, &cand.url).await {
                    return true;
                }
            }
        }
    }

    // 4. OpenLibrary ISBN cover fallback
    if let Some(ref i13) = normalized_isbn {
        let ol_url = format!("https://covers.openlibrary.org/b/isbn/{i13}-L.jpg?default=false");
        if try_fetch_and_store(state, book_id, &ol_url).await {
            return true;
        }
    }

    false
}

#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct BackfillStartReport {
    pub queued: usize,
    pub checking_existing: usize,
}

/// Starts a background task that cleans up stored Google Books "image not available"
/// placeholders and downloads missing covers via `state.cover_semaphore`.
/// Returns immediately with the counts of missing and existing covers scheduled for inspection.
pub async fn backfill_missing_covers(
    state: &AppState,
    owner_id: Option<i64>,
) -> AppResult<BackfillStartReport> {
    let checking_existing: i64 = match owner_id {
        Some(uid) => {
            sqlx::query_scalar("SELECT COUNT(*) FROM books WHERE has_cover = 1 AND added_by = ?")
                .bind(uid)
                .fetch_one(&state.db)
                .await?
        }
        None => {
            sqlx::query_scalar("SELECT COUNT(*) FROM books WHERE has_cover = 1")
                .fetch_one(&state.db)
                .await?
        }
    };
    let queued: i64 = match owner_id {
        Some(uid) => {
            sqlx::query_scalar("SELECT COUNT(*) FROM books WHERE has_cover = 0 AND added_by = ?")
                .bind(uid)
                .fetch_one(&state.db)
                .await?
        }
        None => {
            sqlx::query_scalar("SELECT COUNT(*) FROM books WHERE has_cover = 0")
                .fetch_one(&state.db)
                .await?
        }
    };

    let report = BackfillStartReport {
        queued: queued.max(0) as usize,
        checking_existing: checking_existing.max(0) as usize,
    };
    if report.queued == 0 && report.checking_existing == 0 {
        return Ok(report);
    }

    let st = state.clone();
    tokio::spawn(async move {
        let sem = st.cover_semaphore.clone();

        // 1. Scan existing local covers and remove any Google "image not available" placeholders.
        let existing_ids: Vec<String> = match owner_id {
            Some(uid) => {
                sqlx::query_scalar("SELECT id FROM books WHERE has_cover = 1 AND added_by = ?")
                    .bind(uid)
                    .fetch_all(&st.db)
                    .await
                    .unwrap_or_default()
            }
            None => {
                sqlx::query_scalar("SELECT id FROM books WHERE has_cover = 1")
                    .fetch_all(&st.db)
                    .await
                    .unwrap_or_default()
            }
        };

        let mut cleaned_placeholders = 0usize;
        for book_id in existing_ids {
            let Ok(_permit) = sem.acquire().await else {
                return;
            };
            let thumb_path = cover_path(&st, &book_id, true);
            let full_path = cover_path(&st, &book_id, false);
            let path_to_check = if thumb_path.exists() { thumb_path } else { full_path };
            if let Ok(bytes) = tokio::fs::read(&path_to_check).await {
                let is_bad = tokio::task::spawn_blocking(move || {
                    decode_image(&bytes)
                        .map(|img| is_placeholder_image(&img))
                        .unwrap_or(true)
                })
                .await
                .unwrap_or(false);
                if is_bad {
                    remove_cover_files(&st, &book_id).await;
                    let _ = sqlx::query(
                        "UPDATE books SET has_cover = 0, cover_version = cover_version + 1, updated_at = ? WHERE id = ?",
                    )
                    .bind(now_iso())
                    .bind(&book_id)
                    .execute(&st.db)
                    .await;
                    cleaned_placeholders += 1;
                }
            }
        }

        // 2. Queue background resolution for every book without a valid cover (including cleaned placeholders).
        let rows: Vec<(String, String, String, Option<String>)> = match owner_id {
            Some(uid) => {
                sqlx::query_as(
                    "SELECT id, title, authors, isbn13 FROM books WHERE has_cover = 0 AND added_by = ? ORDER BY created_at DESC",
                )
                .bind(uid)
                .fetch_all(&st.db)
                .await
                .unwrap_or_default()
            }
            None => {
                sqlx::query_as(
                    "SELECT id, title, authors, isbn13 FROM books WHERE has_cover = 0 ORDER BY created_at DESC",
                )
                .fetch_all(&st.db)
                .await
                .unwrap_or_default()
            }
        };

        let attempts = rows.len();
        let mut handles = Vec::new();
        for (book_id, title, authors_json, isbn13) in rows {
            let st2 = st.clone();
            let permit = match sem.clone().acquire_owned().await {
                Ok(p) => p,
                Err(_) => break,
            };
            let first_author = serde_json::from_str::<Vec<String>>(&authors_json)
                .ok()
                .and_then(|v| v.into_iter().next());
            handles.push(tokio::spawn(async move {
                let _permit = permit;
                let _ = resolve_and_store_cover(
                    &st2,
                    &book_id,
                    &[],
                    &title,
                    first_author.as_deref(),
                    isbn13.as_deref(),
                )
                .await;
            }));
        }
        for h in handles {
            let _ = h.await;
        }
        tracing::info!(
            owner_id = ?owner_id,
            cleaned_placeholders,
            resolved_attempts = attempts,
            "background cover backfill finished"
        );
    });

    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    #[test]
    fn detects_google_placeholder_but_keeps_bw_photo() {
        // Synthetic Google "image not available": white canvas with light-gray center text
        let mut ph = RgbImage::from_pixel(128, 192, Rgb([252, 252, 252]));
        for y in 60..130 {
            for x in 25..100 {
                if (x + y) % 5 == 0 {
                    ph.put_pixel(x, y, Rgb([175, 175, 175]));
                }
            }
        }
        assert!(is_placeholder_image(&DynamicImage::ImageRgb8(ph)));

        // Synthetic B&W cover photo: has real dark shadows and foreground contrast
        let mut bw = RgbImage::from_pixel(128, 192, Rgb([235, 235, 235]));
        for y in 40..160 {
            for x in 15..110 {
                bw.put_pixel(x, y, Rgb([45, 45, 45]));
            }
        }
        assert!(!is_placeholder_image(&DynamicImage::ImageRgb8(bw)));
    }

    #[tokio::test]
    async fn backfill_missing_covers_returns_immediately_and_cleans_placeholders_async() {
        let (state, uid) = crate::test_support::test_state("covers_async_backfill").await;
        let now = now_iso();

        // Book 1: has_cover = 1 with a synthetic Google placeholder file on disk.
        let b_ph = crate::util::new_id();
        sqlx::query(
            "INSERT INTO books (id, title, has_cover, cover_version, added_by, created_at, updated_at)
             VALUES (?, 'Platzhalterbuch', 1, 1, ?, ?, ?)",
        )
        .bind(&b_ph)
        .bind(uid)
        .bind(&now)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();

        let mut ph = RgbImage::from_pixel(128, 192, Rgb([252, 252, 252]));
        for y in 60..130 {
            for x in 25..100 {
                if (x + y) % 5 == 0 {
                    ph.put_pixel(x, y, Rgb([175, 175, 175]));
                }
            }
        }
        let ph_bytes = encode(&DynamicImage::ImageRgb8(ph), 360, 560).unwrap();
        tokio::fs::write(cover_path(&state, &b_ph, true), &ph_bytes)
            .await
            .unwrap();

        // Book 2: has_cover = 0 (missing).
        let b_miss = crate::util::new_id();
        sqlx::query(
            "INSERT INTO books (id, title, has_cover, cover_version, added_by, created_at, updated_at)
             VALUES (?, 'Ohne Cover', 0, 0, ?, ?, ?)",
        )
        .bind(&b_miss)
        .bind(uid)
        .bind(&now)
        .bind(&now)
        .execute(&state.db)
        .await
        .unwrap();

        // With Semaphore(0) from test_state, trigger returns immediately without running background work.
        let report = backfill_missing_covers(&state, Some(uid)).await.unwrap();
        assert_eq!(report.queued, 1);
        assert_eq!(report.checking_existing, 1);

        // With a live semaphore (no network calls needed for placeholder cleanup when only placeholder book exists):
        sqlx::query("DELETE FROM books WHERE id = ?").bind(&b_miss).execute(&state.db).await.unwrap();
        let mut live_state = state.clone();
        live_state.cover_semaphore = std::sync::Arc::new(tokio::sync::Semaphore::new(2));
        let report2 = backfill_missing_covers(&live_state, Some(uid)).await.unwrap();
        assert_eq!(report2.queued, 0);
        assert_eq!(report2.checking_existing, 1);

        // Poll briefly for background placeholder cleanup.
        let mut cleaned = false;
        for _ in 0..40 {
            let hc: i64 = sqlx::query_scalar("SELECT has_cover FROM books WHERE id = ?")
                .bind(&b_ph)
                .fetch_one(&live_state.db)
                .await
                .unwrap();
            if hc == 0 {
                cleaned = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        assert!(cleaned, "placeholder cover should be cleaned asynchronously");
        assert!(!cover_path(&live_state, &b_ph, true).exists());

        let _ = std::fs::remove_dir_all(&state.config.data_dir);
    }
}

#[cfg(test)]
mod limit_tests {
    use super::*;

    #[test]
    fn oversized_images_are_rejected_before_decoding() {
        let mut png = Cursor::new(Vec::new());
        DynamicImage::new_luma8(8000, 6000).write_to(&mut png, image::ImageFormat::Png).unwrap();
        assert!(matches!(decode_image(png.get_ref()), Err(image::ImageError::Limits(_))));
        let mut ok = Cursor::new(Vec::new());
        DynamicImage::new_rgb8(600, 900).write_to(&mut ok, image::ImageFormat::Png).unwrap();
        assert_eq!(decode_image(ok.get_ref()).unwrap().width(), 600);
    }
}
