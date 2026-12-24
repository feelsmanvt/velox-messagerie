//! Salons temporaires : rejoindre un salon vocal « Créer un salon » crée un salon vocal personnel
//! (« Salon de pseudo ») dans la même catégorie ; il est supprimé dès qu'il est vide.
//! Son créateur peut le renommer.

use axum::{
    extract::{Path, State},
    routing::patch,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::ChannelCtx,
    notifications::event,
    servers::{self, perm},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/channels/{id}/temp", patch(update_temp))
}

/// Si `ch` est un salon « Créer un salon », crée le salon temporaire et renvoie son identifiant.
pub async fn redirect(st: &AppState, user: &AuthUser, ch: i64, ctx: &ChannelCtx) -> Option<i64> {
    let sid = ctx.server_id?;
    let row: Option<(bool, Option<i64>, i32)> = sqlx::query_as("SELECT temp_creator, category_id, position FROM channels WHERE id = $1")
        .bind(ch)
        .fetch_optional(&st.db)
        .await
        .ok()
        .flatten();
    let (creator, category, position) = row?;
    if !creator || !ctx.can(perm::CONNECT) {
        return None;
    }
    // Déjà propriétaire d'un salon temporaire sur ce serveur : on l'y renvoie.
    let existing: Option<i64> = sqlx::query_scalar("SELECT id FROM channels WHERE server_id = $1 AND temp_owner = $2 LIMIT 1")
        .bind(sid)
        .bind(user.id)
        .fetch_optional(&st.db)
        .await
        .ok()
        .flatten();
    if existing.is_some() {
        return existing;
    }
    if st.actions.check(&st.db, user.id, "temp_voice").is_err() {
        st.hub.send_user(user.id, &event("VOICE_ERROR", json!({"message": "Trop de salons créés en peu de temps : patientez un peu"})));
        return None;
    }
    let name: String = sqlx::query_scalar("SELECT coalesce(display_name, username) FROM users WHERE id = $1")
        .bind(user.id)
        .fetch_one(&st.db)
        .await
        .unwrap_or_else(|_| user.username.clone());
    let name: String = format!("Salon de {name}").chars().take(64).collect();
    let id: Option<i64> = sqlx::query_scalar(
        "INSERT INTO channels (server_id, category_id, kind, name, position, temp_owner, emoji) VALUES ($1,$2,'voice',$3,$4,$5,'🔊') RETURNING id",
    )
    .bind(sid)
    .bind(category)
    .bind(&name)
    .bind(position + 1)
    .bind(user.id)
    .fetch_one(&st.db)
    .await
    .ok();
    let id = id?;
    // Les dérogations du salon « Créer un salon » s'appliquent aussi au salon créé.
    let _ = sqlx::query(
        "INSERT INTO channel_overwrites (channel_id, kind, target_id, allow, deny) SELECT $2, kind, target_id, allow, deny FROM channel_overwrites WHERE channel_id = $1",
    )
    .bind(ch)
    .bind(id)
    .execute(&st.db)
    .await;
    servers::broadcast_server(st, sid, event("SERVER_UPDATE", json!({"server_id": sid}))).await;
    Some(id)
}

#[derive(Deserialize)]
struct TempReq {
    name: Option<String>,
}

async fn update_temp(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<TempReq>) -> ApiResult<Json<Value>> {
    let row: Option<(i64, Option<i64>)> = sqlx::query_as("SELECT server_id, temp_owner FROM channels WHERE id = $1").bind(id).fetch_optional(&st.db).await?;
    let (sid, owner) = row.ok_or_else(|| AppError::not_found("Salon introuvable"))?;
    if owner != Some(u.id) {
        servers::require_channel_perm(&st, sid, id, u.id, perm::MANAGE_CHANNELS).await?;
    } else {
        // Le propriétaire du salon temporaire doit toujours pouvoir y entrer (exclu, banni ou parti : non).
        let ctx = crate::messaging::channel_ctx(&st, u.id, id).await?;
        if !ctx.can(perm::CONNECT) {
            return Err(AppError::forbidden("Vous n'avez plus accès à ce salon"));
        }
    }
    if owner.is_none() {
        return Err(AppError::bad_request("Ce salon n'est pas un salon temporaire"));
    }
    let name: Option<String> = r.name.map(|n| n.trim().chars().take(64).collect()).filter(|n: &String| !n.is_empty());
    sqlx::query("UPDATE channels SET name = COALESCE($2, name) WHERE id = $1")
        .bind(id)
        .bind(&name)
        .execute(&st.db)
        .await?;
    servers::broadcast_server(&st, sid, event("SERVER_UPDATE", json!({"server_id": sid}))).await;
    Ok(Json(json!({ "ok": true })))
}

/// Supprime les salons temporaires vides (créés depuis plus d'une minute, pour laisser le temps de s'y connecter).
pub async fn cleanup(st: &AppState) {
    let rows: Vec<(i64, i64)> = sqlx::query_as("SELECT id, server_id FROM channels WHERE temp_owner IS NOT NULL AND kind = 'voice' AND created_at < now() - interval '1 minute'")
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
    for (id, sid) in rows {
        if !crate::voice::room_members(st, id).is_empty() {
            continue;
        }
        if sqlx::query("DELETE FROM channels WHERE id = $1").bind(id).execute(&st.db).await.is_ok() {
            servers::broadcast_server(st, sid, event("SERVER_UPDATE", json!({"server_id": sid}))).await;
        }
    }
}
