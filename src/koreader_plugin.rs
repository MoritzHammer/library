//! KOReader-Plugin: ZIP für die Erstinstallation und signiertes Update für installierte Plugins.
//!
//! KOReader prüft keine HTTPS-Zertifikate. Das Plugin nimmt ein Update deshalb nur an, wenn die Signatur
//! (HMAC-SHA256 mit dem MD5 des persönlichen Sync-Tokens, also dem, was KOReader als `userkey` speichert) passt.

use axum::{
    extract::{Query, State},
    http::header,
    Json,
};
use md5::Md5;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{
    error::{AppError, AppResult},
    state::AppState,
    util::new_id,
};

const META_LUA: &str = include_str!("../deploy/koreader/library-highlights.koplugin/_meta.lua");
const MAIN_LUA: &str = include_str!("../deploy/koreader/library-highlights.koplugin/main.lua");
const README_MD: &str = include_str!("../deploy/koreader/library-highlights.koplugin/README.md");

/// Inhalt des ZIP-Archivs.
pub const ZIP_FILES: [(&str, &str); 3] = [
    ("library-highlights.koplugin/_meta.lua", META_LUA),
    ("library-highlights.koplugin/main.lua", MAIN_LUA),
    ("library-highlights.koplugin/README.md", README_MD),
];

/// Reihenfolge wie `PLUGIN_FILES` in main.lua, sie ist Teil der Signatur.
const UPDATE_FILES: [(&str, &str); 2] = [("main.lua", MAIN_LUA), ("_meta.lua", META_LUA)];

/// Version aus `_meta.lua`, der einzigen Stelle, an der sie steht.
pub fn version() -> &'static str {
    META_LUA
        .split_once("version = \"")
        .and_then(|(_, rest)| rest.split_once('"'))
        .map(|(v, _)| v)
        .unwrap_or("0")
}

fn hmac_sha256(key: &[u8], message: &[u8]) -> String {
    const BLOCK: usize = 64;
    let mut k = [0u8; BLOCK];
    if key.len() > BLOCK {
        k[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let pad = |x: u8| k.map(|b| b ^ x);
    let inner = Sha256::new().chain_update(pad(0x36)).chain_update(message).finalize();
    hex::encode(Sha256::new().chain_update(pad(0x5c)).chain_update(inner).finalize())
}

fn signed_message(nonce: &str, version: &str) -> String {
    let mut parts = vec![nonce.to_string(), version.to_string()];
    parts.extend(UPDATE_FILES.iter().map(|(name, body)| format!("{name}:{}:{body}", body.len())));
    parts.join("\n")
}

#[derive(Deserialize)]
pub struct UpdateQuery {
    nonce: String,
    user: String,
}

/// Ohne Anmeldung erreichbar: Der Inhalt ist öffentlich, geschützt ist nur seine Echtheit.
pub async fn update(
    State(state): State<AppState>,
    Query(q): Query<UpdateQuery>,
) -> AppResult<([(header::HeaderName, &'static str); 1], Json<Value>)> {
    if q.nonce.len() != 32 || !q.nonce.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::bad("Ungültige Anfrage."));
    }
    let token: Option<Option<String>> =
        sqlx::query_scalar("SELECT sync_token FROM users WHERE username = ? COLLATE NOCASE")
            .bind(q.user.trim())
            .fetch_optional(&state.db)
            .await?;
    // Unbekannte Namen bekommen eine wertlose Signatur, damit sich Nutzer nicht erraten lassen.
    let token = token.flatten().filter(|t| !t.trim().is_empty()).unwrap_or_else(new_id);
    let userkey = hex::encode(Md5::digest(token.trim().as_bytes()));
    let signature = hmac_sha256(userkey.as_bytes(), signed_message(&q.nonce, version()).as_bytes());
    let files: serde_json::Map<String, Value> =
        UPDATE_FILES.iter().map(|(name, body)| (name.to_string(), json!(body))).collect();
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({ "version": version(), "files": files, "signature": signature })),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hmac_matches_rfc4231() {
        assert_eq!(
            hmac_sha256(b"Jefe", b"what do ya want for nothing?"),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );
        assert_eq!(
            hmac_sha256(&[0xaa; 131], b"Test Using Larger Than Block-Size Key - Hash Key First"),
            "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
        );
    }

    #[test]
    fn version_is_read_from_meta() {
        assert!(version().split('.').count() == 3 && version().split('.').all(|p| p.parse::<u32>().is_ok()), "{}", version());
    }

    #[tokio::test]
    async fn update_is_signed_with_the_personal_key() {
        let (state, uid) = crate::test_support::test_state("ko_plugin").await;
        let name: String =
            sqlx::query_scalar("SELECT username FROM users WHERE id = ?").bind(uid).fetch_one(&state.db).await.unwrap();
        let token = crate::activity::ensure_user_sync_token(&state.db, uid).await.unwrap();
        let nonce = "0123456789abcdef0123456789abcdef";
        let get = |user: &str, nonce: &str| {
            update(State(state.clone()), Query(UpdateQuery { nonce: nonce.into(), user: user.into() }))
        };
        let key = hex::encode(Md5::digest(token.as_bytes()));
        let expected = hmac_sha256(key.as_bytes(), signed_message(nonce, version()).as_bytes());
        let (_, Json(body)) = get(&name, nonce).await.unwrap();
        assert_eq!(body["signature"], expected);
        assert_eq!(body["files"]["main.lua"], MAIN_LUA);
        assert!(!body.to_string().contains(&token) && !body.to_string().contains(&key));

        let (_, Json(other)) = get("gibtesnicht", nonce).await.unwrap();
        assert_ne!(other["signature"], expected);
        assert!(get(&name, "kurz").await.is_err());
    }
}
