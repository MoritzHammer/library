//! Liefert den eingebetteten Ordner `web/` aus und setzt Version und Dateiliste in `sw.js` ein.

use axum::{
    body::Body,
    http::{header, HeaderMap, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use rust_embed::RustEmbed;
use sha2::{Digest, Sha256};

/// Prüfsumme über Namen und Inhalt aller Dateien. Ändert sich eine, bekommt jeder Browser die neue Version.
pub fn version<E: RustEmbed>() -> String {
    let mut names: Vec<_> = E::iter().collect();
    names.sort();
    let mut hash = Sha256::new();
    for name in names {
        if let Some(file) = E::get(&name) {
            hash.update(name.as_bytes());
            hash.update(file.metadata.sha256_hash());
        }
    }
    hash.finalize()[..8].iter().map(|b| format!("{b:02x}")).collect()
}

fn shell_list<E: RustEmbed>() -> String {
    let mut urls: Vec<String> = E::iter()
        .filter(|n| n != "sw.js" && n != "index.html")
        .map(|n| format!("/{n}"))
        .collect();
    urls.push("/".into());
    urls.sort();
    serde_json::to_string(&urls).unwrap_or_else(|_| "[]".into())
}

/// Hängt die Version an jede Adresse eines Skripts oder Styles. So bekommt auch ein Browser hinter einem Proxy,
/// der sich `.js` und `.css` ungefragt merkt, nach einem Update nie alte Dateien zur neuen Seite.
fn with_version(text: &str, version: &str) -> String {
    let mut text = text.to_owned();
    for end in [".js'", ".js\"", ".css'", ".css\""] {
        let (name, quote) = end.split_at(end.len() - 1);
        text = text.replace(end, &format!("{name}?v={version}{quote}"));
    }
    text
}

pub async fn serve<E: RustEmbed>(uri: Uri, headers: HeaderMap) -> Response {
    let raw = uri.path().trim_start_matches('/');
    let path = if raw.is_empty() { "index.html" } else { raw };
    let Some(file) = E::get(path) else {
        return (StatusCode::NOT_FOUND, "Nicht gefunden.").into_response();
    };
    let (body, etag) = if path.ends_with(".js") || path == "index.html" {
        let version = version::<E>();
        let text = String::from_utf8_lossy(&file.data)
            .replace("__KIT_VERSION__", &version)
            .replace("'__KIT_SHELL__'", &shell_list::<E>());
        (with_version(&text, &version).into_bytes(), format!("\"{version}\""))
    } else {
        let hex: String = file.metadata.sha256_hash()[..16].iter().map(|b| format!("{b:02x}")).collect();
        (file.data.into_owned(), format!("\"{hex}\""))
    };
    // Seite, Skripte und Styles gehören zusammen: immer nachfragen, sonst laufen alte und neue gemischt.
    let cache = if path.ends_with(".woff2") { "public, max-age=31536000, immutable" } else { "no-cache" };
    let unchanged = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.split(',').any(|t| t.trim().trim_start_matches("W/") == etag));

    let builder = Response::builder().header(header::CACHE_CONTROL, cache).header(header::ETAG, etag);
    let built = if unchanged {
        builder.status(StatusCode::NOT_MODIFIED).body(Body::empty())
    } else {
        let mime = match path.rsplit('.').next() {
            Some("webmanifest") => "application/manifest+json".to_string(),
            _ => mime_guess::from_path(path).first_or_octet_stream().to_string(),
        };
        let mime = if mime.starts_with("text/") || mime.ends_with("json") { format!("{mime}; charset=utf-8") } else { mime };
        builder.header(header::CONTENT_TYPE, mime).body(Body::from(body))
    };
    built.unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}
