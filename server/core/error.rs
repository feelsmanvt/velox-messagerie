use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

/// Erreur d'API renvoyée au client sous forme JSON `{ "error": code, "message": texte }`.
#[derive(Debug)]
pub struct AppError {
    pub status: StatusCode,
    pub code: &'static str,
    pub message: String,
    /// Secondes à attendre (429) : renvoyé dans Retry-After et X-RateLimit-Reset-After.
    pub retry_after: Option<u64>,
    /// Limite touchée (X-RateLimit-Scope), ex. « messages » ou « action:interaction ».
    pub scope: Option<String>,
    /// Champs en plus dans la réponse (ex. raison et fin d'une pause).
    pub details: Option<serde_json::Value>,
}

pub type ApiResult<T> = Result<T, AppError>;

impl AppError {
    pub fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self { status, code, message: message.into(), retry_after: None, scope: None, details: None }
    }
    /// Précise l'attente et la limite touchée d'un refus 429.
    pub fn retry(mut self, secs: u64, scope: impl Into<String>) -> Self {
        self.retry_after = Some(secs.max(1));
        self.scope = Some(scope.into());
        self
    }
    pub fn details(mut self, d: serde_json::Value) -> Self {
        self.details = Some(d);
        self
    }
    pub fn bad_request(m: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "bad_request", m)
    }
    pub fn unauthorized(m: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "unauthorized", m)
    }
    pub fn forbidden(m: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, "forbidden", m)
    }
    pub fn not_found(m: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found", m)
    }
    pub fn conflict(m: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, "conflict", m)
    }
    pub fn too_many(m: impl Into<String>) -> Self {
        Self::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited", m)
    }
    pub fn locked(m: impl Into<String>) -> Self {
        Self::new(StatusCode::LOCKED, "locked", m)
    }
    pub fn unavailable(m: impl Into<String>) -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, "unavailable", m)
    }
    pub fn internal() -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "Erreur interne du serveur")
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let mut body = json!({ "error": self.code, "message": self.message });
        if let Some(d) = self.details {
            body["details"] = d;
        }
        if self.status == StatusCode::TOO_MANY_REQUESTS {
            body["retry_after"] = json!(self.retry_after.unwrap_or(5));
            if let Some(sc) = &self.scope {
                body["scope"] = json!(sc);
            }
        }
        let mut r = (self.status, Json(body)).into_response();
        if self.status == StatusCode::TOO_MANY_REQUESTS {
            let h = r.headers_mut();
            let secs = self.retry_after.unwrap_or(5).to_string();
            if let Ok(v) = axum::http::HeaderValue::from_str(&secs) {
                h.insert(axum::http::header::RETRY_AFTER, v.clone());
                h.insert("x-ratelimit-reset-after", v);
            }
            h.insert("x-ratelimit-remaining", axum::http::HeaderValue::from_static("0"));
            if let Some(v) = self.scope.as_deref().and_then(|s| axum::http::HeaderValue::from_str(s).ok()) {
                h.insert("x-ratelimit-scope", v);
            }
        }
        r
    }
}

impl From<sqlx::Error> for AppError {
    fn from(e: sqlx::Error) -> Self {
        if let sqlx::Error::RowNotFound = e {
            return AppError::not_found("Ressource introuvable");
        }
        if let sqlx::Error::Database(d) = &e {
            if d.code().as_deref() == Some("23505") {
                return AppError::conflict("Cette valeur est déjà utilisée");
            }
            if d.code().as_deref() == Some("23503") {
                return AppError::bad_request("Référence invalide");
            }
        }
        tracing::error!(error = ?e, "erreur base de données");
        AppError::internal()
    }
}

impl From<anyhow::Error> for AppError {
    fn from(e: anyhow::Error) -> Self {
        tracing::error!(error = ?e, "erreur interne");
        AppError::internal()
    }
}

impl From<reqwest::Error> for AppError {
    fn from(e: reqwest::Error) -> Self {
        // Sans l'adresse : elle peut contenir une clé (recherche de GIF).
        tracing::warn!(error = ?e.without_url(), "erreur service externe");
        AppError::unavailable("Service externe indisponible")
    }
}
