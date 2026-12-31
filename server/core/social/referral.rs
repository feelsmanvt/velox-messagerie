//! Parrainage : un lien personnel `/parrain/<code>`. Le badge arrive dès que l'ami est inscrit (et a
//! confirmé son adresse e-mail quand Zouplin la demande).

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::notify,
    state::AppState,
    users::{self, MINI_USER_SQL},
};

/// (amis inscrits, succès débloqué)
const BADGES: [(i64, &str); 3] = [(1, "referral_1"), (5, "referral_5"), (10, "referral_10")];

pub fn routes() -> Router<AppState> {
    Router::new().route("/me/referral", get(mine)).route("/referral/{code}", get(who))
}

fn valid(code: &str) -> bool {
    (4..=45).contains(&code.len()) && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

async fn code_of(st: &AppState, uid: i64) -> ApiResult<String> {
    for _ in 0..5 {
        if let Some(c) = sqlx::query_scalar::<_, Option<String>>("SELECT referral_code FROM users WHERE id = $1").bind(uid).fetch_one(&st.db).await? {
            return Ok(c);
        }
        let tail = crate::security::crypto::random_code(8).to_lowercase();
        // En cas de code déjà pris, l'index refuse et on recommence.
        let _ = sqlx::query("UPDATE users SET referral_code = lower(username) || '-' || $2 WHERE id = $1 AND referral_code IS NULL").bind(uid).bind(&tail).execute(&st.db).await;
    }
    Err(AppError::internal())
}

async fn mine(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let code = code_of(&st, u.id).await?;
    let friends: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('user', {MINI_USER_SQL}, 'at', r.created_at) ORDER BY r.created_at DESC), '[]') FROM referrals r JOIN users u ON u.id = r.user_id WHERE r.sponsor_id = $1 AND r.confirmed"
    ))
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({ "url": format!("{}/parrain/{code}", st.cfg.public_url.trim_end_matches('/')), "friends": friends })))
}

/// Qui invite : affiché au-dessus du formulaire d'inscription (lien donné par la personne elle-même).
async fn who(State(st): State<AppState>, Path(code): Path<String>) -> ApiResult<Json<Value>> {
    let row: Option<(String, Option<String>)> = if valid(&code) {
        sqlx::query_as("SELECT coalesce(display_name, username), avatar_url FROM users WHERE referral_code = lower($1) AND (banned_until IS NULL OR banned_until <= now())").bind(&code).fetch_optional(&st.db).await?
    } else {
        None
    };
    let (name, avatar) = row.ok_or_else(|| AppError::not_found("Ce lien de parrainage n'existe pas"))?;
    Ok(Json(json!({ "name": name, "avatar_url": avatar })))
}

/// À l'inscription : retient qui a invité. Un code inconnu ne bloque jamais l'inscription.
pub async fn remember(st: &AppState, uid: i64, code: &str) {
    if valid(code) {
        let _ = sqlx::query("INSERT INTO referrals (user_id, sponsor_id) SELECT $1, id FROM users WHERE referral_code = lower($2) AND id <> $1 AND (banned_until IS NULL OR banned_until <= now()) AND NOT is_bot ON CONFLICT DO NOTHING").bind(uid).bind(code).execute(&st.db).await;
    }
}

/// Compte utilisable (adresse confirmée si elle est demandée) : le parrain reçoit son badge.
pub async fn confirm(st: &AppState, uid: i64) {
    let sponsor: Option<i64> = sqlx::query_scalar("UPDATE referrals SET confirmed = TRUE WHERE user_id = $1 AND NOT confirmed RETURNING sponsor_id").bind(uid).fetch_optional(&st.db).await.ok().flatten();
    let Some(sponsor) = sponsor else { return };
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM referrals WHERE sponsor_id = $1 AND confirmed").bind(sponsor).fetch_one(&st.db).await.unwrap_or(0);
    let name: String = sqlx::query_scalar("SELECT username FROM users WHERE id = $1").bind(uid).fetch_one(&st.db).await.unwrap_or_default();
    notify(st, sponsor, "referral", json!({ "from": uid, "username": name })).await;
    for (min, code) in BADGES {
        if n >= min {
            users::unlock_achievement(st, sponsor, code).await;
        }
    }
}
