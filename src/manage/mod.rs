//! Werkzeuge zur Pflege der eigenen Bibliothek (Einstellungen, Bibliothek):
//! Namen aufräumen, Angaben für viele Bücher setzen, Buch aufteilen und Speicher-Übersicht.
//! Alles wirkt nur auf eigene Bücher (`books.added_by`).

mod fields;
mod names;
mod split;
mod storage;

pub use fields::*;
pub use names::*;
pub use split::*;
pub use storage::*;

use crate::state::AppState;

/// Schreibt geänderte Metadaten im Hintergrund in die EPUB-Dateien, wenn der Nutzer das eingestellt hat (T83).
pub async fn spawn_auto_write(state: &AppState, user_id: i64, book_ids: Vec<String>) {
    let on: bool = sqlx::query_scalar("SELECT write_metadata_to_file FROM users WHERE id = ?")
        .bind(user_id)
        .fetch_one(&state.db)
        .await
        .unwrap_or(false);
    if on && !book_ids.is_empty() {
        let bg = state.clone();
        tokio::spawn(async move {
            for id in book_ids {
                crate::file_writeback::write_all_for_book(&bg, &id).await;
            }
        });
    }
}

#[cfg(test)]
mod tests;
