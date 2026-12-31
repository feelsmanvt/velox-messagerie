//! Bouton « Calme » : ralentir, passer en lecture seule ou fermer tout un serveur d'un appui.
//! Rien n'est changé dans les salons : la règle s'ajoute par-dessus, puis disparaît à l'heure choisie.

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Duration, Utc};
use dashmap::DashMap;
use once_cell::sync::Lazy;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{audit, broadcast_server, member_perms, perm, require_perm};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::ChannelCtx,
    notifications::event,
    state::AppState,
};

pub const SLOW_SECS: i64 = 30;

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/calm", get(read).put(start).delete(stop))
}

#[derive(Clone)]
pub struct Calm {
    pub mode: String,
    pub except: Vec<i64>,
    message: String,
    by: Option<i64>,
    pub until: DateTime<Utc>,
}

/// État en mémoire : chaque message le consulte. Rempli à la première question, vidé à chaque changement.
static STATE: Lazy<DashMap<i64, Option<Calm>>> = Lazy::new(DashMap::new);

pub async fn now(st: &AppState, sid: i64) -> ApiResult<Option<Calm>> {
    if let Some(c) = STATE.get(&sid) {
        return Ok(c.clone().filter(|c| c.until > Utc::now()));
    }
    let row: Option<(String, Vec<i64>, String, Option<i64>, DateTime<Utc>)> =
        sqlx::query_as("SELECT mode, except_ids, message, by_id, until FROM server_calm WHERE server_id = $1 AND until > now()").bind(sid).fetch_optional(&st.db).await?;
    let c = row.map(|(mode, except, message, by, until)| Calm { mode, except, message, by, until });
    STATE.insert(sid, c.clone());
    Ok(c)
}

fn json_of(c: &Calm) -> Value {
    json!({"mode": c.mode, "except": c.except, "message": c.message, "by": c.by, "until": c.until})
}

pub async fn view(st: &AppState, sid: i64) -> Value {
    now(st, sid).await.ok().flatten().map_or(Value::Null, |c| json_of(&c))
}

/// Écrire dans un salon pendant le mode calme. Renvoie le délai entre deux messages, s'il y en a un.
/// L'équipe (Gérer les messages) n'est pas concernée.
pub async fn write_guard(st: &AppState, ctx: &ChannelCtx) -> ApiResult<i64> {
    let Some(sid) = ctx.server_id else { return Ok(0) };
    if ctx.can(perm::MANAGE_MESSAGES) || ctx.ticket_owner.is_some() {
        return Ok(0);
    }
    let Some(c) = now(st, sid).await? else { return Ok(0) };
    if c.except.contains(&ctx.root_id) {
        return Ok(0);
    }
    match c.mode.as_str() {
        "slow" => Ok(SLOW_SECS),
        _ => Err(AppError::forbidden(if c.message.is_empty() { "Le serveur est en pause : seule l'équipe peut écrire pour le moment".to_string() } else { c.message })),
    }
}

/// Entrer dans un salon vocal ou arriver sur le serveur : refusé seulement quand tout est fermé.
pub async fn entry_guard(st: &AppState, sid: i64, channel: Option<i64>) -> ApiResult<()> {
    match now(st, sid).await? {
        Some(c) if c.mode == "closed" && !channel.is_some_and(|ch| c.except.contains(&ch)) => {
            Err(AppError::forbidden(if c.message.is_empty() { "Le serveur est fermé pour le moment, réessayez plus tard".to_string() } else { c.message }))
        }
        _ => Ok(()),
    }
}

async fn read(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Non membre"))?;
    Ok(Json(view(&st, id).await))
}

#[derive(Deserialize)]
struct Start {
    mode: String,
    minutes: i64,
    #[serde(default)]
    except: Vec<i64>,
    #[serde(default)]
    message: String,
}

async fn start(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Start>) -> ApiResult<Json<Value>> {
    let p = require_perm(&st, id, u.id, perm::MANAGE_CHANNELS).await?;
    if p & perm::MANAGE_MESSAGES == 0 {
        return Err(AppError::forbidden("Il faut aussi la permission « Gérer les messages »"));
    }
    if !matches!(r.mode.as_str(), "slow" | "read" | "closed") || !(5..=10080).contains(&r.minutes) {
        return Err(AppError::bad_request("Choisissez un mode et une durée de 5 minutes à 7 jours"));
    }
    let except: Vec<i64> = sqlx::query_scalar("SELECT id FROM channels WHERE server_id = $1 AND parent_channel_id IS NULL AND id = ANY($2) LIMIT 50").bind(id).bind(&r.except).fetch_all(&st.db).await?;
    let c = Calm { mode: r.mode, except, message: crate::social::clean(&r.message, 200), by: Some(u.id), until: Utc::now() + Duration::minutes(r.minutes) };
    sqlx::query(
        "INSERT INTO server_calm (server_id, mode, except_ids, message, by_id, until) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (server_id) DO UPDATE SET mode = $2, except_ids = $3, message = $4, by_id = $5, until = $6",
    )
    .bind(id)
    .bind(&c.mode)
    .bind(&c.except)
    .bind(&c.message)
    .bind(u.id)
    .bind(c.until)
    .execute(&st.db)
    .await?;
    let v = json_of(&c);
    STATE.insert(id, Some(c));
    audit(&st, id, u.id, "calm_start", "server", Some(id), v.clone()).await;
    broadcast_server(&st, id, event("SERVER_CALM", json!({"server_id": id, "calm": v}))).await;
    Ok(Json(v))
}

async fn stop(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_CHANNELS).await?;
    end(&st, id).await?;
    audit(&st, id, u.id, "calm_stop", "server", Some(id), json!({})).await;
    Ok(Json(json!({"ok": true})))
}

async fn end(st: &AppState, id: i64) -> ApiResult<()> {
    sqlx::query("DELETE FROM server_calm WHERE server_id = $1").bind(id).execute(&st.db).await?;
    STATE.insert(id, None);
    broadcast_server(st, id, event("SERVER_CALM", json!({"server_id": id, "calm": null}))).await;
    Ok(())
}

/// Toutes les minutes : fin annoncée aux membres.
pub async fn tick(st: &AppState) {
    let done: Vec<i64> = sqlx::query_scalar("SELECT server_id FROM server_calm WHERE until <= now()").fetch_all(&st.db).await.unwrap_or_default();
    for id in done {
        let _ = end(st, id).await;
    }
}
