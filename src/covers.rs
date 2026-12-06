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

fn process(bytes: &[u8]) -> AppResult<(Vec<u8>, Vec<u8>)> {
    let img = image::load_from_memory(bytes)
        .map_err(|_| AppError::bad("Das Bild konnte nicht gelesen werden (unterstützt: JPEG, PNG, WebP, GIF)."))?;
    if img.width() < 40 || img.height() < 40 {
        return Err(AppError::bad("Das Bild ist zu klein für ein Cover."));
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
