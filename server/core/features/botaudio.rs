//! Bots en vocal : un bot diffuse un son, une musique ou une radio dans un salon vocal.
//! Le son n'est pas mixé par le serveur : chaque personne présente le lit chez elle, calé sur
//! l'heure de départ (les nouveaux arrivants reprennent au bon endroit). Une personne peut
//! baisser ou couper ce son pour elle seule.

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use chrono::Utc;
use dashmap::DashMap;
use once_cell::sync::Lazy;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::event,
    servers::perm,
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/channels/{id}/audio", get(current).post(play).delete(stop))
}

/// Son en cours par salon vocal.
static PLAYING: Lazy<DashMap<i64, Value>> = Lazy::new(DashMap::new);

#[derive(Deserialize)]
struct PlayReq {
    /// Adresse https:// (fichier ou radio en direct) ou fichier envoyé sur Zouplin (/media/…).
    url: String,
    #[serde(default)]
    title: String,
    /// 0 à 1 (1 par défaut).
    volume: Option<f64>,
    /// Rejouer en boucle à la fin.
    #[serde(default, rename = "loop")]
    looped: bool,
    /// Flux en direct (radio) : pas de calage sur l'heure de départ.
    #[serde(default)]
    live: bool,
}

async fn play(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<PlayReq>) -> ApiResult<Json<Value>> {
    let is_bot: bool = sqlx::query_scalar("SELECT is_bot FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    if !is_bot {
        return Err(AppError::forbidden("Réservé aux bots (les membres utilisent la soundboard)"));
    }
    st.actions.check(&st.db, u.id, "sound_play")?;
    let ctx = messaging::channel_ctx(&st, u.id, id).await?;
    if ctx.kind != "voice" && ctx.kind != "stage" {
        return Err(AppError::bad_request("Ce n'est pas un salon vocal"));
    }
    if !ctx.can(perm::CONNECT) || !ctx.can(perm::SPEAK) {
        return Err(AppError::forbidden("Le bot n'a pas la permission de parler dans ce salon"));
    }
    if !may_play(&st, u.id, id).await {
        return Err(AppError::forbidden("Le bot ne peut pas parler dans ce salon pour l'instant (exclusion temporaire, règlement ou scène)"));
    }
    let url = r.url.trim();
    if !(url.starts_with("https://") || (url.starts_with("/media/") && !url.contains(".."))) || url.len() > 500 {
        return Err(AppError::bad_request("Adresse du son : https:// ou fichier envoyé sur Zouplin (/media/…)"));
    }
    let bot = crate::users::public_user(&st, u.id).await?;
    let state = json!({
        "channel_id": id, "bot": bot, "url": url, "title": r.title.trim().chars().take(120).collect::<String>(),
        "volume": r.volume.unwrap_or(1.0).clamp(0.0, 1.0), "loop": r.looped, "live": r.live, "started_at": Utc::now().timestamp_millis(),
    });
    PLAYING.insert(id, state.clone());
    let ids = crate::voice::room_members(&st, id);
    st.hub.send_users(&ids, &event("VOICE_AUDIO", state.clone()));
    // Droits revérifiés pendant la diffusion : bot exclu, retiré ou privé de parole = son arrêté.
    let (bot_id, started) = (u.id, state["started_at"].clone());
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            let same = PLAYING.get(&id).is_some_and(|p| p["started_at"] == started && p["bot"]["id"].as_i64() == Some(bot_id));
            if !same {
                break;
            }
            if !may_play(&st, bot_id, id).await {
                end(&st, id, "forbidden");
                break;
            }
        }
    });
    Ok(Json(state))
}

/// Mêmes conditions que pour prendre la parole : droits du salon, pas d'exclusion, règlement accepté,
/// et sur une scène, être orateur ou membre de l'équipe.
async fn may_play(st: &AppState, bot: i64, channel: i64) -> bool {
    let Ok(ctx) = messaging::channel_ctx(st, bot, channel).await else { return false };
    if !ctx.can(perm::CONNECT) || !ctx.can(perm::SPEAK) {
        return false;
    }
    if let Some(sid) = ctx.server_id {
        if messaging::server_write_guard(st, sid, bot).await.is_err() {
            return false;
        }
    }
    ctx.kind != "stage" || ctx.can(perm::MANAGE_CHANNELS) || ctx.can(perm::MANAGE_EVENTS) || crate::voice::can_speak_on_stage(st, channel, bot)
}

async fn stop(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let ctx = messaging::channel_ctx(&st, u.id, id).await?;
    let owner = PLAYING.get(&id).and_then(|p| p["bot"]["id"].as_i64());
    let Some(bot) = owner else { return Ok(Json(json!({ "ok": true }))) };
    // Le bot lui-même, ou un modérateur du salon, peut arrêter la diffusion.
    if bot != u.id && !(ctx.server_id.is_some() && ctx.can(perm::MANAGE_CHANNELS)) {
        return Err(AppError::forbidden("Seul le bot ou un modérateur peut arrêter ce son"));
    }
    end(&st, id, if bot == u.id { "stopped" } else { "moderator" });
    Ok(Json(json!({ "ok": true })))
}

async fn current(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    messaging::channel_ctx(&st, u.id, id).await?;
    Ok(Json(PLAYING.get(&id).map(|p| p.clone()).unwrap_or(Value::Null)))
}

fn end(st: &AppState, channel: i64, reason: &str) {
    if let Some((_, p)) = PLAYING.remove(&channel) {
        let ev = event("VOICE_AUDIO_STOP", json!({"channel_id": channel, "reason": reason}));
        st.hub.send_users(&crate::voice::room_members(st, channel), &ev);
        if let Some(bot) = p["bot"]["id"].as_i64() {
            st.hub.send_user(bot, &ev);
        }
    }
}

/// Quelqu'un rejoint le salon : il reçoit le son en cours.
pub fn on_join(st: &AppState, channel: i64, user: i64) {
    if let Some(p) = PLAYING.get(&channel) {
        st.hub.send_user(user, &event("VOICE_AUDIO", p.clone()));
    }
}

/// Salon vide : la diffusion s'arrête (le bot est prévenu par VOICE_AUDIO_STOP).
pub fn on_empty(st: &AppState, channel: i64) {
    end(st, channel, "empty");
}
