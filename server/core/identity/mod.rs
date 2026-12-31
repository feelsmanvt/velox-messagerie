//! Zouplin Connect : Zouplin comme fournisseur d'identité OpenID Connect (bêta privée).
//!
//! - `protocol` : accord, code, jetons, profil transmis.
//! - `account`  : sites connectés, révocation, demandes de suppression.
//! - `apps`     : espace développeur.
//! - `admin`    : panel de l'Owner.
//! - `hooks`    : notifications signées envoyées aux sites.
//!
//! Sans clé de signature (IDENTITY_KEY_FILE), tout est désactivé. Les jetons des sites sont dans leur
//! propre table et ne sont jamais acceptés par `auth::authenticate_token`.

mod account;
mod admin;
mod apps;
mod hooks;
mod keys;
mod protocol;

use std::time::{Duration, Instant};

use axum::{routing::{delete, get, patch, post}, Router};
use chrono::{DateTime, Utc};
use dashmap::DashMap;
use once_cell::sync::{Lazy, OnceCell};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    auth::{AuthUser, OWNER_ID},
    config::Config,
    database,
    error::{ApiResult, AppError},
    security::crypto,
    state::AppState,
};

pub use account::{before_account_delete, export, suspend_user};

pub const AUTHORIZE_PATH: &str = "/oauth/authorize";
/// Journal d'audit d'Identity : même chaîne infalsifiable que les serveurs, sous un numéro qu'aucun serveur ne porte.
const AUDIT_ID: i64 = -1;
/// Une double authentification vaut pendant une heure pour les sites qui l'exigent.
const MFA_FRESH: Duration = Duration::from_secs(3600);

/// Informations facultatives qu'un site peut demander, une par une.
pub const OPTIONAL: &[&str] = &["username", "bio", "banner", "badges", "achievements", "member_since", "email"];

static KEYS: OnceCell<Vec<keys::Key>> = OnceCell::new();
/// Session Zouplin -> dernière double authentification réussie. En mémoire : perdue au redémarrage, elle est redemandée.
static MFA_AT: Lazy<DashMap<Uuid, Instant>> = Lazy::new(DashMap::new);

/// Charge les clés de signature. Une clé absente ou illisible désactive Identity sans gêner le reste.
pub fn init(cfg: &Config) {
    let mut list = Vec::new();
    for p in &cfg.identity_keys {
        match std::fs::read_to_string(p).map_err(anyhow::Error::from).and_then(|s| keys::Key::from_pem(&s)) {
            Ok(k) => list.push(k),
            Err(e) => {
                tracing::error!("Zouplin Connect désactivé : clé de signature illisible : {e}");
                return;
            }
        }
    }
    if !list.is_empty() {
        tracing::info!("Zouplin Connect activé ({} clé(s) de signature)", list.len());
        let _ = KEYS.set(list);
    }
}

pub fn enabled() -> bool {
    KEYS.get().is_some()
}

fn all_keys() -> ApiResult<&'static Vec<keys::Key>> {
    KEYS.get().ok_or_else(|| AppError::not_found("Zouplin Connect n'est pas activé"))
}

fn signer() -> ApiResult<&'static keys::Key> {
    all_keys()?.first().ok_or_else(AppError::internal)
}

fn issuer(st: &AppState) -> String {
    st.cfg.public_url.trim_end_matches('/').to_string()
}

pub fn root_routes() -> Router<AppState> {
    Router::new().route("/.well-known/openid-configuration", get(protocol::discovery))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        // Protocole
        .route("/oauth/jwks", get(protocol::jwks))
        .route("/oauth/prepare", post(protocol::prepare))
        .route("/oauth/decide", post(protocol::decide))
        .route("/oauth/token", post(protocol::token))
        .route("/oauth/userinfo", get(protocol::userinfo).post(protocol::userinfo))
        .route("/oauth/revoke", post(protocol::revoke))
        .route("/oauth/erasure/{reference}", post(protocol::erasure_answer))
        // Compte
        .route("/me/identity", get(account::overview))
        .route("/me/identity/disconnect-all", post(account::disconnect_all))
        .route("/me/identity/sites/{id}", get(account::site).patch(account::update_site).delete(account::revoke_site))
        .route("/me/identity/sites/{id}/erasure", post(account::request_erasure))
        .route("/me/identity/sites/{id}/report", post(account::report))
        // Développeurs
        .route("/me/apps", get(apps::list).post(apps::create))
        .route("/me/apps/{id}", get(apps::detail).patch(apps::update).delete(apps::remove))
        .route("/me/apps/{id}/secret", post(apps::rotate_secret))
        .route("/me/apps/{id}/hooks/{kind}/test", post(apps::test_hook))
        .route("/me/apps/{id}/erasures/{eid}", post(apps::answer_erasure))
        .route("/me/apps/{id}/testers", post(apps::add_tester))
        .route("/me/apps/{id}/testers/{tid}", delete(apps::remove_tester))
        .route("/me/apps/{id}/testers/{tid}/{action}", post(apps::tester_action))
        // Panel
        .route("/admin/identity/apps", get(admin::apps))
        .route("/admin/identity/apps/{id}", patch(admin::update_app))
        .route("/admin/identity/users/{name}", get(admin::user).delete(admin::revoke_user))
        .route("/admin/identity/audit", get(admin::audit_log))
        .route("/admin/identity/beta", get(admin::beta).post(admin::set_beta))
}

/// Envois en attente (5 s), échéances et ménage (10 min).
pub fn spawn(st: AppState) {
    if !enabled() {
        return;
    }
    let s = st.clone();
    tokio::spawn(async move {
        let mut t = tokio::time::interval(Duration::from_secs(5));
        loop {
            t.tick().await;
            if let Err(e) = hooks::deliver(&s).await {
                tracing::warn!("notifications Identity : {e:?}");
            }
        }
    });
    tokio::spawn(async move {
        let mut t = tokio::time::interval(Duration::from_secs(600));
        loop {
            t.tick().await;
            if let Err(e) = account::housekeeping(&st).await {
                tracing::warn!("ménage Identity : {e:?}");
            }
            MFA_AT.retain(|_, t| t.elapsed() < MFA_FRESH);
        }
    });
}

/// Connexion à Zouplin faite avec l'application 2FA.
pub async fn mark_mfa(st: &AppState, token: &str) {
    if !enabled() {
        return;
    }
    if let Ok(Some(id)) = sqlx::query_scalar::<_, Uuid>("SELECT id FROM sessions WHERE token_hash = $1").bind(crypto::sha256_hex(token)).fetch_optional(&st.db).await {
        MFA_AT.insert(id, Instant::now());
    }
}

fn mfa_fresh(u: &AuthUser) -> bool {
    MFA_AT.get(&u.session_id).is_some_and(|t| t.elapsed() < MFA_FRESH)
}

// ------------------------------------------------------------------ Accès à la bêta

/// `identity_beta` dans app_config : {"open": bool, "users": [id…]}. L'Owner y a toujours accès.
async fn is_member(st: &AppState, user_id: i64) -> ApiResult<bool> {
    if user_id == OWNER_ID {
        return Ok(true);
    }
    let v = database::get_config(&st.db, "identity_beta").await?;
    Ok(v["open"].as_bool().unwrap_or(false) || v["users"].as_array().is_some_and(|l| l.iter().any(|x| x.as_i64() == Some(user_id))))
}

/// Un bot n'a pas d'identité à présenter : seules les personnes utilisent Identity.
async fn person(st: &AppState, u: &AuthUser) -> ApiResult<()> {
    all_keys()?;
    if sqlx::query_scalar::<_, bool>("SELECT is_bot FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await? {
        return Err(AppError::forbidden("Zouplin Connect est réservé aux personnes"));
    }
    Ok(())
}

async fn member(st: &AppState, u: &AuthUser) -> ApiResult<()> {
    person(st, u).await?;
    if !is_member(st, u.id).await? {
        return Err(AppError::forbidden("Zouplin Connect est en bêta privée, sur invitation"));
    }
    Ok(())
}

// ------------------------------------------------------------------ Éléments partagés

#[derive(sqlx::FromRow, Clone)]
struct App {
    id: i64,
    client_id: String,
    owner_id: Option<i64>,
    name: String,
    website: String,
    privacy_url: String,
    logo_url: Option<String>,
    secret_hash: String,
    secret_created_at: DateTime<Utc>,
    scopes: Vec<String>,
    require_mfa: bool,
    session_secs: i32,
    test_mode: bool,
    status: String,
    status_reason: String,
    verified: bool,
    logout_url: Option<String>,
    logout_tested_at: Option<DateTime<Utc>>,
    erasure_url: Option<String>,
    erasure_tested_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
}

impl App {
    fn public(&self) -> Value {
        json!({"id": self.id, "name": self.name, "website": self.website, "privacy_url": self.privacy_url, "logo_url": self.logo_url,
            "verified": self.verified, "status": self.status, "test_mode": self.test_mode})
    }
}

async fn app_by_client(st: &AppState, client_id: &str) -> ApiResult<Option<App>> {
    Ok(sqlx::query_as("SELECT * FROM identity_apps WHERE client_id = $1 AND status <> 'deleted'").bind(client_id).fetch_optional(&st.db).await?)
}

fn erasure_ref(id: i64) -> String {
    format!("VX-{}", 1000 + id)
}

fn parse_ref(s: &str) -> Option<i64> {
    s.strip_prefix("VX-")?.parse::<i64>().ok().map(|n| n - 1000).filter(|n| *n > 0)
}

async fn notify_user(st: &AppState, user_id: Option<i64>, text: &str) {
    if let Some(id) = user_id {
        crate::notifications::notify(st, id, "identity", json!({"text": text})).await;
    }
}

async fn audit(st: &AppState, actor: i64, action: &str, app_id: Option<i64>, details: Value) {
    crate::servers::audit(st, AUDIT_ID, actor, action, "identity", app_id, details).await;
}

/// Réponse finale ou étape donnée par le site à une demande de suppression.
async fn answer(st: &AppState, app: &App, id: i64, status: &str, reason: &str) -> ApiResult<()> {
    if !matches!(status, "in_progress" | "completed" | "partial" | "refused") {
        return Err(AppError::bad_request("Statut attendu : in_progress, completed, partial ou refused"));
    }
    let reason = reason.trim();
    if reason.chars().count() > 300 {
        return Err(AppError::bad_request("Motif limité à 300 caractères"));
    }
    if matches!(status, "partial" | "refused") && reason.is_empty() {
        return Err(AppError::bad_request("Un motif est obligatoire pour une réponse partielle ou un refus"));
    }
    // Une seule réponse finale ; une réponse tardive reste possible après « sans réponse ».
    let user: Option<Option<i64>> = sqlx::query_scalar(
        "UPDATE identity_erasures SET status = $3, reason = $4, received_at = coalesce(received_at, now()),
            finished_at = CASE WHEN $3 = 'in_progress' THEN NULL ELSE now() END
         WHERE id = $1 AND app_id = $2 AND (finished_at IS NULL OR (status = 'no_response' AND $3 <> 'in_progress')) RETURNING user_id",
    )
    .bind(id)
    .bind(app.id)
    .bind(status)
    .bind(reason)
    .fetch_optional(&st.db)
    .await?;
    let Some(user) = user else {
        let known: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM identity_erasures WHERE id = $1 AND app_id = $2)").bind(id).bind(app.id).fetch_one(&st.db).await?;
        return Err(if known { AppError::conflict("Une réponse finale a déjà été donnée") } else { AppError::not_found("Demande introuvable") });
    };
    // Rappels devenus inutiles.
    if status != "in_progress" {
        sqlx::query("UPDATE identity_events SET status = 'confirmed', done_at = now() WHERE erasure_id = $1 AND status = 'pending'").bind(id).execute(&st.db).await?;
    }
    let what = match status {
        "completed" => "confirme la suppression de vos données",
        "partial" => "a supprimé une partie de vos données",
        "refused" => "a refusé la suppression de vos données",
        _ => "traite votre demande de suppression",
    };
    notify_user(st, user, &format!("{} {what} ({})", app.name, erasure_ref(id))).await;
    Ok(())
}
