//! Authentification : inscription (pseudo, e-mail, mot de passe, Captcha Turnstile),
//! connexion, double authentification TOTP, sessions et historique de connexion.

pub mod devices;
mod guard;
pub mod passkeys;
pub mod pause_chat;
pub mod staff;

use std::{net::SocketAddr, time::Instant};

use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use axum::{
    extract::{ConnectInfo, FromRequestParts, Path, State},
    http::{header::AUTHORIZATION, request::Parts, HeaderMap},
    routing::{delete, get, post},
    Json, Router,
};
use chrono::{DateTime, Datelike, Utc};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use totp_rs::{Algorithm, Secret, TOTP};
use uuid::Uuid;

use crate::{
    error::{ApiResult, AppError},
    security::{self, crypto},
    servers, state::{AppState, MfaTicket}, users,
};

pub const OWNER_ID: i64 = 1;
pub const OWNER_USERNAME: &str = "feelsman";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/auth/register", post(register))
        .route("/auth/login", post(login))
        .route("/auth/login/mfa", post(login_mfa))
        .route("/auth/login/resend", post(resend_ticket_code))
        .route("/auth/logout", post(logout))
        .route("/me/sessions", get(list_sessions))
        .route("/me/sessions/{id}", delete(revoke_session))
        .route("/me/sessions/others", delete(revoke_other_sessions))
        .route("/me/login-history", get(login_history))
        .route("/me/password", post(change_password))
        .route("/me/2fa/setup", post(totp_setup))
        .route("/me/2fa/enable", post(totp_enable))
        .route("/me/2fa/disable", post(totp_disable))
        .route("/me/2fa/backup-codes", post(totp_regenerate_codes))
        .route("/me/email/send-code", post(email_send_verify))
        .route("/me/email/verify", post(email_verify))
        .route("/me/email/2fa", post(email_2fa_toggle))
        .merge(passkeys::routes())
        .merge(devices::routes())
        .merge(guard::routes())
        .merge(pause_chat::routes())
}

// ------------------------------------------------------------------ Extracteur d'utilisateur authentifié

#[derive(Clone, Debug)]
pub struct AuthUser {
    pub id: i64,
    pub username: String,
    pub session_id: Uuid,
}

impl AuthUser {
    pub fn is_owner(&self) -> bool {
        self.id == OWNER_ID
    }
}

pub fn bearer(headers: &HeaderMap) -> Option<String> {
    headers
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer ").or_else(|| s.strip_prefix("Bot ")))
        .map(|s| s.trim().to_string())
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, st: &AppState) -> Result<Self, Self::Rejection> {
        let token = bearer(&parts.headers).ok_or_else(|| AppError::unauthorized("Authentification requise"))?;
        authenticate_token(st, &token).await
    }
}

pub async fn authenticate_token(st: &AppState, token: &str) -> ApiResult<AuthUser> {
    let hash = crypto::sha256_hex(token);
    type Row = (Uuid, i64, String, Option<DateTime<Utc>>, Option<String>, Option<DateTime<Utc>>, Option<String>);
    let row: Option<Row> = sqlx::query_as(
        "SELECT s.id, u.id, u.username,
                -- Un bot suit la suspension de son propriétaire.
                -- « infinity » (suspension définitive) n'est pas une date lisible côté Rust : bornée à l'an 9999.
                -- (NULLIF : LEAST ignore les NULL, un compte non suspendu doit rester à NULL.)
                NULLIF(LEAST(coalesce(GREATEST(u.banned_until, (SELECT o.banned_until FROM bot_apps b JOIN users o ON o.id = b.owner_id WHERE b.bot_id = u.id)), '-infinity'), '9999-01-01'::timestamptz), '-infinity'),
                coalesce(u.ban_reason, (SELECT o.ban_reason FROM bot_apps b JOIN users o ON o.id = b.owner_id WHERE b.bot_id = u.id)),
                -- Compte en pause : même règle, ses bots s'arrêtent avec lui.
                (SELECT max(LEAST(p.paused_until, '9999-01-01'::timestamptz)) FROM users p WHERE p.paused_until > now()
                    AND (p.id = u.id OR p.id = (SELECT b.owner_id FROM bot_apps b WHERE b.bot_id = u.id))),
                u.pause_reason
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND NOT s.revoked AND (s.expires_at IS NULL OR s.expires_at > now())",
    )
    .bind(&hash)
    .fetch_optional(&st.db)
    .await?;
    let Some((sid, id, username, banned_until, reason, paused, pause_reason)) = row else {
        return Err(devices::invalid_session(st, &hash).await);
    };
    if let Some(until) = banned_until {
        if until > Utc::now() {
            let end = if until.year() >= 9999 { "définitivement".to_string() } else { format!("jusqu'au {}", until.format("%d/%m/%Y %H:%M")) };
            return Err(AppError::forbidden(format!("Compte suspendu {end} — {}", reason.unwrap_or_default())));
        }
    }
    if let Some(until) = paused {
        return Err(guard::paused_error(until, pause_reason, None));
    }
    let _ = sqlx::query("UPDATE sessions SET last_seen = now() WHERE id = $1 AND last_seen < now() - interval '1 minute'")
        .bind(sid)
        .execute(&st.db)
        .await;
    Ok(AuthUser { id, username, session_id: sid })
}

// ------------------------------------------------------------------ Mots de passe

pub fn hash_password(pw: &str) -> ApiResult<String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(pw.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|_| AppError::internal())
}

/// Vérifie le mot de passe d'une personne déjà connectée (changement de mot de passe, 2FA,
/// suppression du compte) : 5 erreurs en 15 min bloquent ces actions 15 min.
pub fn check_own_password(st: &AppState, user_id: i64, pw: &str, hash: &str) -> ApiResult<()> {
    let key = format!("pwcheck:{user_id}");
    if let Some(s) = st.login_guard.locked(&key) {
        return Err(AppError::too_many(format!("Trop de mots de passe incorrects. Réessayez dans {} min.", s / 60 + 1)));
    }
    if !verify_password(pw, hash) {
        if st.login_guard.fail(&key) {
            security::log_event(&st.db, "bruteforce_password_locked", Some(user_id), "", json!({}));
        }
        return Err(AppError::unauthorized("Mot de passe incorrect"));
    }
    st.login_guard.success(&key);
    Ok(())
}

/// Empreinte sans mot de passe connu : un identifiant inconnu coûte le même temps qu'un vrai compte,
/// sinon la durée de la réponse dirait si une adresse e-mail est inscrite.
static NO_ACCOUNT_HASH: Lazy<String> = Lazy::new(|| hash_password(&crypto::random_token(24)).unwrap_or_default());

pub fn verify_password(pw: &str, hash: &str) -> bool {
    PasswordHash::new(hash)
        .map(|h| Argon2::default().verify_password(pw.as_bytes(), &h).is_ok())
        .unwrap_or(false)
}

fn validate_password(pw: &str, confirm: &str) -> ApiResult<()> {
    if pw != confirm {
        return Err(AppError::bad_request("Les mots de passe ne correspondent pas"));
    }
    if pw.chars().count() < 8 || pw.len() > 128 {
        return Err(AppError::bad_request("Le mot de passe doit contenir entre 8 et 128 caractères"));
    }
    if !pw.chars().any(|c| c.is_alphabetic()) || !pw.chars().any(|c| !c.is_alphabetic()) {
        return Err(AppError::bad_request("Le mot de passe doit mélanger lettres et chiffres/symboles"));
    }
    Ok(())
}

/// @ des nouveaux comptes et des changements de @ : 3 à 32 lettres ou chiffres, sans caractère spécial.
/// (Les @ plus anciens avec « _ » ou « . » restent valides et mentionnables.)
pub static USERNAME_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[A-Za-z0-9]{3,32}$").unwrap());
static EMAIL_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"^[^\s@]+@[^\s@]+\.[^\s@]+$").unwrap());

// ------------------------------------------------------------------ Captcha (Cloudflare Turnstile)

async fn verify_captcha(st: &AppState, token: &str, ip: &str) -> ApiResult<()> {
    if st.cfg.turnstile_secret.is_empty() {
        tracing::warn!("TURNSTILE_SECRET non configuré : captcha ignoré (développement uniquement)");
        return Ok(());
    }
    if token.is_empty() {
        return Err(AppError::bad_request("Veuillez valider le captcha"));
    }
    let res: Value = st
        .http
        .post("https://challenges.cloudflare.com/turnstile/v0/siteverify")
        .form(&[("secret", st.cfg.turnstile_secret.as_str()), ("response", token), ("remoteip", ip)])
        .send()
        .await?
        .json()
        .await?;
    if res["success"].as_bool() != Some(true) {
        return Err(AppError::bad_request("Captcha invalide, veuillez réessayer"));
    }
    Ok(())
}

// ------------------------------------------------------------------ Sessions

pub(crate) async fn create_session(st: &AppState, user_id: i64, client: &str, device: &str, ip: &str) -> ApiResult<String> {
    // Aucune session, quel que soit le moyen de connexion, tant que le compte est en pause.
    guard::check_paused(st, user_id).await?;
    let token = crypto::random_token(32);
    let location = security::approx_location(ip);
    sqlx::query(
        "INSERT INTO sessions (id, user_id, token_hash, client, device, ip, location) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    )
    .bind(Uuid::new_v4())
    .bind(user_id)
    .bind(crypto::sha256_hex(&token))
    .bind(client)
    .bind(device)
    .bind(ip)
    .bind(&location)
    .execute(&st.db)
    .await?;
    record_login(st, user_id, true, client, device, ip).await;
    Ok(token)
}

async fn record_login(st: &AppState, user_id: i64, success: bool, client: &str, device: &str, ip: &str) {
    let _ = sqlx::query(
        "INSERT INTO login_history (user_id, success, client, device, ip, location) VALUES ($1,$2,$3,$4,$5,$6)",
    )
    .bind(user_id)
    .bind(success)
    .bind(client)
    .bind(device)
    .bind(ip)
    .bind(security::approx_location(ip))
    .execute(&st.db)
    .await;
}

/// Cette adresse a-t-elle déjà servi à se connecter à ce compte ces 90 derniers jours ?
async fn known_login_ip(st: &AppState, login: &str, ip: &str) -> bool {
    !ip.is_empty()
        && sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM login_history h JOIN users u ON u.id = h.user_id
             WHERE (lower(u.username) = $1 OR lower(u.email) = $1) AND h.success AND h.ip = $2 AND h.created_at > now() - interval '90 days')",
        )
        .bind(login)
        .bind(ip)
        .fetch_one(&st.db)
        .await
        .unwrap_or(false)
}

async fn auth_response(st: &AppState, user_id: i64, token: String) -> ApiResult<Json<Value>> {
    users::check_seniority_achievement(st, user_id).await;
    let me = users::load_me(st, user_id).await?;
    Ok(Json(json!({ "token": token, "user": me })))
}

// ------------------------------------------------------------------ Inscription

#[derive(Deserialize)]
struct RegisterReq {
    username: String,
    email: String,
    password: String,
    password_confirm: String,
    #[serde(default)]
    captcha_token: String,
    /// Lien de parrainage `/parrain/<code>`.
    #[serde(default)]
    referral: String,
    /// « J'ai 15 ans ou plus » et conditions acceptées : les deux cases sont obligatoires.
    #[serde(default)]
    age_ok: bool,
    #[serde(default)]
    terms_ok: bool,
}

/// Version des textes légaux acceptés (date de la page `/legal/conditions.html`).
const TERMS_VERSION: &str = "2027-01-02";

async fn register(
    State(st): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(r): Json<RegisterReq>,
) -> ApiResult<Json<Value>> {
    let ip = security::client_ip(&st, &headers, Some(addr));
    let (client, device) = security::device_from(&headers);
    let username = r.username.trim().to_string();
    let email = r.email.trim().to_lowercase();

    if !USERNAME_RE.is_match(&username) {
        return Err(AppError::bad_request(
            "Pseudo invalide : 3 à 32 caractères, lettres et chiffres uniquement (pas d'espace, d'accent ni de caractère spécial)",
        ));
    }
    if email.len() > 254 || !EMAIL_RE.is_match(&email) {
        return Err(AppError::bad_request("Adresse e-mail invalide"));
    }
    validate_password(&r.password, &r.password_confirm)?;
    // Une ancienne version de l'application n'envoie pas ces cases : le message dit quoi faire.
    if !r.age_ok || !r.terms_ok {
        return Err(AppError::bad_request(
            "Confirmez que vous avez 15 ans ou plus et acceptez les conditions. Si ces cases ne s'affichent pas, mettez l'application à jour ou inscrivez-vous sur le site.",
        ));
    }

    let reg_key = format!("register:{ip}");
    if let Some(s) = st.login_guard.locked(&reg_key) {
        return Err(AppError::too_many(format!("Trop d'inscriptions depuis cette adresse. Réessayez dans {s} s.")));
    }
    verify_captcha(&st, &r.captcha_token, &ip).await?;

    let (count,): (i64,) = sqlx::query_as("SELECT count(*) FROM users").fetch_one(&st.db).await?;
    let is_owner = username.eq_ignore_ascii_case(OWNER_USERNAME);
    if count == 0 && !is_owner {
        return Err(AppError::forbidden(format!(
            "Zouplin n'est pas encore initialisé : le compte fondateur « {OWNER_USERNAME} » doit être créé en premier."
        )));
    }
    if count > 0 && is_owner {
        return Err(AppError::conflict("Ce pseudo est réservé"));
    }

    // Inscription jamais confirmée (adresse fausse ou mal tapée) : après 15 minutes, le pseudo et l'adresse
    // redeviennent libres. Avant, on indique que l'inscription attend sa vérification.
    purge_unverified(&st, Some((&username, &email)), 15).await?;
    let waiting: Option<i64> = sqlx::query_scalar(
        "SELECT ceil(extract(epoch FROM (created_at + interval '15 minutes' - now())) / 60)::bigint FROM users
         WHERE (lower(username) = lower($1) OR lower(email) = lower($2)) AND email_verify_required AND NOT email_verified",
    )
    .bind(&username)
    .bind(&email)
    .fetch_optional(&st.db)
    .await?;
    if let Some(min) = waiting {
        return Err(AppError::conflict(format!(
            "Une inscription avec ce pseudo ou cette adresse attend la vérification de son e-mail. Elle sera annulée dans {} min si le code n'est pas saisi.",
            min.max(1)
        )));
    }

    let hash = hash_password(&r.password)?;
    // Avec l'envoi d'e-mails configuré, le compte doit confirmer son adresse avant la première connexion.
    let must_verify = crate::mail::enabled(&st);
    let user_id: i64 = if is_owner {
        let (id,): (i64,) = sqlx::query_as(
            "INSERT INTO users (id, username, email, password_hash) VALUES ($1,$2,$3,$4) RETURNING id",
        )
        .bind(OWNER_ID)
        .bind(&username)
        .bind(&email)
        .bind(&hash)
        .fetch_one(&st.db)
        .await?;
        sqlx::query("SELECT setval('users_id_seq', GREATEST((SELECT max(id) FROM users), 1))").execute(&st.db).await?;
        id
    } else {
        let (id,): (i64,) =
            sqlx::query_as("INSERT INTO users (username, email, password_hash) VALUES ($1,$2,$3) RETURNING id")
                .bind(&username)
                .bind(&email)
                .bind(&hash)
                .fetch_one(&st.db)
                .await?;
        id
    };
    sqlx::query("UPDATE users SET terms_at = now(), terms_version = $2 WHERE id = $1").bind(user_id).bind(TERMS_VERSION).execute(&st.db).await?;
    st.login_guard.fail(&reg_key); // 5 inscriptions max / 15 min / IP

    // Profil visuel par défaut
    sqlx::query("INSERT INTO user_profiles (user_id, name, active) VALUES ($1, 'Principal', TRUE)")
        .bind(user_id)
        .execute(&st.db)
        .await?;

    // Serveur officiel : création (fondateur) puis adhésion automatique.
    if is_owner {
        servers::ensure_official_server(&st, user_id).await?;
    }
    // Le serveur officiel n'est rejoint qu'une fois l'adresse confirmée (sinon tout de suite).
    if !must_verify {
        servers::join_official_server(&st, user_id).await?;
    }
    crate::social::referral::remember(&st, user_id, &r.referral).await;
    if !must_verify {
        crate::social::referral::confirm(&st, user_id).await;
    }

    tracing::info!(user_id, %username, "nouveau compte");
    if must_verify {
        sqlx::query("UPDATE users SET email_verify_required = TRUE WHERE id = $1").bind(user_id).execute(&st.db).await?;
        return email_step(&st, user_id, "verify", client, device).await;
    }
    let token = guard::open_session(&st, &headers, user_id, &client, &device, &ip).await?;
    auth_response(&st, user_id, token).await
}

/// Supprime les inscriptions dont l'adresse n'a jamais été confirmée depuis `minutes` minutes
/// (toutes, ou seulement celles qui bloquent ce pseudo / cette adresse). Ces comptes n'ont jamais pu se connecter.
pub(crate) async fn purge_unverified(st: &AppState, only: Option<(&str, &str)>, minutes: i64) -> ApiResult<u64> {
    let ids: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM users WHERE email_verify_required AND NOT email_verified AND NOT is_bot AND id <> $1
           AND created_at < now() - make_interval(mins => $2::int)
           AND ($3::text IS NULL OR lower(username) = lower($3) OR lower(email) = lower($4))",
    )
    .bind(OWNER_ID)
    .bind(minutes as i32)
    .bind(only.map(|o| o.0))
    .bind(only.map(|o| o.1))
    .fetch_all(&st.db)
    .await?;
    for id in &ids {
        let mut tx = st.db.begin().await?;
        sqlx::query("DELETE FROM servers WHERE owner_id = $1 AND NOT is_official").bind(id).execute(&mut *tx).await?;
        sqlx::query("DELETE FROM users WHERE id = $1").bind(id).execute(&mut *tx).await?;
        tx.commit().await?;
        tracing::info!(user_id = id, "inscription non confirmée supprimée");
    }
    Ok(ids.len() as u64)
}

/// Envoie un code par e-mail et renvoie le ticket de l'étape suivante.
/// Si l'envoi échoue, le ticket reste valable : la personne pourra redemander un code.
async fn email_step(st: &AppState, user_id: i64, kind: &'static str, client: String, device: String) -> ApiResult<Json<Value>> {
    let ticket = crypto::random_token(24);
    st.mfa_tickets.insert(ticket.clone(), MfaTicket { user_id, client, device, created: Instant::now(), attempts: 0, kind });
    let purpose = if kind == "verify" { "verify" } else { "login" };
    // Un code encore valable n'est pas remplacé : celui que la personne vient de recevoir reste bon.
    // « Renvoyer le code » en crée un nouveau.
    let pending: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM email_codes WHERE user_id = $1 AND purpose = $2 AND expires_at > now() AND attempts < 5)",
    )
    .bind(user_id)
    .bind(purpose)
    .fetch_one(&st.db)
    .await?;
    let sent = if pending { Ok(()) } else { match crate::mail::send_code(st, user_id, purpose).await {
        // Code envoyé il y a moins d'une minute : il est encore valable, ce n'est pas un échec d'envoi.
        Err(e) if e.status == axum::http::StatusCode::TOO_MANY_REQUESTS => Ok(()),
        r => r,
    } };
    let (email,): (String,) = sqlx::query_as("SELECT email FROM users WHERE id = $1").bind(user_id).fetch_one(&st.db).await?;
    let mut out = json!({ "ticket": ticket, "email": mask_email(&email), "sent": sent.is_ok() });
    if kind == "verify" {
        out["email_verify_required"] = json!(true);
    } else {
        out["mfa_required"] = json!(true);
        out["method"] = json!("email");
    }
    if let Err(e) = sent {
        out["send_error"] = json!(e.message);
    }
    Ok(Json(out))
}

/// « kikou@gmail.com » → « ki***@gmail.com » : montre où le code est parti sans dévoiler l'adresse.
fn mask_email(e: &str) -> String {
    match e.split_once('@') {
        Some((name, dom)) => {
            let keep: String = name.chars().take(2).collect();
            format!("{keep}***@{dom}")
        }
        None => "***".into(),
    }
}

#[derive(Deserialize)]
struct TicketReq {
    ticket: String,
}

/// Renvoie le code e-mail lié à un ticket de connexion ou d'inscription.
async fn resend_ticket_code(State(st): State<AppState>, Json(r): Json<TicketReq>) -> ApiResult<Json<Value>> {
    let (user_id, kind) = {
        let t = st.mfa_tickets.get(&r.ticket).ok_or_else(|| AppError::unauthorized("Étape expirée, recommencez"))?;
        if t.created.elapsed().as_secs() > t.ttl_secs() {
            return Err(AppError::unauthorized("Étape expirée, recommencez"));
        }
        (t.user_id, t.kind)
    };
    if kind == "totp" {
        return Err(AppError::bad_request("Ce code vient de votre application d'authentification"));
    }
    crate::mail::send_code(&st, user_id, if kind == "verify" { "verify" } else { "login" }).await?;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Connexion

#[derive(Deserialize)]
struct LoginReq {
    login: String,
    password: String,
}

async fn login(
    State(st): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(r): Json<LoginReq>,
) -> ApiResult<Json<Value>> {
    let ip = security::client_ip(&st, &headers, Some(addr));
    let (client, device) = security::device_from(&headers);
    let login = r.login.trim().to_lowercase();
    // Plus long qu'une adresse e-mail : aucun compte possible, rien n'est gardé en mémoire ni dans le journal.
    if login.len() > 254 {
        return Err(AppError::unauthorized("Identifiants invalides"));
    }
    let key = format!("login:{ip}:{login}");
    let ip_key = format!("loginip:{ip}");
    // Verrou par compte, toutes adresses confondues : contre une attaque répartie sur beaucoup d'IP.
    let acct_key = format!("loginacct:{login}");

    for k in [&key, &ip_key, &acct_key] {
        if let Some(s) = st.login_guard.locked(k) {
            // Le verrou par compte ne bloque pas une adresse déjà connue du compte : sinon n'importe qui
            // pourrait empêcher son propriétaire de se connecter. Elle garde sa propre limite de 5 essais.
            if *k == acct_key && known_login_ip(&st, &login, &ip).await {
                continue;
            }
            security::log_event(&st.db, "bruteforce_blocked", None, &ip, json!({"login": login}));
            return Err(AppError::too_many(format!("Trop de tentatives. Réessayez dans {} min.", s / 60 + 1)));
        }
    }

    let row: Option<(i64, String, bool)> = sqlx::query_as(
        "SELECT id, password_hash, totp_enabled FROM users WHERE lower(username) = $1 OR lower(email) = $1",
    )
    .bind(&login)
    .fetch_optional(&st.db)
    .await?;

    if row.is_none() {
        let _ = verify_password(&r.password, &NO_ACCOUNT_HASH);
    }
    let Some((user_id, hash, totp)) = row.filter(|(_, h, _)| verify_password(&r.password, h)) else {
        if let Some((uid,)) = sqlx::query_as::<_, (i64,)>("SELECT id FROM users WHERE lower(username) = $1 OR lower(email) = $1")
            .bind(&login)
            .fetch_optional(&st.db)
            .await?
        {
            record_login(&st, uid, false, &client, &device, &ip).await;
        }
        let locked = st.login_guard.fail(&key);
        // seuil plus large par IP pour bloquer le « password spraying »
        st.login_guard.fail_n(&ip_key, 20);
        if st.login_guard.fail_n(&acct_key, 30) {
            security::log_event(&st.db, "bruteforce_account_locked", None, &ip, json!({"login": login}));
        }
        if locked {
            security::log_event(&st.db, "bruteforce_lock", None, &ip, json!({"login": login}));
        }
        return Err(AppError::unauthorized("Identifiants invalides"));
    };
    let _ = hash;
    st.login_guard.success(&key);
    // Compte en pause : refusé à l'ouverture de la session (create_session), donc après la double authentification,
    // car la réponse contient de quoi écrire à l'équipe au nom de ce compte.

    // Adresse e-mail pas encore confirmée (comptes créés avec la vérification) : on la confirme d'abord.
    let (verify_pending, email_2fa): (bool, bool) = sqlx::query_as(
        "SELECT email_verify_required AND NOT email_verified, email_2fa AND email_verified FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_one(&st.db)
    .await?;
    if verify_pending && crate::mail::enabled(&st) {
        return email_step(&st, user_id, "verify", client, device).await;
    }

    if totp {
        // Compteur d'échecs 2FA par compte : un nouveau ticket ne redonne pas d'essais.
        if let Some(s) = st.login_guard.locked(&mfa_key(user_id)) {
            security::log_event(&st.db, "bruteforce_blocked", Some(user_id), &ip, json!({"step": "mfa"}));
            return Err(AppError::too_many(format!("Trop de codes invalides. Réessayez dans {} min.", s / 60 + 1)));
        }
        let ticket = crypto::random_token(24);
        st.mfa_tickets.insert(
            ticket.clone(),
            MfaTicket { user_id, client, device, created: Instant::now(), attempts: 0, kind: "totp" },
        );
        return Ok(Json(json!({ "mfa_required": true, "method": "totp", "ticket": ticket })));
    }
    if (email_2fa && crate::mail::enabled(&st)) || guard::needs_mail_code(&st, user_id).await? {
        if let Some(s) = st.login_guard.locked(&mfa_key(user_id)) {
            return Err(AppError::too_many(format!("Trop de codes invalides. Réessayez dans {} min.", s / 60 + 1)));
        }
        return email_step(&st, user_id, "email", client, device).await;
    }
    let token = guard::open_session(&st, &headers, user_id, &client, &device, &ip).await?;
    auth_response(&st, user_id, token).await
}

/// Échecs 2FA tolérés par compte sur 15 min, tous tickets confondus.
const MFA_MAX_FAILS: u32 = 10;

fn mfa_key(user_id: i64) -> String {
    format!("mfa:{user_id}")
}

/// Code 2FA demandé à une personne déjà connectée : même compteur d'erreurs que la connexion.
pub(crate) async fn guarded_second_factor(st: &AppState, user_id: i64, code: &str) -> ApiResult<()> {
    let key = mfa_key(user_id);
    // Essai compté avant la vérification : des requêtes simultanées ne dépassent pas la limite.
    let last_try = st
        .login_guard
        .try_begin(&key, MFA_MAX_FAILS)
        .map_err(|s| AppError::too_many(format!("Trop de codes invalides. Réessayez dans {} min.", s / 60 + 1)))?;
    if !check_second_factor(st, user_id, code).await? {
        if last_try {
            security::log_event(&st.db, "bruteforce_mfa_locked", Some(user_id), "", json!({}));
        }
        return Err(AppError::unauthorized("Code de vérification invalide"));
    }
    st.login_guard.success(&key);
    Ok(())
}

#[derive(Deserialize)]
struct MfaReq {
    ticket: String,
    code: String,
}

async fn login_mfa(
    State(st): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(r): Json<MfaReq>,
) -> ApiResult<Json<Value>> {
    let ip = security::client_ip(&st, &headers, Some(addr));
    let (user_id, client, device, kind) = {
        let mut t = st
            .mfa_tickets
            .get_mut(&r.ticket)
            .ok_or_else(|| AppError::unauthorized("Étape de connexion expirée, recommencez"))?;
        if t.created.elapsed().as_secs() > t.ttl_secs() || t.attempts >= 5 {
            drop(t);
            st.mfa_tickets.remove(&r.ticket);
            return Err(AppError::unauthorized("Étape de connexion expirée, recommencez"));
        }
        t.attempts += 1;
        (t.user_id, t.client.clone(), t.device.clone(), t.kind)
    };
    let mkey = mfa_key(user_id);
    // L'essai est compté avant la vérification : des requêtes simultanées ne dépassent pas la limite.
    let last_try = match st.login_guard.try_begin(&mkey, MFA_MAX_FAILS) {
        Ok(last) => last,
        Err(s) => {
            st.mfa_tickets.remove(&r.ticket);
            return Err(AppError::too_many(format!("Trop de codes invalides. Réessayez dans {} min.", s / 60 + 1)));
        }
    };
    let ok = match kind {
        "verify" => crate::mail::check_code(&st, user_id, "verify", &r.code).await?,
        "email" => crate::mail::check_code(&st, user_id, "login", &r.code).await?,
        _ => check_second_factor(&st, user_id, &r.code).await?,
    };
    if !ok {
        record_login(&st, user_id, false, &client, &device, &ip).await;
        security::log_event(&st.db, "mfa_failed", Some(user_id), &ip, json!({}));
        if last_try {
            security::log_event(&st.db, "bruteforce_lock", Some(user_id), &ip, json!({"step": "mfa"}));
        }
        return Err(AppError::unauthorized("Code de vérification invalide"));
    }
    st.login_guard.success(&mkey);
    st.mfa_tickets.remove(&r.ticket);
    if kind == "verify" {
        sqlx::query("UPDATE users SET email_verified = TRUE WHERE id = $1").bind(user_id).execute(&st.db).await?;
        if let Err(e) = servers::join_official_server(&st, user_id).await {
            tracing::warn!(user_id, "adhésion au serveur officiel après vérification : {e:?}");
        }
        crate::social::referral::confirm(&st, user_id).await;
    }
    // « Ce n'est pas moi » : le code de l'application ne suffit plus, un code par mail le suit.
    if kind == "totp" && guard::needs_mail_code(&st, user_id).await? {
        return email_step(&st, user_id, "email", client, device).await;
    }
    let token = guard::open_session(&st, &headers, user_id, &client, &device, &ip).await?;
    if kind == "totp" {
        crate::identity::mark_mfa(&st, &token).await;
    }
    auth_response(&st, user_id, token).await
}

async fn logout(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    sqlx::query("UPDATE sessions SET revoked = TRUE WHERE id = $1").bind(u.session_id).execute(&st.db).await?;
    st.hub.disconnect_session(u.id, u.session_id);
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Sessions & historique

async fn list_sessions(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_agg(jsonb_build_object('id', id, 'client', client, 'device', device, 'ip', ip,
            'location', location, 'created_at', created_at, 'last_seen', last_seen, 'current', id = $2,
            'expires_at', expires_at, 'wipe_requested_at', wipe_requested_at)
            ORDER BY revoked, last_seen DESC)
         FROM sessions WHERE user_id = $1 AND (NOT revoked OR (wipe_requested_at IS NOT NULL AND wiped_at IS NULL))",
    )
    .bind(u.id)
    .bind(u.session_id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v.unwrap_or(json!([]))))
}

async fn revoke_session(State(st): State<AppState>, u: AuthUser, Path(id): Path<Uuid>) -> ApiResult<Json<Value>> {
    let r = sqlx::query("UPDATE sessions SET revoked = TRUE WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(u.id)
        .execute(&st.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(AppError::not_found("Session introuvable"));
    }
    st.hub.disconnect_session(u.id, id);
    Ok(Json(json!({ "ok": true })))
}

async fn revoke_other_sessions(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE sessions SET revoked = TRUE WHERE user_id = $1 AND id <> $2 AND NOT revoked RETURNING id",
    )
    .bind(u.id)
    .bind(u.session_id)
    .fetch_all(&st.db)
    .await?;
    for id in &ids {
        st.hub.disconnect_session(u.id, *id);
    }
    Ok(Json(json!({ "revoked": ids.len() })))
}

async fn login_history(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_agg(h ORDER BY h.created_at DESC) FROM
           (SELECT success, client, device, ip, location, created_at FROM login_history
            WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100) h",
    )
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v.unwrap_or(json!([]))))
}

#[derive(Deserialize)]
struct ChangePasswordReq {
    current_password: String,
    new_password: String,
    new_password_confirm: String,
    /// Clé privée E2EE ré-chiffrée par le client avec le nouveau mot de passe.
    e2ee_private_key_enc: Option<String>,
}

async fn change_password(State(st): State<AppState>, u: AuthUser, Json(r): Json<ChangePasswordReq>) -> ApiResult<Json<Value>> {
    let (hash,): (String,) = sqlx::query_as("SELECT password_hash FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    check_own_password(&st, u.id, &r.current_password, &hash)?;
    validate_password(&r.new_password, &r.new_password_confirm)?;
    let new_hash = hash_password(&r.new_password)?;
    sqlx::query("UPDATE users SET password_hash = $2, e2ee_private_key_enc = COALESCE($3, e2ee_private_key_enc), login_protected = FALSE WHERE id = $1")
        .bind(u.id)
        .bind(new_hash)
        .bind(r.e2ee_private_key_enc)
        .execute(&st.db)
        .await?;
    revoke_other_sessions(State(st), u).await
}

// ------------------------------------------------------------------ 2FA (TOTP)

fn build_totp(secret: Vec<u8>, username: &str) -> ApiResult<TOTP> {
    TOTP::new(Algorithm::SHA1, 6, 1, 30, secret, Some("Zouplin".into()), username.to_string())
        .map_err(|e| {
            tracing::error!(?e, "TOTP");
            AppError::internal()
        })
}

fn hash_backup(code: &str) -> String {
    crypto::sha256_hex(code.replace('-', "").to_lowercase())
}

fn new_backup_codes() -> (Vec<String>, Vec<String>) {
    let plain: Vec<String> = (0..10)
        .map(|_| {
            let c = crypto::random_code(8);
            format!("{}-{}", &c[..4], &c[4..])
        })
        .collect();
    let hashed = plain.iter().map(|c| hash_backup(c)).collect();
    (plain, hashed)
}

/// Vérifie un code TOTP ou consomme un code de secours.
pub async fn check_second_factor(st: &AppState, user_id: i64, code: &str) -> ApiResult<bool> {
    let (secret_enc, username, backups): (Option<String>, String, Vec<String>) =
        sqlx::query_as("SELECT totp_secret_enc, username, totp_backup_codes FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_one(&st.db)
            .await?;
    let Some(secret_enc) = secret_enc else { return Ok(false) };
    let code = code.trim().replace(' ', "");
    if code.len() == 6 && code.chars().all(|c| c.is_ascii_digit()) {
        let secret = crypto::decrypt(&st.cfg.secret_key, &secret_enc)?;
        let totp = build_totp(secret, &username)?;
        return Ok(totp.check_current(&code).unwrap_or(false));
    }
    let h = hash_backup(&code);
    if backups.contains(&h) {
        // Retiré et vérifié d'un seul coup : le même code envoyé deux fois en même temps ne sert qu'une fois.
        let used = sqlx::query("UPDATE users SET totp_backup_codes = array_remove(totp_backup_codes, $2) WHERE id = $1 AND $2 = ANY(totp_backup_codes)")
            .bind(user_id)
            .bind(&h)
            .execute(&st.db)
            .await?;
        return Ok(used.rows_affected() == 1);
    }
    Ok(false)
}

/// Remplacer une 2FA active n'est pas possible avec un simple jeton : il faut d'abord la désactiver
/// (mot de passe + code actuel), sinon un jeton volé suffirait à prendre le contrôle du second facteur.
async fn require_totp_off(st: &AppState, user_id: i64) -> ApiResult<()> {
    let (on,): (bool,) = sqlx::query_as("SELECT totp_enabled FROM users WHERE id = $1").bind(user_id).fetch_one(&st.db).await?;
    if on {
        return Err(AppError::forbidden("La 2FA est déjà active : désactivez-la d'abord avec votre mot de passe et un code"));
    }
    Ok(())
}

async fn totp_setup(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    require_totp_off(&st, u.id).await?;
    let secret = Secret::generate_secret();
    let bytes = secret.to_bytes().map_err(|_| AppError::internal())?;
    let totp = build_totp(bytes.clone(), &u.username)?;
    let enc = crypto::encrypt(&st.cfg.secret_key, &bytes)?;
    sqlx::query("UPDATE users SET totp_pending_enc = $2 WHERE id = $1").bind(u.id).bind(enc).execute(&st.db).await?;
    let qr = totp.get_qr_base64().map_err(|_| AppError::internal())?;
    Ok(Json(json!({
        "secret": totp.get_secret_base32(),
        "otpauth_url": totp.get_url(),
        "qr_png_base64": qr,
    })))
}

#[derive(Deserialize)]
struct CodeReq {
    code: String,
    #[serde(default)]
    password: String,
}

async fn totp_enable(State(st): State<AppState>, u: AuthUser, Json(r): Json<CodeReq>) -> ApiResult<Json<Value>> {
    require_totp_off(&st, u.id).await?;
    // Mot de passe exigé : sans lui, un jeton volé suffirait à activer une 2FA inconnue du titulaire.
    let (hash,): (String,) = sqlx::query_as("SELECT password_hash FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    check_own_password(&st, u.id, &r.password, &hash)?;
    let (pending,): (Option<String>,) =
        sqlx::query_as("SELECT totp_pending_enc FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    let pending = pending.ok_or_else(|| AppError::bad_request("Lancez d'abord la configuration 2FA"))?;
    let secret = crypto::decrypt(&st.cfg.secret_key, &pending)?;
    let totp = build_totp(secret, &u.username)?;
    let key = mfa_key(u.id);
    if let Some(s) = st.login_guard.locked(&key) {
        return Err(AppError::too_many(format!("Trop de codes invalides. Réessayez dans {} min.", s / 60 + 1)));
    }
    if !totp.check_current(r.code.trim()).unwrap_or(false) {
        st.login_guard.fail_n(&key, MFA_MAX_FAILS);
        return Err(AppError::bad_request("Code invalide : vérifiez l'heure de votre téléphone"));
    }
    st.login_guard.success(&key);
    let (plain, hashed) = new_backup_codes();
    sqlx::query(
        "UPDATE users SET totp_secret_enc = totp_pending_enc, totp_pending_enc = NULL, totp_enabled = TRUE, totp_backup_codes = $2 WHERE id = $1",
    )
    .bind(u.id)
    .bind(&hashed)
    .execute(&st.db)
    .await?;
    users::unlock_achievement(&st, u.id, "twofa").await;
    Ok(Json(json!({ "enabled": true, "backup_codes": plain })))
}

async fn totp_disable(State(st): State<AppState>, u: AuthUser, Json(r): Json<CodeReq>) -> ApiResult<Json<Value>> {
    let (hash,): (String,) = sqlx::query_as("SELECT password_hash FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    check_own_password(&st, u.id, &r.password, &hash)?;
    guarded_second_factor(&st, u.id, &r.code).await?;
    sqlx::query(
        "UPDATE users SET totp_enabled = FALSE, totp_secret_enc = NULL, totp_pending_enc = NULL, totp_backup_codes = '{}' WHERE id = $1",
    )
    .bind(u.id)
    .execute(&st.db)
    .await?;
    Ok(Json(json!({ "enabled": false })))
}

async fn totp_regenerate_codes(State(st): State<AppState>, u: AuthUser, Json(r): Json<CodeReq>) -> ApiResult<Json<Value>> {
    guarded_second_factor(&st, u.id, &r.code).await?;
    let (plain, hashed) = new_backup_codes();
    sqlx::query("UPDATE users SET totp_backup_codes = $2 WHERE id = $1").bind(u.id).bind(&hashed).execute(&st.db).await?;
    Ok(Json(json!({ "backup_codes": plain })))
}

// ------------------------------------------------------------------ Adresse e-mail (paramètres)

/// Envoie un code pour confirmer l'adresse e-mail du compte.
async fn email_send_verify(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let (verified,): (bool,) = sqlx::query_as("SELECT email_verified FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    if verified {
        return Err(AppError::bad_request("Votre adresse e-mail est déjà vérifiée"));
    }
    crate::mail::send_code(&st, u.id, "verify").await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct EmailCodeReq {
    code: String,
}

async fn email_verify(State(st): State<AppState>, u: AuthUser, Json(r): Json<EmailCodeReq>) -> ApiResult<Json<Value>> {
    let key = mfa_key(u.id);
    if let Some(s) = st.login_guard.locked(&key) {
        return Err(AppError::too_many(format!("Trop de codes invalides. Réessayez dans {} min.", s / 60 + 1)));
    }
    if !crate::mail::check_code(&st, u.id, "verify", &r.code).await? {
        st.login_guard.fail_n(&key, MFA_MAX_FAILS);
        return Err(AppError::bad_request("Code invalide"));
    }
    st.login_guard.success(&key);
    sqlx::query("UPDATE users SET email_verified = TRUE WHERE id = $1").bind(u.id).execute(&st.db).await?;
    Ok(Json(json!({ "email_verified": true })))
}

#[derive(Deserialize)]
struct Email2faReq {
    enabled: bool,
    password: String,
}

/// Active ou coupe la demande d'un code reçu par e-mail à chaque connexion.
async fn email_2fa_toggle(State(st): State<AppState>, u: AuthUser, Json(r): Json<Email2faReq>) -> ApiResult<Json<Value>> {
    let (hash, verified): (String, bool) =
        sqlx::query_as("SELECT password_hash, email_verified FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    check_own_password(&st, u.id, &r.password, &hash)?;
    if r.enabled && !verified {
        return Err(AppError::bad_request("Vérifiez d'abord votre adresse e-mail"));
    }
    if r.enabled && !crate::mail::enabled(&st) {
        return Err(AppError::bad_request("L'envoi d'e-mails n'est pas configuré sur ce serveur"));
    }
    sqlx::query("UPDATE users SET email_2fa = $2 WHERE id = $1").bind(u.id).bind(r.enabled).execute(&st.db).await?;
    Ok(Json(json!({ "email_2fa": r.enabled })))
}
