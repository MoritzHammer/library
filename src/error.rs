use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

pub type AppResult<T> = Result<T, AppError>;

/// Errors returned by handlers. Messages are user-facing (German UI).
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
    #[error("{message}")]
    Conflict { message: String, existing_id: Option<String> },
    #[error("{0}")]
    Upstream(String),
    #[error("{message}")]
    Blocked { message: String, url: Option<String> },
    #[error("{0}")]
    TooManyRequests(String),
    #[error("{0}")]
    NotConfigured(String),
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl AppError {
    pub fn bad(msg: impl Into<String>) -> Self {
        Self::BadRequest(msg.into())
    }

    /// Message safe to show to the user (internal details are logged, not returned).
    pub fn user_message(&self) -> String {
        match self {
            Self::Internal(err) => {
                tracing::error!(error = ?err, "internal error");
                "Interner Fehler. Details stehen im Container-Log.".into()
            }
            other => other.to_string(),
        }
    }
}

impl From<sqlx::Error> for AppError {
    fn from(err: sqlx::Error) -> Self {
        Self::Internal(err.into())
    }
}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        Self::Internal(err.into())
    }
}

impl From<tokio::task::JoinError> for AppError {
    fn from(err: tokio::task::JoinError) -> Self {
        Self::Internal(err.into())
    }
}

impl From<reqwest::Error> for AppError {
    fn from(err: reqwest::Error) -> Self {
        tracing::warn!(error = %err, "upstream request failed");
        if err.is_timeout() {
            Self::Upstream("Der externe Dienst hat nicht rechtzeitig geantwortet.".into())
        } else if let Some(status) = err.status() {
            Self::Upstream(format!("Der externe Dienst antwortete mit Status {}.", status.as_u16()))
        } else {
            Self::Upstream("Der externe Dienst ist nicht erreichbar.".into())
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let message = self.user_message();
        let (status, code, extra) = match &self {
            Self::NotFound => (StatusCode::NOT_FOUND, "not_found", json!({})),
            Self::BadRequest(_) => (StatusCode::BAD_REQUEST, "bad_request", json!({})),
            Self::Unauthorized(_) => (StatusCode::UNAUTHORIZED, "unauthorized", json!({})),
            Self::Forbidden(_) => (StatusCode::FORBIDDEN, "forbidden", json!({})),
            Self::Conflict { existing_id, .. } => {
                (StatusCode::CONFLICT, "conflict", json!({ "existing_id": existing_id }))
            }
            Self::Upstream(_) => (StatusCode::BAD_GATEWAY, "upstream", json!({})),
            Self::Blocked { url, .. } => (StatusCode::BAD_GATEWAY, "blocked", json!({ "url": url })),
            Self::TooManyRequests(_) => (StatusCode::TOO_MANY_REQUESTS, "too_many_requests", json!({})),
            Self::NotConfigured(_) => (StatusCode::SERVICE_UNAVAILABLE, "not_configured", json!({})),
            Self::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "internal", json!({})),
        };
        if status.is_server_error() {
            tracing::error!(status = status.as_u16(), code, message = %message, "server error response");
        } else if !matches!(self, Self::NotFound | Self::Unauthorized(_)) {
            tracing::warn!(status = status.as_u16(), code, message = %message, "api error response");
        }
        let mut body = json!({ "error": code, "message": message });
        if let (Some(obj), Some(extra)) = (body.as_object_mut(), extra.as_object()) {
            for (k, v) in extra {
                obj.insert(k.clone(), v.clone());
            }
        }
        (status, Json(body)).into_response()
    }
}
