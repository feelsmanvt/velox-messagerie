//! Soundboard : sons courts ajoutés par le serveur, joués en vocal. Le serveur relaie l'ordre
//! « jouer » aux personnes du même salon vocal, chacune joue le son chez elle.
//! Emplacements (emojis, autocollants, sons) : selon le niveau de boost, plus les emplacements
//! supplémentaires offerts par l'administration (« stockage en plus »).

use axum::{
    extract::{Path, State},
    routing::{delete, get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::event,
    servers::{self, perm},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/sounds", get(list).post(create))
        .route("/servers/{id}/sounds/{sid}", delete(remove))
        .route("/servers/{id}/sounds/{sid}/play", post(play))
}

/// Nombre d'emplacements pour un type d'élément ("emoji", "sticker", "sound").
pub async fn slots(st: &AppState, server_id: i64, kind: &str) -> ApiResult<i64> {
    let level = crate::community::server_level(st, server_id).await? as i64;
    let (official, extra): (bool, i32) = sqlx::query_as("SELECT is_official, extra_slots FROM servers WHERE id = $1").bind(server_id).fetch_one(&st.db).await?;
    let base = match kind {
        "sound" => [8, 16, 24, 48][level.clamp(0, 3) as usize],
        _ => [50, 100, 150, 250][level.clamp(0, 3) as usize],
    };
    let extra = if kind == "sound" { extra as i64 / 4 } else { extra as i64 };
    Ok(if official { base.max(500) } else { base + extra })
}

async fn list(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Accès refusé"))?;
    let sounds: Value = sqlx::query_scalar("SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id), '[]') FROM server_sounds s WHERE server_id = $1")
        .bind(id)
        .fetch_one(&st.db)
        .await?;
    Ok(Json(json!({ "sounds": sounds, "slots": slots(&st, id, "sound").await? })))
}

#[derive(Deserialize)]
struct SoundReq {
    name: String,
    url: String,
    #[serde(default)]
    emoji: Option<String>,
    #[serde(default)]
    volume: Option<f32>,
    /// Taille annoncée par le client (ignorée : seule la taille réelle sur disque compte).
    #[allow(dead_code)]
    #[serde(default)]
    size: Option<u64>,
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<SoundReq>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_EMOJIS).await?;
    let name: String = r.name.trim().chars().take(32).collect();
    let audio = [".mp3", ".ogg", ".weba", ".m4a", ".wav"].iter().any(|e| r.url.ends_with(e));
    // Nom de fichier simple uniquement : un chemin absolu, un lecteur Windows (C:) ou un chemin réseau
    // (\\hôte) ferait sortir join() du dossier des médias.
    let file = r.url.strip_prefix("/media/").unwrap_or("");
    let simple = !file.is_empty() && !file.starts_with('.') && file.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if name.is_empty() || !simple || !audio {
        return Err(AppError::bad_request("Son invalide : nom et fichier audio (mp3, ogg, wav, m4a) envoyé sur Zouplin"));
    }
    // Fichier sur disque (il doit exister) : 1 Mo au plus (environ 5 secondes).
    let size = tokio::fs::metadata(st.cfg.media_dir.join(file)).await.map(|m| m.len()).unwrap_or(0);
    if size == 0 || size > 1024 * 1024 {
        return Err(AppError::bad_request("Son trop long : 1 Mo au maximum (environ 5 secondes)"));
    }
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM server_sounds WHERE server_id = $1").bind(id).fetch_one(&st.db).await?;
    let max = slots(&st, id, "sound").await?;
    if n >= max {
        return Err(AppError::bad_request(format!("Limite de {max} sons atteinte : boostez le serveur pour en ajouter plus")));
    }
    let emoji: Option<String> = r.emoji.map(|e| e.chars().take(8).collect()).filter(|e: &String| !e.trim().is_empty());
    let v: Value = sqlx::query_scalar(
        "INSERT INTO server_sounds (server_id, name, emoji, url, volume, creator_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING to_jsonb(server_sounds)",
    )
    .bind(id)
    .bind(&name)
    .bind(&emoji)
    .bind(&r.url)
    .bind(r.volume.unwrap_or(1.0).clamp(0.1, 1.0))
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    servers::audit(&st, id, u.id, "sound_create", "sound", v["id"].as_i64(), json!({"name": name})).await;
    servers::broadcast_server(&st, id, event("SOUNDS_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(v))
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path((id, sid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_EMOJIS).await?;
    let name: Option<String> = sqlx::query_scalar("DELETE FROM server_sounds WHERE id = $1 AND server_id = $2 RETURNING name").bind(sid).bind(id).fetch_optional(&st.db).await?;
    let name = name.ok_or_else(|| AppError::not_found("Son introuvable"))?;
    servers::audit(&st, id, u.id, "sound_delete", "sound", Some(sid), json!({"name": name})).await;
    servers::broadcast_server(&st, id, event("SOUNDS_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({ "ok": true })))
}

/// Joue un son dans le salon vocal où se trouve l'utilisateur (il doit pouvoir y parler).
async fn play(State(st): State<AppState>, u: AuthUser, Path((id, sid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "sound_play")?;
    let ch = crate::voice::current_room(&st, u.id).ok_or_else(|| AppError::bad_request("Rejoignez d'abord un salon vocal"))?;
    let ctx = messaging::channel_ctx(&st, u.id, ch).await?;
    if ctx.server_id != Some(id) {
        return Err(AppError::bad_request("Ce son appartient à un autre serveur"));
    }
    if !ctx.can(perm::SPEAK) || !crate::voice::can_speak_on_stage(&st, ch, u.id) {
        return Err(AppError::forbidden("Vous ne pouvez pas parler dans ce salon"));
    }
    let sound: Option<Value> = sqlx::query_scalar("SELECT to_jsonb(s) FROM server_sounds s WHERE id = $1 AND server_id = $2").bind(sid).bind(id).fetch_optional(&st.db).await?;
    let sound = sound.ok_or_else(|| AppError::not_found("Son introuvable"))?;
    let ids = crate::voice::room_members(&st, ch);
    st.hub.send_users(&ids, &event("SOUND_PLAY", json!({"channel_id": ch, "user_id": u.id, "sound": sound})));
    Ok(Json(json!({ "ok": true })))
}
