//! Protection des comptes : alerte de nouvelle connexion, compte en pause, code des discussions
//! masquées et mots de passe déjà volés.

use axum::{
    extract::{ConnectInfo, Path, State},
    http::HeaderMap,
    routing::{get, post, put},
    Json, Router,
};
use chrono::{DateTime, Datelike, Utc};
use dashmap::DashMap;
use once_cell::sync::Lazy;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    net::SocketAddr,
    time::{Duration, Instant},
};
use uuid::Uuid;

use super::{check_own_password, create_session, hash_password, staff, verify_password, AuthUser};
use crate::{
    error::{ApiResult, AppError},
    notifications::{event, notify},
    security::{self, crypto},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/auth/alert", post(alert_info))
        .route("/auth/alert/refuse", post(alert_refuse_link))
        .route("/auth/pwned/{prefix}", get(pwned))
        .route("/me/login-alerts/{id}/refuse", post(alert_refuse_me))
        .route("/me/masked/open", post(masked_open))
        .route("/me/masked/code", put(masked_new_code))
        .route("/me/masked/{channel}", put(masked_add))
        .route("/me/masked/{channel}/show", post(masked_remove))
        .route("/admin/pause/search", get(pause_search))
        .route("/admin/users/{id}/pause", post(pause).delete(unpause))
        .route("/admin/pause", get(pause_list))
}

// ------------------------------------------------------------------ Nouvelle connexion

/// Identifiant tiré au hasard par l'appareil, envoyé seulement à la connexion.
fn device_hash(headers: &HeaderMap) -> Option<String> {
    let id = headers.get("x-velox-device")?.to_str().ok()?;
    ((16..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')).then(|| crypto::sha256_hex(id))
}

/// Ouvre la session d'une personne et prévient ses autres appareils si celui-ci est inconnu.
pub(super) async fn open_session(st: &AppState, headers: &HeaderMap, user_id: i64, client: &str, device: &str, ip: &str) -> ApiResult<String> {
    let hash = device_hash(headers);
    // Connu : même appareil, ou même type d'appareil depuis la même adresse. Premier passage : rien à signaler.
    let (first, known): (bool, bool) = sqlx::query_as(
        "SELECT count(*) = 0, coalesce(bool_or(device_hash = $2 OR (device = $3 AND ip = $4 AND ip <> '')), false)
         FROM login_history WHERE user_id = $1 AND success",
    )
    .bind(user_id)
    .bind(&hash)
    .bind(device)
    .bind(ip)
    .fetch_one(&st.db)
    .await?;
    let token = create_session(st, user_id, client, device, ip).await?;
    if hash.is_some() {
        sqlx::query("UPDATE login_history SET device_hash = $2 WHERE id = (SELECT max(id) FROM login_history WHERE user_id = $1 AND success AND device = $3)")
            .bind(user_id)
            .bind(&hash)
            .bind(device)
            .execute(&st.db)
            .await?;
    }
    if !first && !known {
        let place = security::country(headers).unwrap_or_else(|| security::approx_location(ip));
        if let Err(e) = new_login(st, user_id, &token, device, &place).await {
            tracing::warn!(user_id, "alerte de nouvelle connexion : {e:?}");
        }
    }
    Ok(token)
}

async fn new_login(st: &AppState, user_id: i64, session_token: &str, device: &str, place: &str) -> ApiResult<()> {
    // Alertes de plus de 30 jours : leur lien ne marche plus depuis longtemps.
    sqlx::query("DELETE FROM login_alerts WHERE user_id = $1 AND created_at < now() - interval '30 days'").bind(user_id).execute(&st.db).await?;
    let token = crypto::random_token(32);
    let (id, at): (i64, DateTime<Utc>) = sqlx::query_as(
        "INSERT INTO login_alerts (user_id, session_id, token_hash, device, place)
         SELECT $1, id, $3, $4, $5 FROM sessions WHERE token_hash = $2 RETURNING id, created_at",
    )
    .bind(user_id)
    .bind(crypto::sha256_hex(session_token))
    .bind(crypto::sha256_hex(&token))
    .bind(device)
    .bind(place)
    .fetch_one(&st.db)
    .await?;
    notify(st, user_id, "new_login", json!({ "alert_id": id, "device": device, "place": place, "at": at })).await;

    let (email, verified, name, today, local): (String, bool, String, i64, String) = sqlx::query_as(
        "SELECT email, email_verified, coalesce(nullif(display_name, ''), username),
            (SELECT count(*) FROM login_alerts WHERE user_id = $1 AND created_at > now() - interval '1 day'),
            to_char($2 AT TIME ZONE (CASE WHEN EXISTS(SELECT 1 FROM pg_timezone_names z WHERE z.name = timezone) THEN timezone ELSE 'Europe/Paris' END), 'DD/MM/YYYY à HH24:MI')
         FROM users WHERE id = $1",
    )
    .bind(user_id)
    .bind(at)
    .fetch_one(&st.db)
    .await?;
    // Adresse jamais confirmée : elle peut être à quelqu'un d'autre. Au-delà de 5 par jour, la notification suffit.
    if !verified || today > 5 || !crate::mail::enabled(st) {
        return Ok(());
    }
    let link = format!("{}/securite#{token}", st.cfg.public_url.trim_end_matches('/'));
    let (html, text) = alert_mail(&name, device, place, &local, &link);
    let st = st.clone();
    // L'envoi ne retarde pas la connexion.
    tokio::spawn(async move {
        let _ = crate::mail::send(&st, &email, "Nouvelle connexion à votre compte Zouplin", html, text).await;
    });
    Ok(())
}

fn alert_mail(name: &str, device: &str, place: &str, at: &str, link: &str) -> (String, String) {
    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
    let row = |k: &str, v: &str| format!(r#"<tr><td style="color:#8f8f8f;padding:5px 16px 5px 0">{k}</td><td style="padding:5px 0">{}</td></tr>"#, esc(v));
    let html = format!(
        r#"<div style="font-family:Inter,Segoe UI,Arial,sans-serif;background:#000;color:#ededed;padding:32px">
<div style="max-width:440px;margin:0 auto;background:#0a0a0a;border:1px solid #262626;border-radius:12px;padding:28px">
<div style="font-weight:800;letter-spacing:.2em;font-size:14px;margin-bottom:20px">Zouplin</div>
<p style="margin:0 0 16px;font-size:15px">Bonjour {},<br>votre compte vient d'être ouvert sur un appareil que nous ne connaissons pas.</p>
<table style="font-size:14px;background:#161616;border-radius:8px;padding:10px 16px;width:100%">{}{}{}</table>
<p style="margin:18px 0;font-size:14px"><b>C'était vous ?</b> Vous n'avez rien à faire.</p>
<a href="{link}" style="display:inline-block;background:#fafafa;color:#000;text-decoration:none;font-weight:600;font-size:14px;padding:10px 22px;border-radius:8px">Ce n'est pas moi</a>
<p style="margin:18px 0 0;color:#8f8f8f;font-size:12px">Ce bouton ouvre une page de confirmation sur Zouplin. Il marche pendant 7 jours. Zouplin ne demande jamais votre mot de passe par mail.</p>
</div></div>"#,
        esc(name),
        row("Appareil", device),
        row("Lieu", &format!("{place} (approximatif)")),
        row("Heure", at),
    );
    let text = format!("Bonjour {name},\n\nVotre compte Zouplin vient d'être ouvert sur un appareil que nous ne connaissons pas.\n\nAppareil : {device}\nLieu : {place} (approximatif)\nHeure : {at}\n\nC'était vous ? Vous n'avez rien à faire.\n\nCe n'est pas moi : {link}\n\nCe lien marche pendant 7 jours. Zouplin ne demande jamais votre mot de passe par mail.");
    (html, text)
}

#[derive(Deserialize)]
struct AlertReq {
    token: String,
}

type Alert = (i64, i64, Uuid, String, String, DateTime<Utc>, Option<DateTime<Utc>>);

async fn alert_by_token(st: &AppState, headers: &HeaderMap, addr: SocketAddr, token: &str) -> ApiResult<Alert> {
    let key = format!("alert:{}", security::client_ip(st, headers, Some(addr)));
    if let Some(s) = st.login_guard.locked(&key) {
        return Err(AppError::too_many(format!("Trop d'essais. Réessayez dans {} min.", s / 60 + 1)));
    }
    let row: Option<Alert> = sqlx::query_as(
        "SELECT id, user_id, session_id, device, place, created_at, refused_at FROM login_alerts WHERE token_hash = $1 AND created_at > now() - interval '7 days'",
    )
    .bind(crypto::sha256_hex(token))
    .fetch_optional(&st.db)
    .await?;
    row.ok_or_else(|| {
        st.login_guard.fail_n(&key, 20);
        AppError::not_found("Ce lien n'est plus valable. Vérifiez vos appareils dans Paramètres, Appareils et connexions.")
    })
}

async fn alert_info(State(st): State<AppState>, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap, Json(r): Json<AlertReq>) -> ApiResult<Json<Value>> {
    let a = alert_by_token(&st, &headers, addr, &r.token).await?;
    Ok(Json(json!({ "device": a.3, "place": a.4, "at": a.5, "refused_at": a.6 })))
}

async fn alert_refuse_link(State(st): State<AppState>, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap, Json(r): Json<AlertReq>) -> ApiResult<Json<Value>> {
    let a = alert_by_token(&st, &headers, addr, &r.token).await?;
    refuse(&st, a).await
}

/// Depuis un appareil connecté (notification) : jamais celui qui est mis en cause.
async fn alert_refuse_me(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let row: Option<Alert> = sqlx::query_as(
        "SELECT id, user_id, session_id, device, place, created_at, refused_at FROM login_alerts WHERE id = $1 AND user_id = $2 AND created_at > now() - interval '7 days'",
    )
    .bind(id)
    .bind(u.id)
    .fetch_optional(&st.db)
    .await?;
    let a = row.ok_or_else(|| AppError::not_found("Cette alerte n'est plus valable"))?;
    if a.2 == u.session_id {
        return Err(AppError::bad_request("C'est l'appareil que vous utilisez en ce moment. Répondez depuis un autre appareil ou depuis le mail."));
    }
    refuse(&st, a).await
}

/// « Ce n'est pas moi » : l'appareil est déconnecté, et chaque connexion demandera un code par mail
/// jusqu'au changement de mot de passe.
async fn refuse(st: &AppState, a: Alert) -> ApiResult<Json<Value>> {
    let (id, user, session, device, place, at, refused) = a;
    let email_code: bool = sqlx::query_scalar("SELECT email_verified FROM users WHERE id = $1").bind(user).fetch_one(&st.db).await?;
    let email_code = email_code && crate::mail::enabled(st);
    // Répondre deux fois ne remet pas la protection après un changement de mot de passe.
    let done = match refused {
        Some(t) => t,
        None => {
            let mut tx = st.db.begin().await?;
            let t: DateTime<Utc> = sqlx::query_scalar("UPDATE login_alerts SET refused_at = now() WHERE id = $1 RETURNING refused_at").bind(id).fetch_one(&mut *tx).await?;
            sqlx::query("UPDATE sessions SET revoked = TRUE WHERE id = $1").bind(session).execute(&mut *tx).await?;
            sqlx::query("UPDATE users SET login_protected = TRUE WHERE id = $1").bind(user).execute(&mut *tx).await?;
            // Une clé d'accès ajoutée depuis cette connexion permettrait à l'intrus de revenir.
            sqlx::query("DELETE FROM passkeys WHERE user_id = $1 AND created_at >= $2").bind(user).bind(at).execute(&mut *tx).await?;
            tx.commit().await?;
            st.hub.disconnect_session(user, session);
            st.hub.send_user(user, &event("ACCOUNT_PROTECTED", json!({ "protected": true })));
            security::log_event(&st.db, "login_refused_by_user", Some(user), "", json!({ "device": device }));
            t
        }
    };
    Ok(Json(json!({ "device": device, "place": place, "at": at, "refused_at": done, "email_code": email_code })))
}

/// Un code par mail est-il exigé pour ce compte ? (« Ce n'est pas moi », mot de passe pas encore changé)
pub(super) async fn needs_mail_code(st: &AppState, user_id: i64) -> ApiResult<bool> {
    let p: bool = sqlx::query_scalar("SELECT login_protected AND email_verified FROM users WHERE id = $1").bind(user_id).fetch_one(&st.db).await?;
    Ok(p && crate::mail::enabled(st))
}

// ------------------------------------------------------------------ Compte en pause

/// Refus avec de quoi afficher la page « Votre compte est en pause ».
pub(super) fn paused_error(until: DateTime<Utc>, reason: Option<String>, contact: Option<String>) -> AppError {
    let end = (until.year() < 9999).then_some(until);
    AppError::new(axum::http::StatusCode::FORBIDDEN, "paused", "Votre compte est en pause").details(json!({ "reason": reason.unwrap_or_default(), "until": end, "contact": contact }))
}

pub(super) async fn check_paused(st: &AppState, user_id: i64) -> ApiResult<()> {
    let row: Option<(DateTime<Utc>, Option<String>)> =
        sqlx::query_as("SELECT LEAST(paused_until, '9999-01-01'::timestamptz), pause_reason FROM users WHERE id = $1 AND paused_until > now()")
            .bind(user_id)
            .fetch_optional(&st.db)
            .await?;
    match row {
        Some((until, reason)) => Err(paused_error(until, reason, super::pause_chat::token(st, user_id))),
        None => Ok(()),
    }
}

const OTHER_PAUSE: &str = "Une autre personne de l'équipe a décidé cette pause : demandez-lui, ou à un Administrateur";

const PAUSE_SQL: &str = "jsonb_build_object('id', u.id, 'username', u.username, 'display_name', u.display_name, 'avatar_url', u.avatar_url, 'staff', u.staff_role,
    'paused', coalesce(u.paused_until > now(), false), 'until', CASE WHEN u.paused_until > now() AND u.paused_until <> 'infinity' THEN u.paused_until END,
    'reason', CASE WHEN u.paused_until > now() THEN u.pause_reason END,
    'by', (SELECT jsonb_build_object('id', b.id, 'username', b.username, 'display_name', b.display_name) FROM users b WHERE b.id = u.paused_by AND u.paused_until > now()))";

#[derive(Deserialize)]
struct SearchQ {
    #[serde(default)]
    q: String,
}

/// Recherche réduite pour l'équipe : ni adresse e-mail, ni historique de connexion.
async fn pause_search(State(st): State<AppState>, u: AuthUser, axum::extract::Query(q): axum::extract::Query<SearchQ>) -> ApiResult<Json<Value>> {
    staff::require(&st, &u, "pause").await?;
    let term = q.q.trim().trim_start_matches(['@', '#']).to_lowercase().replace(['%', '_', '\\'], "");
    if term.is_empty() {
        return Ok(Json(json!([])));
    }
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg({PAUSE_SQL} ORDER BY u.id), '[]') FROM (SELECT * FROM users WHERE NOT is_bot AND (id::text = $1 OR lower(username) LIKE $1 || '%') ORDER BY id LIMIT 20) u"
    ))
    .bind(&term)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

async fn pause_list(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let mine = staff::rights(&st, u.id).await?;
    if !mine.contains(&"pause") && !mine.contains(&"unpause") {
        return Err(AppError::forbidden("Votre grade ne permet pas cette action"));
    }
    let v: Value = sqlx::query_scalar(&format!("SELECT coalesce(jsonb_agg({PAUSE_SQL} ORDER BY u.paused_until), '[]') FROM users u WHERE u.paused_until > now()")).fetch_one(&st.db).await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct PauseReq {
    reason: String,
    /// Durée en jours ; absent = sans date de retour.
    days: Option<i32>,
}

/// Renvoie vrai si la personne peut agir sur toutes les pauses, faux si elle est limitée aux siennes.
async fn pause_target(st: &AppState, u: &AuthUser, id: i64, right: &str) -> ApiResult<bool> {
    let mine = staff::rights(st, u.id).await?;
    if !mine.contains(&right) {
        return Err(AppError::forbidden("Votre grade ne permet pas cette action"));
    }
    let (staff, bot): (bool, bool) = sqlx::query_as("SELECT staff_role IS NOT NULL, is_bot FROM users WHERE id = $1")
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Utilisateur introuvable"))?;
    if id == super::OWNER_ID || bot || (staff && !u.is_owner()) {
        return Err(AppError::forbidden("Ce compte ne peut pas être mis en pause"));
    }
    Ok(mine.contains(&staff::PAUSE_ANY))
}

async fn pause(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<PauseReq>) -> ApiResult<Json<Value>> {
    let any = pause_target(&st, &u, id, "pause").await?;
    let reason = r.reason.trim().to_string();
    if reason.is_empty() || reason.chars().count() > 300 {
        return Err(AppError::bad_request("Écrivez une raison (300 caractères maximum) : la personne la verra"));
    }
    if r.days.is_some_and(|d| !(1..=365).contains(&d)) {
        return Err(AppError::bad_request("Durée invalide (1 à 365 jours)"));
    }
    if !any && r.days.is_none_or(|d| d > staff::PAUSE_DAYS) {
        return Err(AppError::forbidden("Votre grade permet une pause de 30 jours au plus"));
    }
    // Condition dans la requête : une pause posée entre-temps par quelqu'un d'autre n'est pas raccourcie.
    let until: Option<DateTime<Utc>> = sqlx::query_scalar(
        "UPDATE users SET pause_reason = $2, paused_by = $4, paused_until = CASE WHEN $3::int IS NULL THEN 'infinity'::timestamptz ELSE now() + make_interval(days => $3) END
         WHERE id = $1 AND ($5 OR paused_until IS NULL OR paused_until <= now() OR paused_by = $4) RETURNING LEAST(paused_until, '9999-01-01'::timestamptz)",
    )
    .bind(id)
    .bind(&reason)
    .bind(r.days)
    .bind(u.id)
    .bind(any)
    .fetch_optional(&st.db)
    .await?;
    let until = until.ok_or_else(|| AppError::forbidden(OTHER_PAUSE))?;
    sqlx::query("UPDATE sessions SET revoked = TRUE WHERE user_id = $1").bind(id).execute(&st.db).await?;
    let end = r.days.map(|_| until);
    // Les appareils ouverts affichent la page de pause avant d'être coupés.
    st.hub.send_user(id, &event("ACCOUNT_PAUSED", json!({ "reason": reason, "until": end, "contact": super::pause_chat::token(&st, id) })));
    st.hub.disconnect_user(id);
    crate::identity::suspend_user(&st, id).await?;
    for b in crate::features::botapi::owned_bots(&st, id).await {
        st.hub.disconnect_user(b);
    }
    security::log_event(&st.db, "admin_pause", Some(id), "", json!({ "reason": reason, "days": r.days, "by": u.id }));
    Ok(Json(json!({ "ok": true, "until": end })))
}

async fn unpause(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let any = pause_target(&st, &u, id, "unpause").await?;
    let n = sqlx::query("UPDATE users SET paused_until = NULL, pause_reason = NULL, paused_by = NULL WHERE id = $1 AND ($3 OR paused_by = $2)").bind(id).bind(u.id).bind(any).execute(&st.db).await?;
    if n.rows_affected() == 0 {
        return Err(AppError::forbidden(OTHER_PAUSE));
    }
    super::pause_chat::finish(&st, id).await?;
    security::log_event(&st.db, "admin_unpause", Some(id), "", json!({ "by": u.id }));
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Discussions masquées

const MASKED_MAX: usize = 100;

#[derive(Deserialize)]
struct CodeReq {
    code: String,
    #[serde(default)]
    password: String,
}

fn six(code: &str) -> ApiResult<()> {
    if code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit()) {
        return Ok(());
    }
    Err(AppError::bad_request("Le code contient 6 chiffres"))
}

/// Vérifie le code des discussions masquées : 5 erreurs bloquent les essais 15 minutes.
/// `Ok(None)` : aucun code choisi pour l'instant.
async fn check_code(st: &AppState, user: i64, code: &str) -> ApiResult<Option<()>> {
    six(code)?;
    let hash: Option<String> = sqlx::query_scalar("SELECT masked_code_hash FROM users WHERE id = $1").bind(user).fetch_one(&st.db).await?;
    let Some(hash) = hash else { return Ok(None) };
    let key = format!("masked:{user}");
    st.login_guard.try_begin(&key, 5).map_err(|s| AppError::too_many(format!("Trop de codes incorrects. Réessayez dans {} min.", s / 60 + 1)))?;
    if !verify_password(code, &hash) {
        return Err(AppError::forbidden("Code incorrect"));
    }
    st.login_guard.success(&key);
    Ok(Some(()))
}

async fn masked_ids(st: &AppState, user: i64) -> ApiResult<Vec<i64>> {
    let v: Option<Value> = sqlx::query_scalar("SELECT settings->'maskedDms' FROM users WHERE id = $1").bind(user).fetch_one(&st.db).await?;
    Ok(v.and_then(|v| v.as_array().map(|a| a.iter().filter_map(Value::as_i64).collect())).unwrap_or_default())
}

/// La liste vit dans les réglages (tous les appareils la reçoivent), mais seules ces routes l'écrivent.
async fn save_masked(st: &AppState, user: i64, ids: &[i64]) -> ApiResult<()> {
    let v: Value = sqlx::query_scalar("UPDATE users SET settings = settings || jsonb_build_object('maskedDms', to_jsonb($2::bigint[])) WHERE id = $1 RETURNING settings")
        .bind(user)
        .bind(ids)
        .fetch_one(&st.db)
        .await?;
    st.hub.send_user(user, &event("SETTINGS_UPDATE", v));
    Ok(())
}

async fn masked_open(State(st): State<AppState>, u: AuthUser, Json(r): Json<CodeReq>) -> ApiResult<Json<Value>> {
    // Même réponse sans code choisi et avec un mauvais code.
    check_code(&st, u.id, &r.code).await?.ok_or_else(|| AppError::forbidden("Code incorrect"))?;
    Ok(Json(json!({ "channels": masked_ids(&st, u.id).await? })))
}

async fn masked_add(State(st): State<AppState>, u: AuthUser, Path(channel): Path<i64>, Json(r): Json<CodeReq>) -> ApiResult<Json<Value>> {
    let mine: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM channels c JOIN channel_members m ON m.channel_id = c.id WHERE c.id = $1 AND m.user_id = $2 AND c.kind IN ('dm','group'))",
    )
    .bind(channel)
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    if !mine {
        return Err(AppError::not_found("Conversation introuvable"));
    }
    if check_code(&st, u.id, &r.code).await?.is_none() {
        // Première conversation masquée : ce code devient celui de toutes les suivantes.
        let hash = hash_password(&r.code)?;
        let set = sqlx::query("UPDATE users SET masked_code_hash = $2 WHERE id = $1 AND masked_code_hash IS NULL").bind(u.id).bind(hash).execute(&st.db).await?;
        if set.rows_affected() == 0 {
            return Err(AppError::conflict("Un code vient d'être choisi sur un autre appareil. Réessayez."));
        }
    }
    let mut ids = masked_ids(&st, u.id).await?;
    if !ids.contains(&channel) {
        if ids.len() >= MASKED_MAX {
            return Err(AppError::bad_request("100 conversations masquées au maximum"));
        }
        ids.push(channel);
        save_masked(&st, u.id, &ids).await?;
    }
    Ok(Json(json!({ "channels": ids })))
}

async fn masked_remove(State(st): State<AppState>, u: AuthUser, Path(channel): Path<i64>, Json(r): Json<CodeReq>) -> ApiResult<Json<Value>> {
    check_code(&st, u.id, &r.code).await?.ok_or_else(|| AppError::forbidden("Code incorrect"))?;
    let mut ids = masked_ids(&st, u.id).await?;
    ids.retain(|c| *c != channel);
    save_masked(&st, u.id, &ids).await?;
    Ok(Json(json!({ "channels": ids })))
}

/// Code oublié : le mot de passe Zouplin permet d'en choisir un autre.
async fn masked_new_code(State(st): State<AppState>, u: AuthUser, Json(r): Json<CodeReq>) -> ApiResult<Json<Value>> {
    six(&r.code)?;
    let pw: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    check_own_password(&st, u.id, &r.password, &pw)?;
    sqlx::query("UPDATE users SET masked_code_hash = $2 WHERE id = $1").bind(u.id).bind(hash_password(&r.code)?).execute(&st.db).await?;
    st.login_guard.success(&format!("masked:{}", u.id));
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Mot de passe déjà volé

static PWNED_URL: Lazy<String> = Lazy::new(|| std::env::var("PWNED_API_URL").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| "https://api.pwnedpasswords.com/range".into()));
static PWNED_CACHE: Lazy<DashMap<String, (Instant, String)>> = Lazy::new(DashMap::new);

/// Empreintes volées commençant par ces 5 caractères (Have I Been Pwned, gratuit et sans clé). La suite de
/// l'empreinte n'est jamais envoyée : l'appareil cherche lui-même dans la liste. Passer par Zouplin évite
/// aussi de montrer l'adresse IP de la personne à ce service.
async fn pwned(State(st): State<AppState>, Path(prefix): Path<String>) -> ApiResult<String> {
    if prefix.len() != 5 || !prefix.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AppError::bad_request("Empreinte invalide"));
    }
    let prefix = prefix.to_uppercase();
    if let Some(c) = PWNED_CACHE.get(&prefix).filter(|c| c.0.elapsed() < Duration::from_secs(3600)) {
        return Ok(c.1.clone());
    }
    let down = || AppError::unavailable("Vérification indisponible");
    let res = st
        .http
        .get(format!("{}/{prefix}", PWNED_URL.trim_end_matches('/')))
        .header("Add-Padding", "true")
        .header("User-Agent", "messagerie-verification-mot-de-passe")
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .map_err(|_| down())?;
    if !res.status().is_success() {
        return Err(down());
    }
    let body = res.text().await.map_err(|_| down())?;
    // Lignes « SUFFIXE:nombre » ; celles à 0 sont du remplissage.
    let list: String = body.lines().map(str::trim).filter(|l| !l.ends_with(":0")).filter_map(|l| l.split(':').next()).filter(|s| s.len() == 35).collect::<Vec<_>>().join("\n");
    if PWNED_CACHE.len() > 200 {
        PWNED_CACHE.clear();
    }
    PWNED_CACHE.insert(prefix, (Instant::now(), list.clone()));
    Ok(list)
}
