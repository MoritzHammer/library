//! Was ein Nutzer einstellt: Themen, Ruhezeit, ntfy und Geräte.

use axum::{extract::{Path, State}, http::StatusCode, Json};
use base64ct::{Base64UrlUnpadded, Encoding};
use chrono::NaiveTime;
use reqwest::Url;
use serde::Deserialize;
use serde_json::{json, Value};
use web_push_native::jwt_simple::algorithms::ECDSAP256KeyPairLike as _;

use super::{send::{purpose, recipient}, Delivery, Notice, Notify};
use crate::{secrets::fingerprint, AppError, AppResult, CurrentUser};

const MAX_DEVICES: i64 = 10;
/// Push-Dienste der verbreiteten Browser. Andere Adressen lehnt der Server ab, sonst riefe er für jeden alles auf.
const PUSH_HOSTS: [&str; 4] = ["googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];

pub(super) async fn show(State(notify): State<Notify>, user: CurrentUser) -> AppResult<Json<Value>> {
    let prefs = notify.prefs(user.id).await?;
    let devices: Vec<(String, String, i64)> =
        sqlx::query_as("SELECT id, name, created_at FROM kit_devices WHERE user_id = ? ORDER BY created_at, id").bind(user.id).fetch_all(&notify.kit.db).await?;
    let public = notify.vapid.key_pair().public_key().to_bytes_uncompressed();
    Ok(Json(json!({
        "push_key": Base64UrlUnpadded::encode_string(public.as_ref()),
        "devices": devices.into_iter().map(|(id, name, at)| json!({ "id": id, "name": name, "created_at": at })).collect::<Vec<_>>(),
        "kinds": notify.kinds.iter().map(|k| json!({ "key": k.key, "label": k.label, "on": !prefs.muted.split(' ').any(|m| m == k.key) })).collect::<Vec<_>>(),
        "quiet_from": prefs.quiet_from,
        "quiet_to": prefs.quiet_to,
        // Der Zugang selbst verlässt den Server nie.
        "ntfy": { "server": prefs.ntfy_server.unwrap_or_else(|| notify.ntfy_default()), "topic": prefs.ntfy_topic, "has_token": prefs.ntfy_token.is_some() },
    })))
}

#[derive(Deserialize)]
pub(super) struct Input {
    /// Schlüssel der abgeschalteten Themen.
    muted: Vec<String>,
    quiet_from: Option<String>,
    quiet_to: Option<String>,
}

pub(super) async fn save(State(notify): State<Notify>, user: CurrentUser, Json(input): Json<Input>) -> AppResult<StatusCode> {
    let time = |raw: Option<String>| match raw.filter(|r| !r.is_empty()) {
        None => Ok(None),
        Some(raw) => NaiveTime::parse_from_str(&raw, "%H:%M").map(|t| Some(t.format("%H:%M").to_string())).map_err(|_| AppError::bad("Uhrzeiten haben die Form 22:00.")),
    };
    let (from, to) = (time(input.quiet_from)?, time(input.quiet_to)?);
    if from.is_some() != to.is_some() || (from.is_some() && from == to) {
        return Err(AppError::bad("Die Ruhezeit braucht einen Anfang und ein anderes Ende."));
    }
    let muted: Vec<_> = notify.kinds.iter().map(|k| k.key).filter(|k| input.muted.iter().any(|m| m == k)).collect();
    sqlx::query(
        "INSERT INTO kit_notify (user_id, muted, quiet_from, quiet_to) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(user_id) DO UPDATE SET muted = ?2, quiet_from = ?3, quiet_to = ?4",
    )
    .bind(user.id)
    .bind(muted.join(" "))
    .bind(from)
    .bind(to)
    .execute(&notify.kit.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub(super) struct Ntfy {
    server: String,
    /// Leer schaltet ntfy ab.
    topic: String,
    /// Fehlt er, bleibt der gespeicherte, solange der Server derselbe ist. Leer löscht ihn.
    token: Option<String>,
}

pub(super) async fn save_ntfy(State(notify): State<Notify>, user: CurrentUser, Json(input): Json<Ntfy>) -> AppResult<StatusCode> {
    let topic = input.topic.trim();
    if topic.is_empty() {
        sqlx::query("UPDATE kit_notify SET ntfy_server = NULL, ntfy_topic = NULL, ntfy_token = NULL WHERE user_id = ?").bind(user.id).execute(&notify.kit.db).await?;
        return Ok(StatusCode::NO_CONTENT);
    }
    if topic.len() > 64 || !topic.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
        return Err(AppError::bad("Das Thema darf nur Buchstaben ohne Umlaute, Ziffern, - und _ enthalten, höchstens 64."));
    }
    let server = input.server.trim().trim_end_matches('/');
    notify.fetcher.check(server)?;
    if Url::parse(server).is_ok_and(|u| !u.username().is_empty() || u.password().is_some() || u.query().is_some() || u.fragment().is_some()) {
        return Err(AppError::bad("Gib nur die Adresse des Servers an, den Zugang extra."));
    }
    let known = notify.prefs(user.id).await?;
    let token = match input.token.as_deref().map(str::trim) {
        Some("") => None,
        Some(new) => Some(notify.kit.secrets.seal(&purpose(user.id), new)?),
        // Der Zugang des einen Servers geht den anderen nichts an.
        None => known.ntfy_token.filter(|_| known.ntfy_server.as_deref() == Some(server)),
    };
    sqlx::query(
        "INSERT INTO kit_notify (user_id, ntfy_server, ntfy_topic, ntfy_token) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(user_id) DO UPDATE SET ntfy_server = ?2, ntfy_topic = ?3, ntfy_token = ?4",
    )
    .bind(user.id)
    .bind(server)
    .bind(topic)
    .bind(token)
    .execute(&notify.kit.db)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `PushSubscription.toJSON()` des Browsers und ein Name für die Liste.
#[derive(Deserialize)]
pub(super) struct NewDevice {
    name: String,
    endpoint: String,
    keys: Keys,
}

#[derive(Deserialize)]
struct Keys {
    p256dh: String,
    auth: String,
}

fn push_service(endpoint: &str) -> bool {
    Url::parse(endpoint).is_ok_and(|url| {
        let host = url.host_str().unwrap_or_default();
        url.scheme() == "https" && url.port().is_none() && url.username().is_empty() && PUSH_HOSTS.iter().any(|h| host.strip_suffix(h).is_some_and(|rest| rest.is_empty() || rest.ends_with('.')))
    })
}

pub(super) async fn add_device(State(notify): State<Notify>, user: CurrentUser, Json(input): Json<NewDevice>) -> AppResult<StatusCode> {
    if input.endpoint.len() > 1000 || (notify.fetcher.is_strict() && !push_service(&input.endpoint)) {
        return Err(AppError::bad("Diesen Push-Dienst kennt die App nicht."));
    }
    recipient(&input.endpoint, &input.keys.p256dh, &input.keys.auth).map_err(|_| AppError::bad("Die Angaben des Browsers sind unvollständig."))?;
    let name: String = input.name.trim().chars().take(60).collect();
    // Meldet sich jemand anderes auf demselben Gerät an, gehört es ab dann ihm.
    let done = sqlx::query(
        "INSERT INTO kit_devices (id, user_id, name, endpoint, p256dh, auth) SELECT ?1, ?2, ?3, ?4, ?5, ?6
         WHERE (SELECT COUNT(*) FROM kit_devices WHERE user_id = ?2 AND id <> ?1) < ?7
         ON CONFLICT(id) DO UPDATE SET user_id = ?2, name = ?3, p256dh = ?5, auth = ?6",
    )
    .bind(fingerprint(&input.endpoint))
    .bind(user.id)
    .bind(if name.is_empty() { "Gerät" } else { &name })
    .bind(&input.endpoint)
    .bind(&input.keys.p256dh)
    .bind(&input.keys.auth)
    .bind(MAX_DEVICES)
    .execute(&notify.kit.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::bad(format!("Mehr als {MAX_DEVICES} Geräte gehen nicht. Entferne zuerst ein altes.")));
    }
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn remove_device(State(notify): State<Notify>, user: CurrentUser, Path(id): Path<String>) -> AppResult<StatusCode> {
    let done = sqlx::query("DELETE FROM kit_devices WHERE id = ? AND user_id = ?").bind(id).bind(user.id).execute(&notify.kit.db).await?;
    if done.rows_affected() == 0 { Err(AppError::NotFound) } else { Ok(StatusCode::NO_CONTENT) }
}

/// Geht auch in der Ruhezeit: Wer auf „Testen“ drückt, will sie sofort sehen.
pub(super) async fn test(State(notify): State<Notify>, user: CurrentUser) -> AppResult<Json<Delivery>> {
    let prefs = notify.prefs(user.id).await?;
    let notice = Notice { title: "Es funktioniert".into(), body: "So kommen Benachrichtigungen bei dir an.".into(), url: "/".into(), tag: Some("test".into()), ..Notice::default() };
    Ok(Json(notify.deliver(user.id, &prefs, &notice).await?))
}

#[cfg(test)]
mod tests {
    use super::push_service;

    #[test]
    fn nur_bekannte_push_dienste() {
        for ok in ["https://fcm.googleapis.com/fcm/send/a", "https://updates.push.services.mozilla.com/wpush/v2/a", "https://web.push.apple.com/a", "https://db5p.notify.windows.com/w/?token=a"] {
            assert!(push_service(ok), "{ok}");
        }
        for bad in ["http://fcm.googleapis.com/a", "https://evilgoogleapis.com/a", "https://googleapis.com.example.org/a", "https://x@fcm.googleapis.com/a", "https://fcm.googleapis.com:8443/a", "https://127.0.0.1/a"] {
            assert!(!push_service(bad), "{bad}");
        }
    }
}
