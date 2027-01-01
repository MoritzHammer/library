//! Farbe je Cover für die Buchrücken geteilter Regale. Einmal bestimmt, steht sie in `cover_tones`.

use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

use crate::{covers, error::AppResult, state::AppState};

// Die Zuordnung zu den Farben gehört dem Kit. Die Bibliothek bindet sonst nichts aus seinem Rust-Teil ein.
#[path = "../kit/rust/src/tone.rs"]
mod kit;

/// So lange rechnet ein Aufruf höchstens. Was fehlt, folgt beim nächsten, bis dahin wählt das Regal selbst eine Farbe.
const BUDGET: Duration = Duration::from_secs(3);

/// `books` sind Kennung und Version des Covers.
pub async fn of(state: &AppState, books: Vec<(String, i64)>) -> AppResult<HashMap<String, String>> {
    let rows: Vec<(String, i64, String)> = sqlx::query_as("SELECT book_id, version, tone FROM cover_tones").fetch_all(&state.db).await?;
    let known: HashMap<String, (i64, String)> = rows.into_iter().map(|(id, version, tone)| (id, (version, tone))).collect();
    let mut tones = HashMap::new();
    let mut missing = Vec::new();
    for (id, version) in books {
        match known.get(&id).filter(|(v, _)| *v == version) {
            Some((_, tone)) => {
                tones.insert(id, tone.clone());
            }
            None => missing.push((covers::cover_path(state, &id, true), covers::cover_path(state, &id, false), id, version)),
        }
    }
    if missing.is_empty() {
        return Ok(tones);
    }
    let found = tokio::task::spawn_blocking(move || {
        let start = Instant::now();
        let mut found = Vec::new();
        for (small, full, id, version) in missing {
            if start.elapsed() > BUDGET {
                break;
            }
            let bytes = std::fs::read(small).or_else(|_| std::fs::read(full));
            if let Some(tone) = bytes.ok().and_then(|b| kit::of_bytes(&b)) {
                found.push((id, version, tone));
            }
        }
        found
    })
    .await
    .unwrap_or_default();
    if found.is_empty() {
        return Ok(tones);
    }
    let mut tx = crate::util::begin_write(&state.db).await?;
    for (id, version, tone) in found {
        sqlx::query("INSERT INTO cover_tones (book_id, version, tone) SELECT id, ?2, ?3 FROM books WHERE id = ?1 ON CONFLICT (book_id) DO UPDATE SET version = excluded.version, tone = excluded.tone")
            .bind(&id)
            .bind(version)
            .bind(tone)
            .execute(&mut *tx)
            .await?;
        tones.insert(id, tone.to_string());
    }
    tx.commit().await?;
    Ok(tones)
}
