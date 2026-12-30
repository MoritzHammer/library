//! Bilder wie Cover und Poster: prüfen, verkleinern, ablegen, ausliefern.
//!
//! Aus jedem Bild entstehen zwei neue JPEG-Dateien. Die hochgeladene Datei selbst wird nie gespeichert oder ausgeliefert,
//! damit verschwinden auch Ortsangaben aus Fotos. Der Name ist der Hash des Inhalts, der Browser darf ihn für immer behalten.

use std::{
    collections::HashSet,
    io::Cursor,
    path::PathBuf,
    time::{Duration, SystemTime},
};

use axum::{
    http::header,
    response::{IntoResponse, Response},
};
use image::{codecs::jpeg::JpegEncoder, DynamicImage, ImageDecoder as _, ImageError, ImageReader, Limits, Rgb, RgbImage};
use sha2::{Digest as _, Sha256};
use tokio::sync::Semaphore;

use crate::{AppError, AppResult, KitConfig};

/// Grenze für den Upload: `.layer(DefaultBodyLimit::max(images::MAX_BYTES))`. Ohne sie nimmt Axum nur 2 MB an.
pub const MAX_BYTES: usize = 15 * 1024 * 1024;
/// Eine kleine Datei kann entpackt riesig sein. Diese Fläche passt in einen Container mit 256 MB.
const MAX_PIXELS: u64 = 25_000_000;
const MAX_DECODED: u64 = 110 * 1024 * 1024;
const MIN_SIDE: u32 = 40;
/// Höchstmaße in Pixeln für die Detailseite und für Karten in Listen.
const FULL: (u32, u32) = (900, 1400);
const THUMB: (u32, u32) = (360, 560);
/// Frisch abgelegte Bilder bleiben, auch wenn noch keine Zeile auf sie zeigt.
const GRACE: Duration = Duration::from_secs(24 * 60 * 60);

/// Entpackt wird immer nur ein Bild, sonst reicht der Speicher nicht.
static DECODING: Semaphore = Semaphore::const_new(1);

#[derive(Clone)]
pub struct Images {
    dir: PathBuf,
}

impl Images {
    /// `name` ist der Ordner unter `DATA_DIR`, z. B. `poster`. Eine Art von Bild je Ordner.
    pub fn new(config: &KitConfig, name: &'static str) -> anyhow::Result<Self> {
        let dir = config.data_dir.join(name);
        std::fs::create_dir_all(&dir)?;
        Ok(Self { dir })
    }

    fn path(&self, id: &str, thumb: bool) -> PathBuf {
        self.dir.join(format!("{id}{}.jpg", if thumb { "_klein" } else { "" }))
    }

    /// Prüft und legt ab. Den zurückgegebenen Schlüssel speichert die App in ihrer Zeile.
    pub async fn store(&self, bytes: Vec<u8>) -> AppResult<String> {
        if bytes.len() > MAX_BYTES {
            return Err(AppError::bad("Das Bild ist zu groß, höchstens 15 MB."));
        }
        let _one = DECODING.acquire().await.map_err(anyhow::Error::from)?;
        let (full, thumb) = tokio::task::spawn_blocking(move || convert(&bytes)).await??;
        let id: String = Sha256::digest(&full).iter().take(16).map(|b| format!("{b:02x}")).collect();
        // Auch ein bekanntes Bild wird neu geschrieben: Der neue Zeitstempel schützt es vor dem Aufräumen.
        self.write(&id, true, thumb).await?;
        self.write(&id, false, full).await?;
        Ok(id)
    }

    async fn write(&self, id: &str, thumb: bool, data: Vec<u8>) -> AppResult<()> {
        let path = self.path(id, thumb);
        let draft = path.with_extension("tmp");
        tokio::fs::write(&draft, data).await?;
        tokio::fs::rename(&draft, &path).await?;
        Ok(())
    }

    /// Antwort mit dem Bild. Vorher prüft die App, ob dieser Nutzer es sehen darf.
    pub async fn serve(&self, id: &str, thumb: bool) -> AppResult<Response> {
        // Nur eigene Schlüssel, damit kein Pfad nach draußen führt.
        if id.len() != 32 || !id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
            return Err(AppError::NotFound);
        }
        let body = match tokio::fs::read(self.path(id, thumb)).await {
            Ok(body) => body,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Err(AppError::NotFound),
            Err(err) => return Err(err.into()),
        };
        Ok(([(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "private, max-age=31536000, immutable")], body).into_response())
    }

    /// Löscht Bilder, auf die keine Zeile mehr zeigt. Als nächtliche Aufgabe gedacht, `used` sind alle Schlüssel aus
    /// der Datenbank, auch die aus dem Papierkorb. Einzeln löscht niemand: Zwei Zeilen können dasselbe Bild haben.
    pub async fn sweep(&self, used: &HashSet<String>) -> anyhow::Result<usize> {
        let mut removed = 0;
        let mut dir = tokio::fs::read_dir(&self.dir).await?;
        while let Some(entry) = dir.next_entry().await? {
            let name = entry.file_name().to_string_lossy().into_owned();
            let id = name.split(['.', '_']).next().unwrap_or_default();
            let age = SystemTime::now().duration_since(entry.metadata().await?.modified()?).unwrap_or_default();
            if !used.contains(id) && age > GRACE {
                tokio::fs::remove_file(entry.path()).await?;
                removed += 1;
            }
        }
        Ok(removed)
    }
}

fn convert(bytes: &[u8]) -> AppResult<(Vec<u8>, Vec<u8>)> {
    let image = decode(bytes).map_err(|err| match err {
        ImageError::Limits(_) => AppError::bad("Das Bild ist zu groß, höchstens 25 Megapixel."),
        _ => AppError::bad("Das Bild lässt sich nicht lesen. Möglich sind JPEG, PNG, WebP und GIF."),
    })?;
    if image.width() < MIN_SIDE || image.height() < MIN_SIDE {
        return Err(AppError::bad("Das Bild ist zu klein."));
    }
    let full = shrink(&image, FULL);
    drop(image);
    let thumb = shrink(&full, THUMB);
    Ok((encode(&full)?, encode(&thumb)?))
}

/// Der Typ kommt aus dem Inhalt, nie aus dem Namen.
fn decode(bytes: &[u8]) -> Result<DynamicImage, ImageError> {
    let mut decoder = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?.into_decoder()?;
    let (w, h) = decoder.dimensions();
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_DECODED);
    if u64::from(w) * u64::from(h) > MAX_PIXELS || decoder.total_bytes() > MAX_DECODED {
        return Err(ImageError::Limits(image::error::LimitError::from_kind(image::error::LimitErrorKind::DimensionError)));
    }
    decoder.set_limits(limits)?;
    // Fotos vom Handy liegen oft gedreht in der Datei.
    let turn = decoder.orientation()?;
    let mut image = DynamicImage::from_decoder(decoder)?;
    image.apply_orientation(turn);
    Ok(image)
}

fn shrink(image: &DynamicImage, (w, h): (u32, u32)) -> DynamicImage {
    if image.width() <= w && image.height() <= h { image.clone() } else { image.resize(w, h, image::imageops::FilterType::Triangle) }
}

/// JPEG kennt keine Durchsicht, durchsichtige Stellen werden weiß.
fn encode(image: &DynamicImage) -> AppResult<Vec<u8>> {
    let flat = if image.color().has_alpha() {
        let rgba = image.to_rgba8();
        RgbImage::from_fn(rgba.width(), rgba.height(), |x, y| {
            let [r, g, b, a] = rgba.get_pixel(x, y).0;
            let mix = |c: u8| ((u16::from(c) * u16::from(a) + 255 * (255 - u16::from(a))) / 255) as u8;
            Rgb([mix(r), mix(g), mix(b)])
        })
    } else {
        image.to_rgb8()
    };
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, 85).encode_image(&flat).map_err(anyhow::Error::from)?;
    Ok(out)
}
