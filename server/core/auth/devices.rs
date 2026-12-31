//! Appareils : connexion en scannant un QR code avec un téléphone déjà connecté, session sur un
//! ordinateur prêté, et effacement à distance d'un appareil perdu.
//!
//! QR code : l'ordinateur crée une clé jetable et la met **dans le QR code**. Le téléphone chiffre la clé
//! des messages privés pour elle : le serveur transporte une enveloppe qu'il ne peut pas ouvrir, et ne peut
//! pas non plus remplacer la clé de l'ordinateur par la sienne.

use std::{net::SocketAddr, time::{Duration, Instant}};

use axum::{
    extract::{ConnectInfo, Path, State},
    http::HeaderMap,
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use dashmap::DashMap;
use once_cell::sync::Lazy;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use super::{auth_response, bearer, guard, AuthUser};
use crate::{
    error::{ApiResult, AppError},
    security::{self, crypto},
    state::AppState,
};

const QR_TTL: Duration = Duration::from_secs(120);
const QR_MAX: usize = 5000;
/// Codes ouverts en même temps par une même adresse.
const QR_PER_IP: usize = 10;
/// Durée d'une session sur un ordinateur prêté, et prolongation possible jusqu'à ce total.
const BORROW_MINS: i32 = 60;
const BORROW_MAX_HOURS: i32 = 12;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/qr-login", post(qr_start))
        .route("/qr-login/{id}", get(qr_look))
        .route("/qr-login/{id}/accept", post(qr_accept))
        .route("/qr-login/{id}/refuse", post(qr_refuse))
        .route("/qr-login/{id}/wait", post(qr_wait))
        .route("/me/session/borrow", post(borrow))
        .route("/me/session/extend", post(extend))
        .route("/me/sessions/{id}/wipe", post(wipe))
        .route("/auth/wiped", post(wiped))
}

#[derive(Clone, PartialEq)]
enum QrState {
    Waiting,
    /// Ouvert sur le téléphone de cette personne.
    Seen(i64),
    /// Accepté : compte et enveloppe de la clé des messages privés, illisible pour le serveur.
    Accepted(i64, Option<Value>),
    Refused,
}

struct Qr {
    secret_hash: String,
    client: String,
    device: String,
    place: String,
    ip: String,
    created: Instant,
    state: QrState,
}

static QRS: Lazy<DashMap<String, Qr>> = Lazy::new(DashMap::new);

fn expired() -> AppError {
    AppError::new(axum::http::StatusCode::GONE, "expired", "Ce code a expiré. Affichez-en un nouveau sur l'ordinateur.")
}

/// Ordinateur : demande un code. Rien n'est lié à un compte à ce stade.
async fn qr_start(State(st): State<AppState>, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    QRS.retain(|_, q| q.created.elapsed() < QR_TTL);
    let ip = security::client_ip(&st, &headers, Some(addr));
    if QRS.len() >= QR_MAX || QRS.iter().filter(|q| q.ip == ip).count() >= QR_PER_IP {
        return Err(AppError::too_many("Trop de codes demandés. Patientez deux minutes."));
    }
    let (client, device) = security::device_from(&headers);
    let place = security::country(&headers).unwrap_or_else(|| security::approx_location(&ip));
    let (id, secret) = (crypto::random_token(18), crypto::random_token(32));
    QRS.insert(id.clone(), Qr { secret_hash: crypto::sha256_hex(&secret), client, device, place, ip, created: Instant::now(), state: QrState::Waiting });
    Ok(Json(json!({ "id": id, "secret": secret, "expires_in": QR_TTL.as_secs() })))
}

/// Un code est réservé à la première personne qui le scanne.
fn claim(id: &str, user: i64) -> ApiResult<dashmap::mapref::one::RefMut<'static, String, Qr>> {
    let q = QRS.get_mut(id).filter(|q| q.created.elapsed() < QR_TTL).ok_or_else(expired)?;
    match q.state {
        QrState::Waiting => Ok(q),
        QrState::Seen(u) if u == user => Ok(q),
        _ => Err(expired()),
    }
}

/// Téléphone : qui demande à se connecter ?
async fn qr_look(State(st): State<AppState>, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap, u: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    trusted(&st, &u).await?;
    let ip = security::client_ip(&st, &headers, Some(addr));
    let mut q = claim(&id, u.id)?;
    q.state = QrState::Seen(u.id);
    Ok(Json(json!({ "client": q.client, "device": q.device, "place": q.place, "same_network": q.ip == ip, "expires_in": QR_TTL.saturating_sub(q.created.elapsed()).as_secs() })))
}

/// Ni un bot, ni un ordinateur prêté, ni un compte dont une connexion vient d'être refusée.
async fn trusted(st: &AppState, u: &AuthUser) -> ApiResult<()> {
    let (bot, borrowed): (bool, bool) = sqlx::query_as(
        "SELECT u.is_bot, s.expires_at IS NOT NULL FROM users u JOIN sessions s ON s.id = $2 WHERE u.id = $1",
    )
    .bind(u.id)
    .bind(u.session_id)
    .fetch_one(&st.db)
    .await?;
    if bot || borrowed {
        return Err(AppError::forbidden("Cet appareil ne peut pas en connecter un autre"));
    }
    if guard::needs_mail_code(st, u.id).await? {
        return Err(AppError::forbidden("Une connexion vient d'être refusée sur ce compte. Changez votre mot de passe, puis réessayez."));
    }
    Ok(())
}

#[derive(Deserialize)]
struct AcceptReq {
    sealed: Option<Value>,
}

async fn qr_accept(State(st): State<AppState>, u: AuthUser, Path(id): Path<String>, Json(r): Json<AcceptReq>) -> ApiResult<Json<Value>> {
    trusted(&st, &u).await?;
    let sealed = match r.sealed {
        None => None,
        // Enveloppe : clé jetable du téléphone, vecteur et contenu chiffré. Rien d'autre ne passe.
        Some(v) => {
            let ok = ["epk", "iv", "ct"].iter().all(|k| v[*k].as_str().is_some_and(|s| !s.is_empty() && s.len() <= 1000));
            if !ok {
                return Err(AppError::bad_request("Clé illisible"));
            }
            Some(json!({ "epk": v["epk"], "iv": v["iv"], "ct": v["ct"] }))
        }
    };
    let mut q = claim(&id, u.id)?;
    // Le code doit avoir été ouvert (appareil et lieu affichés) avant d'être accepté.
    if q.state != QrState::Seen(u.id) {
        return Err(expired());
    }
    q.state = QrState::Accepted(u.id, sealed);
    Ok(Json(json!({ "ok": true })))
}

async fn qr_refuse(u: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    claim(&id, u.id)?.state = QrState::Refused;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct WaitReq {
    secret: String,
    /// Dernier état connu : la réponse attend qu'il change.
    #[serde(default)]
    seen: bool,
}

/// Ordinateur : attend la réponse du téléphone (jusqu'à 20 secondes par demande).
async fn qr_wait(State(st): State<AppState>, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap, Path(id): Path<String>, Json(r): Json<WaitReq>) -> ApiResult<Json<Value>> {
    let hash = crypto::sha256_hex(&r.secret);
    let until = Instant::now() + Duration::from_secs(20);
    loop {
        let state = {
            let q = QRS.get(&id).filter(|q| q.secret_hash == hash && q.created.elapsed() < QR_TTL).ok_or_else(expired)?;
            q.state.clone()
        };
        match state {
            QrState::Accepted(user, sealed) => {
                // Retiré d'abord : deux demandes simultanées n'ouvrent qu'une session.
                let Some((_, q)) = QRS.remove(&id) else { return Err(expired()) };
                let ip = security::client_ip(&st, &headers, Some(addr));
                let token = guard::open_session(&st, &headers, user, &q.client, &q.device, &ip).await?;
                let mut out = auth_response(&st, user, token).await?;
                out.0["sealed"] = json!(sealed);
                return Ok(out);
            }
            QrState::Refused => {
                QRS.remove(&id);
                return Err(AppError::forbidden("La connexion a été refusée sur le téléphone"));
            }
            QrState::Seen(_) if !r.seen => return Ok(Json(json!({ "state": "seen" }))),
            _ if Instant::now() >= until => return Ok(Json(json!({ "state": if matches!(state, QrState::Seen(_)) { "seen" } else { "waiting" } }))),
            _ => tokio::time::sleep(Duration::from_millis(500)).await,
        }
    }
}

// ------------------------------------------------------------------ Ordinateur prêté

/// La session en cours se fermera toute seule. Appelé juste après la connexion.
async fn borrow(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let at: Option<DateTime<Utc>> = sqlx::query_scalar(
        "UPDATE sessions SET expires_at = coalesce(expires_at, now() + make_interval(mins => $2)) WHERE id = $1 RETURNING expires_at",
    )
    .bind(u.session_id)
    .bind(BORROW_MINS)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({ "expires_at": at })))
}

async fn extend(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let at: Option<Option<DateTime<Utc>>> = sqlx::query_scalar(
        "UPDATE sessions SET expires_at = LEAST(now() + make_interval(mins => $2), created_at + make_interval(hours => $3))
         WHERE id = $1 AND expires_at IS NOT NULL RETURNING expires_at",
    )
    .bind(u.session_id)
    .bind(BORROW_MINS)
    .bind(BORROW_MAX_HOURS)
    .fetch_optional(&st.db)
    .await?;
    let at = at.flatten().ok_or_else(|| AppError::bad_request("Cette session n'a pas de fin prévue"))?;
    Ok(Json(json!({ "expires_at": at })))
}

/// Toutes les minutes : ferme les sessions prêtées arrivées à leur fin.
pub async fn tick(st: &AppState) {
    let done: Vec<(i64, Uuid)> = sqlx::query_as("UPDATE sessions SET revoked = TRUE WHERE expires_at < now() AND NOT revoked RETURNING user_id, id")
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
    for (user, id) in done {
        st.hub.disconnect_session(user, id);
    }
    // Un appareil jamais revenu en un an : la demande n'est plus affichée.
    let _ = sqlx::query("UPDATE sessions SET wipe_requested_at = NULL WHERE wipe_requested_at < now() - interval '1 year' AND wiped_at IS NULL").execute(&st.db).await;
}

// ------------------------------------------------------------------ Appareil perdu

/// Déconnecte l'appareil tout de suite. Il efface ce qu'il garde dès qu'il joint de nouveau Zouplin.
async fn wipe(State(st): State<AppState>, u: AuthUser, Path(id): Path<Uuid>) -> ApiResult<Json<Value>> {
    if id == u.session_id {
        return Err(AppError::bad_request("C'est l'appareil que vous utilisez en ce moment"));
    }
    let n = sqlx::query("UPDATE sessions SET revoked = TRUE, wipe_requested_at = now(), wiped_at = NULL WHERE id = $1 AND user_id = $2 AND NOT revoked")
        .bind(id)
        .bind(u.id)
        .execute(&st.db)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(AppError::not_found("Session introuvable"));
    }
    st.hub.disconnect_session(u.id, id);
    Ok(Json(json!({ "ok": true })))
}

/// L'appareil, avec son ancien jeton, confirme qu'il a tout effacé.
async fn wiped(State(st): State<AppState>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let token = bearer(&headers).ok_or_else(|| AppError::unauthorized("Authentification requise"))?;
    sqlx::query("UPDATE sessions SET wiped_at = now() WHERE token_hash = $1 AND revoked AND wipe_requested_at IS NOT NULL AND wiped_at IS NULL")
        .bind(crypto::sha256_hex(&token))
        .execute(&st.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
}

/// Refus d'un jeton inconnu ou fermé : « wipe » si l'effacement de cet appareil a été demandé.
pub(super) async fn invalid_session(st: &AppState, hash: &str) -> AppError {
    let wipe: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM sessions WHERE token_hash = $1 AND wipe_requested_at IS NOT NULL AND wiped_at IS NULL)")
        .bind(hash)
        .fetch_one(&st.db)
        .await
        .unwrap_or(false);
    let mut e = AppError::unauthorized("Session invalide ou expirée");
    if wipe {
        e.code = "wipe";
    }
    e
}
