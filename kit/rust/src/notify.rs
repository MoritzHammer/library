//! Benachrichtigungen auf zwei Wegen: Push direkt an Browser und Handy, und ntfy. Jeder Nutzer entscheidet selbst über
//! Wege, Themen und Ruhezeit. Push braucht `sw.js` mit `push: true`, Knöpfe brauchen `PUBLIC_URL` und `/ext` am Proxy.

mod send;
mod settings;

use std::{future::Future, pin::Pin, sync::Arc, time::Duration};

use axum::{
    extract::{Path, State},
    http::{header, StatusCode},
    response::IntoResponse,
    routing::{delete, get, post, put},
    Router,
};
use chrono::{Local, NaiveDateTime, Timelike as _};
use serde::{Deserialize, Serialize};
use web_push_native::jwt_simple::algorithms::ES256KeyPair;

use crate::{
    limit::Limit,
    secrets::{fingerprint, key_file},
    AppError, AppResult, CurrentUser, Fetcher, Kit,
};

/// So lange gilt ein Knopf in einer Nachricht.
const LINK_HOURS: i64 = 48;
const LINKS: Limit = Limit { name: "ext-links", max: 30, window: Duration::from_secs(60) };

/// Ein Thema, das jeder Nutzer einzeln abschalten kann, z. B. `erinnerung` und „Erinnerungen“.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct NoticeKind {
    pub key: &'static str,
    pub label: &'static str,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Notice {
    kind: String,
    title: String,
    body: String,
    url: String,
    tag: Option<String>,
    buttons: Vec<Button>,
    once: Option<String>,
    skip_when_quiet: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Button {
    label: String,
    action: String,
    payload: String,
}

impl Notice {
    pub fn new(kind: &'static str, title: impl Into<String>, body: impl Into<String>) -> Self {
        Self { kind: kind.into(), title: title.into(), body: body.into(), url: "/".into(), ..Self::default() }
    }

    /// Ziel beim Antippen, in der App, z. B. `/#/film/7`.
    pub fn url(mut self, path: impl Into<String>) -> Self {
        self.url = path.into();
        self
    }

    /// Eine neue Nachricht mit demselben Kennzeichen ersetzt die alte, statt sich dazuzulegen.
    pub fn tag(mut self, tag: impl Into<String>) -> Self {
        self.tag = Some(tag.into());
        self
    }

    /// Knopf in der Nachricht. `action` ist mit `Notify::action` angemeldet und bekommt `payload`. Höchstens zwei, mehr
    /// zeigen Handys nicht.
    pub fn button(mut self, label: impl Into<String>, action: &'static str, payload: impl Into<String>) -> Self {
        self.buttons.push(Button { label: label.into(), action: action.into(), payload: payload.into() });
        self
    }

    /// Mit demselben Schlüssel bekommt ein Nutzer die Nachricht nur einmal, z. B. `rueckgabe/12/2026-12-27`.
    pub fn once(mut self, key: impl Into<String>) -> Self {
        self.once = Some(key.into());
        self
    }

    /// In der Ruhezeit verwerfen statt danach nachreichen. Für alles, was später nicht mehr stimmt.
    pub fn skip_when_quiet(mut self) -> Self {
        self.skip_when_quiet = true;
        self
    }
}

/// Was aus einer Nachricht wurde.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Delivery {
    pub sent: usize,
    pub failed: usize,
    /// Ruhezeit: kommt danach.
    pub held: bool,
}

type Task<T> = Pin<Box<dyn Future<Output = T> + Send>>;
type Action = Arc<dyn Fn(Kit, CurrentUser, String) -> Task<AppResult<()>> + Send + Sync>;
type Clock = Arc<dyn Fn(Notify, NaiveDateTime) -> Task<anyhow::Result<()>> + Send + Sync>;

#[derive(Clone)]
pub struct Notify {
    kit: Kit,
    fetcher: Fetcher,
    kinds: &'static [NoticeKind],
    actions: Vec<(&'static str, Action)>,
    clocks: Vec<Clock>,
    vapid: Arc<ES256KeyPair>,
}

impl Notify {
    pub fn new(kit: &Kit, kinds: &'static [NoticeKind]) -> anyhow::Result<Self> {
        Self::with_fetcher(kit, kinds, Fetcher::new(kit)?)
    }

    /// Für Tests mit `Fetcher::for_tests`, sonst `new`.
    pub fn with_fetcher(kit: &Kit, kinds: &'static [NoticeKind], fetcher: Fetcher) -> anyhow::Result<Self> {
        let vapid = Arc::new(ES256KeyPair::from_bytes(&key_file(&kit.config.data_dir.join("push.key"))?)?);
        Ok(Self { kit: kit.clone(), fetcher, kinds, actions: Vec::new(), clocks: Vec::new(), vapid })
    }

    /// Was ein Knopf tut. Kommt die Nachricht auf zwei Wegen an, kann er zweimal gedrückt werden: Das zweite Mal darf
    /// nichts kaputt machen, also Zustände setzen statt umschalten.
    pub fn action<F, Fut>(mut self, key: &'static str, work: F) -> Self
    where
        F: Fn(Kit, CurrentUser, String) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = AppResult<()>> + Send + 'static,
    {
        assert!(self.actions.iter().all(|(k, _)| *k != key), "Knopf „{key}“ gibt es schon");
        self.actions.push((key, Arc::new(move |kit, user, payload| Box::pin(work(kit, user, payload)))));
        self
    }

    /// Läuft jede Minute mit der Ortszeit, für Erinnerungen zu einer Uhrzeit. Eine Minute kann ausfallen: Auf „fällig seit“
    /// prüfen, nicht auf „genau jetzt“, und mit `Notice::once` doppelte verhindern.
    pub fn every_minute<F, Fut>(mut self, work: F) -> Self
    where
        F: Fn(Notify, NaiveDateTime) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = anyhow::Result<()>> + Send + 'static,
    {
        self.clocks.push(Arc::new(move |notify, now| Box::pin(work(notify, now))));
        self
    }

    /// Einstellungen des Nutzers, zu den Routen der App unter `/api`.
    pub fn routes(&self) -> Router {
        Router::new()
            .route("/notify", get(settings::show).put(settings::save))
            .route("/notify/ntfy", put(settings::save_ntfy))
            .route("/notify/devices", post(settings::add_device))
            .route("/notify/devices/{id}", delete(settings::remove_device))
            .route("/notify/test", post(settings::test))
            .with_state(self.clone())
    }

    /// Ziel der Knöpfe, mit `ext.open(notify.links())` unter `/ext`.
    pub fn links(&self) -> Router {
        Router::new().route("/do/{token}", post(press)).with_state(self.clone())
    }

    /// Startet die Uhr für Ruhezeiten und `every_minute`. Nur in `main` aufrufen, nicht in Tests.
    pub fn spawn(self) {
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(60 - u64::from(Local::now().second()).min(59))).await;
                // Als eigene Aufgabe, damit ein Absturz darin nicht die Uhr anhält.
                let (notify, now) = (self.clone(), Local::now().naive_local());
                if let Err(err) = tokio::spawn(async move { notify.tick(now).await }).await {
                    tracing::error!(error = ?err, "notification clock crashed");
                }
            }
        });
    }

    /// Ein Schritt der Uhr. `now` ist Ortszeit.
    pub async fn tick(&self, now: NaiveDateTime) {
        if let Err(err) = self.release(now.time()).await {
            tracing::error!(error = ?err, "held notifications could not be sent");
        }
        for clock in &self.clocks {
            if let Err(err) = clock(self.clone(), now).await {
                tracing::error!(error = ?err, "notification task failed");
            }
        }
    }

    /// Im Hintergrund senden, damit niemand auf einen langsamen Dienst wartet. Fehler stehen im Log.
    pub fn send_later(&self, user_id: i64, notice: Notice) {
        let notify = self.clone();
        tokio::spawn(async move {
            if let Err(err) = notify.send(user_id, notice).await {
                tracing::error!(error = ?err, "notification not sent");
            }
        });
    }
}

/// Ohne Anmeldung: Der Link ist die Berechtigung. Er gilt einmal, für genau eine Aktion.
async fn press(State(notify): State<Notify>, axum::Extension(sender): axum::Extension<crate::ext::Sender>, Path(token): Path<String>) -> impl IntoResponse {
    // Die Web-App von ntfy ruft den Link von ihrer eigenen Adresse aus auf.
    ([(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")], run_link(&notify, sender, &token).await)
}

async fn run_link(notify: &Notify, sender: crate::ext::Sender, token: &str) -> AppResult<StatusCode> {
    notify.kit.limiter.hit(LINKS, Some(sender.0))?;
    let hash = fingerprint(token);
    let found: Option<(i64, String, String, i64)> =
        sqlx::query_as("DELETE FROM kit_links WHERE hash = ? AND expires_at > unixepoch() RETURNING user_id, action, payload, expires_at")
            .bind(&hash)
            .fetch_optional(&notify.kit.db)
            .await?;
    let gone = || AppError::Forbidden("Der Knopf gilt nicht mehr. Bitte öffne die App.".into());
    let (user_id, key, payload, expires_at) = found.ok_or_else(gone)?;
    let (_, work) = notify.actions.iter().find(|(k, _)| *k == key).ok_or_else(gone)?;
    let (username, display_name) = sqlx::query_as("SELECT username, display_name FROM users WHERE id = ?").bind(user_id).fetch_one(&notify.kit.db).await?;
    let user = CurrentUser { id: user_id, username, display_name };
    if let Err(err) = work(notify.kit.clone(), user, payload.clone()).await {
        // Nicht geklappt: Der Knopf darf noch einmal gedrückt werden.
        sqlx::query("INSERT INTO kit_links (hash, user_id, action, payload, expires_at) VALUES (?, ?, ?, ?, ?)")
            .bind(&hash)
            .bind(user_id)
            .bind(&key)
            .bind(&payload)
            .bind(expires_at)
            .execute(&notify.kit.db)
            .await?;
        return Err(err);
    }
    Ok(StatusCode::NO_CONTENT)
}
