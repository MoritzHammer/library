use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

pub type AppResult<T> = Result<T, AppError>;

/// Fehler der API. Texte sieht der Nutzer, interne Details stehen nur im Log.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Nicht gefunden.")]
    NotFound,
    #[error("{0}")]
    BadRequest(String),
    #[error("{0}")]
    Unauthorized(String),
    #[error("{0}")]
    Forbidden(String),
    #[error("{0}")]
    Conflict(String),
    #[error("{0}")]
    TooMany(String),
    /// Ein fremder Dienst (z. B. eine Film-Datenbank) antwortet nicht wie erwartet.
    #[error("{0}")]
    Upstream(String),
    #[error("Interner Fehler. Details stehen im Container-Log.")]
    Internal(anyhow::Error),
}

impl AppError {
    pub fn bad(msg: impl Into<String>) -> Self {
        Self::BadRequest(msg.into())
    }
}

macro_rules! internal_from {
    ($($t:ty),+) => { $(impl From<$t> for AppError {
        fn from(err: $t) -> Self {
            Self::Internal(err.into())
        }
    })+ };
}
internal_from!(anyhow::Error, sqlx::Error, std::io::Error, serde_json::Error, tokio::task::JoinError);

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, code) = match &self {
            Self::NotFound => (StatusCode::NOT_FOUND, "not_found"),
            Self::BadRequest(_) => (StatusCode::BAD_REQUEST, "bad_request"),
            Self::Unauthorized(_) => (StatusCode::UNAUTHORIZED, "unauthorized"),
            Self::Forbidden(_) => (StatusCode::FORBIDDEN, "forbidden"),
            Self::Conflict(_) => (StatusCode::CONFLICT, "conflict"),
            Self::TooMany(_) => (StatusCode::TOO_MANY_REQUESTS, "too_many"),
            Self::Upstream(_) => (StatusCode::BAD_GATEWAY, "upstream"),
            Self::Internal(err) => {
                tracing::error!(error = ?err, "internal error");
                (StatusCode::INTERNAL_SERVER_ERROR, "internal")
            }
        };
        (status, Json(json!({ "error": code, "message": self.to_string() }))).into_response()
    }
}
