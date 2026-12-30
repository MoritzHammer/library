//! Zustellen: Themen, Ruhezeit, dann ntfy und jedes Gerät.

use base64ct::{Base64UrlUnpadded, Encoding};
use chrono::{Local, NaiveTime};
use reqwest::{Method, StatusCode};
use serde_json::{json, Value};
use web_push_native::{p256::PublicKey, WebPushBuilder};

use super::{Button, Delivery, Notice, Notify, LINK_HOURS};
use crate::{
    begin_write,
    fetch::{Access, Call},
    secrets::{fingerprint, token},
    AppResult,
};

/// Rückfall für den Absender im Push. Apple lehnt Angaben wie `localhost` ab.
const CONTACT: &str = "mailto:kit@example.org";

#[derive(Default, sqlx::FromRow)]
pub(super) struct Prefs {
    pub muted: String,
    pub quiet_from: Option<String>,
    pub quiet_to: Option<String>,
    pub ntfy_server: Option<String>,
    pub ntfy_topic: Option<String>,
    pub ntfy_token: Option<String>,
}

impl Prefs {
    fn quiet(&self, now: NaiveTime) -> bool {
        let time = |t: &Option<String>| NaiveTime::parse_from_str(t.as_deref()?, "%H:%M").ok();
        match (time(&self.quiet_from), time(&self.quiet_to)) {
            (Some(from), Some(to)) if from <= to => from <= now && now < to,
            // Über Mitternacht
            (Some(from), Some(to)) => now >= from || now < to,
            _ => false,
        }
    }
}

#[derive(sqlx::FromRow)]
struct Device {
    id: String,
    endpoint: String,
    p256dh: String,
    auth: String,
}

pub(super) fn purpose(user_id: i64) -> String {
    format!("ntfy/{user_id}")
}

/// Die Angaben eines Browsers, geprüft und bereit zum Verschlüsseln.
pub(super) fn recipient(endpoint: &str, p256dh: &str, auth: &str) -> anyhow::Result<WebPushBuilder> {
    let decode = |s: &str| Base64UrlUnpadded::decode_vec(s.trim_end_matches('=')).map_err(|_| anyhow::anyhow!("kein Base64"));
    let auth = decode(auth)?.try_into().map_err(|_| anyhow::anyhow!("auth hat die falsche Länge"))?;
    Ok(WebPushBuilder::new(endpoint.parse()?, PublicKey::from_sec1_bytes(&decode(p256dh)?)?, auth))
}

impl Notify {
    pub(super) async fn prefs(&self, user_id: i64) -> AppResult<Prefs> {
        Ok(sqlx::query_as("SELECT muted, quiet_from, quiet_to, ntfy_server, ntfy_topic, ntfy_token FROM kit_notify WHERE user_id = ?")
            .bind(user_id)
            .fetch_optional(&self.kit.db)
            .await?
            .unwrap_or_default())
    }

    /// Schickt eine Nachricht auf allen Wegen des Nutzers. Abgeschaltete Themen und schon Gesendetes ergeben null.
    pub async fn send(&self, user_id: i64, notice: Notice) -> AppResult<Delivery> {
        self.send_at(user_id, notice, Local::now().time()).await
    }

    /// Wie `send`, mit fester Uhrzeit für Tests der Ruhezeit.
    pub async fn send_at(&self, user_id: i64, notice: Notice, now: NaiveTime) -> AppResult<Delivery> {
        if !self.kinds.iter().any(|k| k.key == notice.kind) {
            return Err(anyhow::anyhow!("Thema „{}“ ist nicht angemeldet", notice.kind).into());
        }
        let prefs = self.prefs(user_id).await?;
        if prefs.muted.split(' ').any(|k| k == notice.kind) {
            return Ok(Delivery::default());
        }
        let quiet = prefs.quiet(now);
        if quiet && notice.skip_when_quiet {
            return Ok(Delivery::default());
        }
        if let Some(key) = &notice.once {
            let fresh = sqlx::query("INSERT OR IGNORE INTO kit_notified (user_id, key) VALUES (?, ?)").bind(user_id).bind(key).execute(&self.kit.db).await?;
            if fresh.rows_affected() == 0 {
                return Ok(Delivery::default());
            }
        }
        if quiet {
            self.hold(user_id, &notice).await?;
            return Ok(Delivery { held: true, ..Delivery::default() });
        }
        let done = self.deliver(user_id, &prefs, &notice).await?;
        if done.sent == 0 && done.failed > 0 {
            if let Some(key) = &notice.once {
                // Nichts kam an, also darf es die App noch einmal versuchen.
                sqlx::query("DELETE FROM kit_notified WHERE user_id = ? AND key = ?").bind(user_id).bind(key).execute(&self.kit.db).await?;
            }
        }
        Ok(done)
    }

    async fn hold(&self, user_id: i64, notice: &Notice) -> AppResult<()> {
        let mut tx = begin_write(&self.kit.db).await?;
        sqlx::query("DELETE FROM kit_held WHERE user_id = ? AND tag = ?").bind(user_id).bind(&notice.tag).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO kit_held (user_id, tag, notice) VALUES (?, ?, ?)")
            .bind(user_id)
            .bind(&notice.tag)
            .bind(serde_json::to_string(notice)?)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Reicht nach, was in der Ruhezeit liegen blieb.
    pub(super) async fn release(&self, now: NaiveTime) -> AppResult<()> {
        let users: Vec<i64> = sqlx::query_scalar("SELECT DISTINCT user_id FROM kit_held").fetch_all(&self.kit.db).await?;
        for user_id in users {
            let prefs = self.prefs(user_id).await?;
            if prefs.quiet(now) {
                continue;
            }
            // Erst wegnehmen, dann senden: lieber einmal verloren als jede Minute doppelt.
            let held: Vec<String> = sqlx::query_scalar("DELETE FROM kit_held WHERE user_id = ? RETURNING notice").bind(user_id).fetch_all(&self.kit.db).await?;
            for raw in held {
                let notice: Notice = serde_json::from_str(&raw)?;
                if !prefs.muted.split(' ').any(|k| k == notice.kind) {
                    self.deliver(user_id, &prefs, &notice).await?;
                }
            }
        }
        Ok(())
    }

    pub(super) async fn deliver(&self, user_id: i64, prefs: &Prefs, notice: &Notice) -> AppResult<Delivery> {
        let devices: Vec<Device> = sqlx::query_as("SELECT id, endpoint, p256dh, auth FROM kit_devices WHERE user_id = ?").bind(user_id).fetch_all(&self.kit.db).await?;
        // Alle Wege gleichzeitig, damit ein langsamer Dienst die anderen nicht aufhält.
        let mut ways = tokio::task::JoinSet::new();
        if let Some(topic) = prefs.ntfy_topic.clone() {
            let body = self.ntfy_message(user_id, &topic, notice).await?;
            let server = prefs.ntfy_server.clone().unwrap_or_else(|| self.ntfy_default());
            let access = prefs.ntfy_token.as_deref().map(|t| self.kit.secrets.open(&purpose(user_id), t));
            let notify = self.clone();
            ways.spawn(async move { notify.post_ntfy(&server, access.transpose()?, body).await });
        }
        for device in devices {
            let body = self.push_message(user_id, notice).await?;
            let notify = self.clone();
            ways.spawn(async move { notify.post_push(device, body).await });
        }
        let mut done = Delivery::default();
        while let Some(result) = ways.join_next().await {
            match result.map_err(anyhow::Error::from).and_then(|r| r) {
                Ok(true) => done.sent += 1,
                Ok(false) => {} // Das Gerät gibt es nicht mehr.
                Err(err) => {
                    tracing::warn!(error = ?err, "notification not delivered");
                    done.failed += 1;
                }
            }
        }
        Ok(done)
    }

    pub(super) fn ntfy_default(&self) -> String {
        self.kit.config.ntfy_url.clone().unwrap_or_else(|| "https://ntfy.sh".into())
    }

    /// Eigene Links je Weg. In der Datenbank steht nur ihr Fingerabdruck.
    async fn new_links(&self, user_id: i64, buttons: &[Button]) -> AppResult<Vec<(String, String)>> {
        let mut out = Vec::new();
        for b in buttons.iter().take(2) {
            if !self.actions.iter().any(|(key, _)| *key == b.action) {
                return Err(anyhow::anyhow!("Knopf „{}“ ist nicht angemeldet", b.action).into());
            }
            let token = token()?;
            sqlx::query("INSERT INTO kit_links (hash, user_id, action, payload, expires_at) VALUES (?, ?, ?, ?, unixepoch() + ? * 3600)")
                .bind(fingerprint(&token))
                .bind(user_id)
                .bind(&b.action)
                .bind(&b.payload)
                .bind(LINK_HOURS)
                .execute(&self.kit.db)
                .await?;
            out.push((b.label.clone(), format!("/ext/do/{token}")));
        }
        Ok(out)
    }

    async fn ntfy_message(&self, user_id: i64, topic: &str, notice: &Notice) -> AppResult<Value> {
        let mut msg = json!({ "topic": topic, "title": cut(&notice.title, 120), "message": cut(&notice.body, 600) });
        // Ohne PUBLIC_URL weiß ntfy nicht, wo die App liegt.
        if let Some(base) = &self.kit.config.public_url {
            msg["click"] = json!(format!("{base}{}", notice.url));
            let links = self.new_links(user_id, &notice.buttons).await?;
            let button = |(label, path)| json!({ "action": "http", "label": label, "url": format!("{base}{path}"), "method": "POST", "clear": true });
            msg["actions"] = links.into_iter().map(button).collect();
        }
        Ok(msg)
    }

    async fn push_message(&self, user_id: i64, notice: &Notice) -> AppResult<Value> {
        let links = self.new_links(user_id, &notice.buttons).await?;
        let buttons: Vec<Value> = links.into_iter().map(|(label, path)| json!({ "label": label, "path": path })).collect();
        Ok(json!({ "title": cut(&notice.title, 120), "body": cut(&notice.body, 600), "url": notice.url, "tag": notice.tag, "buttons": buttons }))
    }

    async fn post_ntfy(&self, server: &str, token: Option<String>, body: Value) -> anyhow::Result<bool> {
        let access = token.as_deref().map_or(Access::None, Access::Bearer);
        let headers = [("content-type", "application/json")];
        let answer = self.fetcher.send(Call { access, headers: &headers, body: serde_json::to_vec(&body)?, ..Call::new(Method::POST, server) }).await?;
        anyhow::ensure!(answer.status.is_success(), "ntfy antwortet mit {}", answer.status);
        Ok(true)
    }

    async fn post_push(&self, device: Device, body: Value) -> anyhow::Result<bool> {
        let contact = self.kit.config.public_url.as_deref().filter(|u| u.starts_with("https://")).unwrap_or(CONTACT);
        let sealed = recipient(&device.endpoint, &device.p256dh, &device.auth)?.with_vapid(&self.vapid, contact).build(serde_json::to_vec(&body)?)?;
        let (parts, body) = sealed.into_parts();
        // Die Länge setzt der Abruf selbst.
        let headers: Vec<(&str, &str)> = parts.headers.iter().filter(|(k, _)| *k != "content-length").filter_map(|(k, v)| Some((k.as_str(), v.to_str().ok()?))).collect();
        let answer = self.fetcher.send(Call { headers: &headers, body, ..Call::new(Method::POST, &device.endpoint) }).await?;
        match answer.status {
            status if status.is_success() => Ok(true),
            StatusCode::NOT_FOUND | StatusCode::GONE => {
                sqlx::query("DELETE FROM kit_devices WHERE id = ?").bind(&device.id).execute(&self.kit.db).await?;
                Ok(false)
            }
            status => anyhow::bail!("Push-Dienst antwortet mit {status}: {}", cut(&String::from_utf8_lossy(&answer.body), 200)),
        }
    }
}

fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    text.chars().take(max - 1).chain(['…']).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ruhezeit_auch_ueber_mitternacht() {
        let quiet = |from: &str, to: &str, now: &str| {
            Prefs { quiet_from: Some(from.into()), quiet_to: Some(to.into()), ..Prefs::default() }.quiet(NaiveTime::parse_from_str(now, "%H:%M").unwrap())
        };
        for (from, to, now, want) in [
            ("22:00", "07:00", "21:59", false), ("22:00", "07:00", "22:00", true), ("22:00", "07:00", "06:59", true), ("22:00", "07:00", "07:00", false),
            ("13:00", "15:00", "14:00", true), ("13:00", "15:00", "15:00", false),
        ] {
            assert_eq!(quiet(from, to, now), want, "{from} {to} {now}");
        }
        assert!(!Prefs::default().quiet(NaiveTime::MIN));
    }
}
