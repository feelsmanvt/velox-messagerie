//! Raisons toutes prêtes : des textes et une sanction conseillée, choisis d'un appui au moment d'agir.

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    servers::{self, perm},
    social::clean,
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/mod-reasons", get(read).put(write))
}

async fn load(st: &AppState, id: i64) -> ApiResult<Json<Value>> {
    Ok(Json(
        sqlx::query_scalar("SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'label', label, 'text', text, 'action', action, 'seconds', seconds) ORDER BY position, id), '[]') FROM mod_reasons WHERE server_id = $1")
            .bind(id)
            .fetch_one(&st.db)
            .await?,
    ))
}

async fn read(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let p = servers::member_perms(&st, id, u.id).await?.unwrap_or(0);
    if p & (perm::KICK_MEMBERS | perm::BAN_MEMBERS | perm::MANAGE_MESSAGES | perm::MANAGE_SERVER) == 0 {
        return Err(AppError::forbidden("Réservé à l'équipe du serveur"));
    }
    load(&st, id).await
}

#[derive(Deserialize)]
struct Reason {
    label: String,
    text: String,
    action: String,
    #[serde(default)]
    seconds: i64,
}

async fn write(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(list): Json<Vec<Reason>>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    if list.len() > 25 {
        return Err(AppError::bad_request("25 raisons au maximum"));
    }
    let mut tx = st.db.begin().await?;
    sqlx::query("SELECT 1 FROM servers WHERE id = $1 FOR UPDATE").bind(id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM mod_reasons WHERE server_id = $1").bind(id).execute(&mut *tx).await?;
    for (i, r) in list.iter().enumerate() {
        let (label, text) = (clean(&r.label, 40), clean(&r.text, 400));
        let secs = if r.action == "timeout" { r.seconds } else { 0 };
        if label.is_empty() || text.is_empty() || !matches!(r.action.as_str(), "warn" | "timeout" | "kick" | "ban") || (r.action == "timeout" && !(60..=28 * 86400).contains(&secs)) {
            return Err(AppError::bad_request("Chaque raison a un nom, un texte et une sanction"));
        }
        sqlx::query("INSERT INTO mod_reasons (server_id, label, text, action, seconds, position) VALUES ($1,$2,$3,$4,$5,$6)").bind(id).bind(label).bind(text).bind(&r.action).bind(secs).bind(i as i32).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    servers::audit(&st, id, u.id, "mod_reasons", "server", Some(id), json!({"count": list.len()})).await;
    load(&st, id).await
}
