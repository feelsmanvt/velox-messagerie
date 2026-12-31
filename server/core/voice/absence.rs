//! Salon d'absence : une personne inactive en vocal est déplacée dans un salon choisi par le serveur.
//!
//! L'appareil signale une activité (parler, écrire, toucher l'écran, jouer) au plus une fois par
//! minute. Une ancienne version de Zouplin, qui ne signale rien, n'est jamais déplacée. Une personne
//! qui partage son écran ou sa caméra, ou dont l'appel a une activité en cours, ne l'est pas non plus.

use std::time::{Duration, Instant};

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use dashmap::DashMap;
use once_cell::sync::Lazy;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{activity, current_room, leave, sharing};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::event,
    servers::{self, perm},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/absence", get(read).put(save))
}

/// Dernier signe d'activité de chaque personne en vocal.
static SEEN: Lazy<DashMap<i64, Instant>> = Lazy::new(DashMap::new);

pub fn alive(st: &AppState, user: i64) {
    if current_room(st, user).is_some() {
        SEEN.insert(user, Instant::now());
    }
}

pub fn forget(user: i64) {
    SEEN.remove(&user);
}

/// Toutes les minutes : déplace les personnes inactives.
pub async fn sweep(st: &AppState) {
    let idle: Vec<(i64, Duration)> = SEEN.iter().map(|e| (*e.key(), e.value().elapsed())).collect();
    for (uid, quiet) in idle {
        let Some(ch) = current_room(st, uid) else {
            forget(uid);
            continue;
        };
        if quiet < Duration::from_secs(60) {
            continue;
        }
        let row: Option<(i64, i32, String, String)> = sqlx::query_as(
            "SELECT a.id, s.afk_minutes, a.name, c.name FROM channels c JOIN servers s ON s.id = c.server_id
             JOIN channels a ON a.id = s.afk_channel_id AND a.server_id = s.id AND a.kind = 'voice' WHERE c.id = $1",
        )
        .bind(ch)
        .fetch_optional(&st.db)
        .await
        .ok()
        .flatten();
        let Some((target, minutes, name, from)) = row else { continue };
        let (screen, video) = sharing(st, ch, uid);
        if target == ch || quiet < Duration::from_secs(minutes.max(0) as u64 * 60) || screen || video || activity::running(ch) {
            continue;
        }
        if !messaging::channel_ctx(st, uid, target).await.is_ok_and(|c| c.can(perm::CONNECT)) {
            continue; // salon d'absence fermé à cette personne : elle reste où elle est
        }
        forget(uid);
        st.hub.send_user(uid, &event("VOICE_ABSENT", json!({"channel_id": target, "name": name, "from": ch, "from_name": from, "minutes": minutes})));
        // L'appareil change de salon lui-même ; sans réponse, la personne quitte simplement le vocal.
        let st = st.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(20)).await;
            if current_room(&st, uid) == Some(ch) && !SEEN.contains_key(&uid) {
                leave(&st, uid).await;
                st.hub.send_user(uid, &event("VOICE_STATE_UPDATE", json!({"channel_id": ch, "user_id": uid, "state": null, "joined": false})));
            }
        });
    }
}

async fn read(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let (channel, minutes): (Option<i64>, i32) = sqlx::query_as("SELECT afk_channel_id, afk_minutes FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    Ok(Json(json!({ "channel_id": channel, "minutes": minutes })))
}

#[derive(Deserialize)]
struct SaveReq {
    /// Absent ou nul : salon d'absence désactivé.
    channel_id: Option<i64>,
    minutes: i32,
}

async fn save(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<SaveReq>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    if ![5, 15, 30, 60].contains(&r.minutes) {
        return Err(AppError::bad_request("Délai : 5, 15, 30 ou 60 minutes"));
    }
    if let Some(c) = r.channel_id {
        let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channels WHERE id = $1 AND server_id = $2 AND kind = 'voice')").bind(c).bind(id).fetch_one(&st.db).await?;
        if !ok {
            return Err(AppError::bad_request("Choisissez un salon vocal de ce serveur"));
        }
    }
    sqlx::query("UPDATE servers SET afk_channel_id = $2, afk_minutes = $3 WHERE id = $1").bind(id).bind(r.channel_id).bind(r.minutes).execute(&st.db).await?;
    servers::audit(&st, id, u.id, "server_update", "server", Some(id), json!({"absence_channel": r.channel_id, "absence_minutes": r.minutes})).await;
    Ok(Json(json!({ "channel_id": r.channel_id, "minutes": r.minutes })))
}
