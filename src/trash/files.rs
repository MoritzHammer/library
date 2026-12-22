//! Dateien im Papierkorb. Der Ordner spiegelt DATA_DIR: trash/{id}/books/… und trash/{id}/covers/….

use std::path::{Path, PathBuf};

use crate::{error::AppResult, state::AppState};

fn root(state: &AppState) -> PathBuf {
    state.config.data_dir.join("trash")
}

fn move_file(from: &Path, to: &Path) -> std::io::Result<()> {
    if let Some(dir) = to.parent() {
        std::fs::create_dir_all(dir)?;
    }
    if std::fs::rename(from, to).is_err() {
        std::fs::copy(from, to)?;
        std::fs::remove_file(from)?;
    }
    Ok(())
}

/// Verschiebt die genannten Buchdateien und das Cover von `book_id` in den Papierkorb.
/// Fehler werden nur protokolliert: Der Datensatz ist dann schon gelöscht, eine liegengebliebene
/// Datei landet beim nächtlichen Integritätscheck in der Quarantäne.
pub(super) async fn stash(state: &AppState, trash_id: &str, book_id: &str, paths: &[String]) {
    let base = root(state).join(trash_id);
    let books = state.config.books_dir();
    let mut moves: Vec<(PathBuf, PathBuf)> =
        paths.iter().map(|p| (books.join(p), base.join("books").join(p))).collect();
    for thumb in [false, true] {
        let from = crate::covers::cover_path(state, book_id, thumb);
        if let Some(name) = from.file_name() {
            let to = base.join("covers").join(name);
            moves.push((from, to));
        }
    }
    let _ = tokio::task::spawn_blocking(move || {
        for (from, to) in &moves {
            if from.is_file() {
                if let Err(err) = move_file(from, to) {
                    tracing::warn!(error = %err, path = %from.display(), "could not move file to trash");
                }
            }
        }
        // `remove_dir` entfernt nur leere Ordner: Dort können Dateien liegen, die zu einem anderen Buch gehören.
        for (from, _) in &moves {
            for dir in from.ancestors().skip(1).take_while(|d| d.starts_with(&books) && *d != books) {
                let _ = std::fs::remove_dir(dir);
            }
        }
    })
    .await;
}

fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = entry.path();
        if p.is_dir() {
            walk(&p, out);
        } else {
            out.push(p);
        }
    }
}

/// Legt alle Dateien zurück an ihren alten Platz. Gibt die Verschiebungen zurück (für `undo`).
pub(super) async fn unstash(state: &AppState, trash_id: &str) -> AppResult<Vec<(PathBuf, PathBuf)>> {
    let base = root(state).join(trash_id);
    let data = state.config.data_dir.clone();
    tokio::task::spawn_blocking(move || {
        let mut files = Vec::new();
        walk(&base, &mut files);
        let mut done: Vec<(PathBuf, PathBuf)> = Vec::new();
        for from in files {
            let Ok(rel) = from.strip_prefix(&base) else { continue };
            let to = data.join(rel);
            if let Err(err) = move_file(&from, &to) {
                undo(&done);
                return Err(err.into());
            }
            done.push((from, to));
        }
        Ok(done)
    })
    .await?
}

/// Macht `unstash` rückgängig, wenn die Transaktion danach scheitert.
pub(super) fn undo(moves: &[(PathBuf, PathBuf)]) {
    for (trash, live) in moves {
        let _ = move_file(live, trash);
    }
}

pub(super) async fn remove(state: &AppState, trash_id: &str) {
    let _ = tokio::fs::remove_dir_all(root(state).join(trash_id)).await;
}

pub(super) async fn remove_unknown(state: &AppState, known: &[String]) {
    let Ok(mut dirs) = tokio::fs::read_dir(root(state)).await else { return };
    while let Ok(Some(entry)) = dirs.next_entry().await {
        let name = entry.file_name().to_string_lossy().to_string();
        if !known.contains(&name) {
            let _ = tokio::fs::remove_dir_all(entry.path()).await;
        }
    }
}
