//! Discussion entre une personne dont le compte est en pause et l'équipe Zouplin.
//!
//! La personne n'a plus de session : après une connexion réussie, elle reçoit un jeton chiffré qui ne sert
//! qu'à cette discussion. Côté équipe, une seule personne la prend en charge et peut y répondre.

use axum::{
    extract::{Path, State},
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{guard, AuthUser, OWNER_ID};
use crate::{
    error::{ApiResult, AppError},
    notifications::{event, notify},
    security::crypto,
    state::AppState,
    users::MINI_USER_SQL,
};

const TOKEN_DAYS: i64 = 7;
/// Messages de la personne sans réponse de l'équipe.
const MAX_WAITING: i64 = 20;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/auth/pause-chat", post(mine))
        .route("/auth/pause-chat/send", post(mine_send))
        .route("/pause-chats", get(list))
        .route("/pause-chats/{id}", get(open))
        .route("/pause-chats/{id}/take", post(take))
        .route("/pause-chats/{id}/release", post(release))
        .route("/pause-chats/{id}/messages", post(reply))
        .route("/pause-chats/{id}/close", post(close))
}

pub(super) fn token(st: &AppState, user: i64) -> Option<String> {
    crypto::encrypt(&st.cfg.secret_key, format!("pause-chat:{user}:{}", Utc::now().timestamp() + TOKEN_DAYS * 86400).as_bytes()).ok()
}

/// Personne désignée par le jeton, si son compte est toujours en pause.
async fn holder(st: &AppState, token: &str) -> ApiResult<i64> {
    let bad = || AppError::unauthorized("Reconnectez-vous pour écrire à l'équipe");
    if token.len() > 400 {
        return Err(bad());
    }
    let plain = crypto::decrypt(&st.cfg.secret_key, token).ok().and_then(|b| String::from_utf8(b).ok()).ok_or_else(bad)?;
    let (user, end) = plain.strip_prefix("pause-chat:").and_then(|r| r.split_once(':')).ok_or_else(bad)?;
    let (user, end): (i64, i64) = (user.parse().map_err(|_| bad())?, end.parse().map_err(|_| bad())?);
    if end < Utc::now().timestamp() {
        return Err(bad());
    }
    let paused: bool = sqlx::query_scalar("SELECT coalesce((SELECT paused_until > now() AND coalesce(banned_until < now(), true) FROM users WHERE id = $1), false)").bind(user).fetch_one(&st.db).await?;
    if !paused {
        return Err(AppError::conflict("Votre compte est de nouveau en service. Reconnectez-vous."));
    }
    Ok(user)
}

fn clean(text: &str) -> ApiResult<String> {
    let t: String = text.trim().chars().filter(|c| *c == '\n' || !c.is_control()).collect();
    if t.is_empty() || t.chars().count() > 1000 {
        return Err(AppError::bad_request("Écrivez un message de 1000 caractères au plus"));
    }
    Ok(t)
}

async fn team_ids(st: &AppState) -> ApiResult<Vec<i64>> {
    Ok(sqlx::query_scalar("SELECT id FROM users WHERE (staff_role IS NOT NULL OR id = $1) AND NOT is_bot").bind(OWNER_ID).fetch_all(&st.db).await?)
}

/// `by` : auteur du changement ; `text` : la personne vient d'écrire.
async fn tell_team(st: &AppState, id: i64, text: bool) -> ApiResult<()> {
    st.hub.send_users(&team_ids(st).await?, &event("PAUSE_CHAT", json!({ "id": id, "message": text })));
    Ok(())
}

// ------------------------------------------------------------------ La personne en pause

#[derive(Deserialize)]
struct Mine {
    token: String,
    #[serde(default)]
    content: String,
}

async fn mine_view(st: &AppState, user: i64) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('taken_by', (SELECT coalesce(display_name, username) FROM users WHERE id = c.taken_by),
            'messages', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'team', m.from_team, 'content', m.content, 'at', m.created_at,
                'author', CASE WHEN m.from_team THEN (SELECT coalesce(display_name, username) FROM users WHERE id = m.author_id) END) ORDER BY m.id), '[]')
                FROM (SELECT * FROM pause_messages WHERE chat_id = c.id ORDER BY id DESC LIMIT 200) m))
         FROM pause_chats c WHERE c.user_id = $1 AND c.closed_at IS NULL",
    )
    .bind(user)
    .fetch_optional(&st.db)
    .await?;
    Ok(Json(v.unwrap_or(json!({ "taken_by": null, "messages": [] }))))
}

async fn mine(State(st): State<AppState>, Json(r): Json<Mine>) -> ApiResult<Json<Value>> {
    let user = holder(&st, &r.token).await?;
    mine_view(&st, user).await
}

async fn mine_send(State(st): State<AppState>, Json(r): Json<Mine>) -> ApiResult<Json<Value>> {
    let user = holder(&st, &r.token).await?;
    let text = clean(&r.content)?;
    let mut tx = st.db.begin().await?;
    // Un envoi à la fois par personne : les limites ci-dessous ne se contournent pas en parallèle.
    let name: String = sqlx::query_scalar("SELECT username FROM users WHERE id = $1 FOR UPDATE").bind(user).fetch_one(&mut *tx).await?;
    let (recent, chats): (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM pause_messages m JOIN pause_chats c ON c.id = m.chat_id WHERE c.user_id = $1 AND NOT m.from_team AND m.created_at > now() - interval '1 minute'),
                (SELECT count(*) FROM pause_chats WHERE user_id = $1 AND closed_at IS NOT NULL AND created_at > now() - interval '1 day')",
    )
    .bind(user)
    .fetch_one(&mut *tx)
    .await?;
    if recent >= 6 {
        return Err(AppError::too_many("Attendez un peu avant d'écrire de nouveau"));
    }
    let known: Option<i64> = sqlx::query_scalar("SELECT id FROM pause_chats WHERE user_id = $1 AND closed_at IS NULL").bind(user).fetch_optional(&mut *tx).await?;
    let id = match known {
        Some(id) => id,
        None if chats >= 5 => return Err(AppError::too_many("Vous avez déjà ouvert plusieurs discussions aujourd'hui. Réessayez demain.")),
        None => sqlx::query_scalar("INSERT INTO pause_chats (user_id) VALUES ($1) RETURNING id").bind(user).fetch_one(&mut *tx).await?,
    };
    let waiting: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM pause_messages WHERE chat_id = $1 AND id > coalesce((SELECT max(id) FROM pause_messages WHERE chat_id = $1 AND from_team), 0)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if waiting >= MAX_WAITING {
        return Err(AppError::too_many("L'équipe a bien reçu vos messages. Attendez sa réponse."));
    }
    sqlx::query("INSERT INTO pause_messages (chat_id, author_id, from_team, content) VALUES ($1, $2, FALSE, $3)").bind(id).bind(user).bind(&text).execute(&mut *tx).await?;
    sqlx::query("UPDATE pause_chats SET last_at = now() WHERE id = $1").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    if known.is_none() {
        for t in team_ids(&st).await? {
            notify(&st, t, "pause_chat", json!({ "chat_id": id, "name": name, "text": format!("Pause : {name} veut parler à l'équipe") })).await;
        }
    }
    tell_team(&st, id, true).await?;
    mine_view(&st, user).await
}

// ------------------------------------------------------------------ L'équipe

async fn list(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    guard::team(&st, &u).await?;
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'last_at', c.last_at,
            'user', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = c.user_id),
            'taken_by', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = c.taken_by),
            'waiting', coalesce((SELECT NOT m.from_team FROM pause_messages m WHERE m.chat_id = c.id ORDER BY m.id DESC LIMIT 1), false)) ORDER BY c.last_at DESC), '[]')
         FROM (SELECT * FROM pause_chats WHERE closed_at IS NULL ORDER BY last_at DESC LIMIT 100) c"
    ))
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

async fn view(st: &AppState, id: i64) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object('id', c.id, 'closed', c.closed_at IS NOT NULL,
            'user', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = c.user_id),
            'reason', (SELECT u.pause_reason FROM users u WHERE u.id = c.user_id AND u.paused_until > now()),
            'paused', (SELECT coalesce(u.paused_until > now(), false) FROM users u WHERE u.id = c.user_id),
            'until', (SELECT u.paused_until FROM users u WHERE u.id = c.user_id AND u.paused_until > now() AND u.paused_until <> 'infinity'),
            'taken_by', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = c.taken_by),
            'messages', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'team', m.from_team, 'content', m.content, 'at', m.created_at,
                'author', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = m.author_id)) ORDER BY m.id), '[]')
                FROM (SELECT * FROM pause_messages WHERE chat_id = c.id ORDER BY id DESC LIMIT 200) m))
         FROM pause_chats c WHERE c.id = $1"
    ))
    .bind(id)
    .fetch_optional(&st.db)
    .await?;
    v.map(Json).ok_or_else(|| AppError::not_found("Discussion introuvable"))
}

async fn open(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    guard::team(&st, &u).await?;
    view(&st, id).await
}

async fn take(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    guard::team(&st, &u).await?;
    let r = sqlx::query("UPDATE pause_chats SET taken_by = $2 WHERE id = $1 AND closed_at IS NULL AND taken_by IS NULL").bind(id).bind(u.id).execute(&st.db).await?;
    if r.rows_affected() == 0 {
        return Err(AppError::conflict("Quelqu'un d'autre a déjà pris cette discussion en charge"));
    }
    tell_team(&st, id, false).await?;
    view(&st, id).await
}

/// Rendre ou terminer : la personne qui l'a prise en charge, ou l'Owner.
async fn end(st: &AppState, u: &AuthUser, id: i64, set: &str) -> ApiResult<Json<Value>> {
    guard::team(st, u).await?;
    let r = sqlx::query(&format!("UPDATE pause_chats SET {set} WHERE id = $1 AND closed_at IS NULL AND (taken_by = $2 OR $3)")).bind(id).bind(u.id).bind(u.is_owner()).execute(&st.db).await?;
    if r.rows_affected() == 0 {
        return Err(AppError::forbidden("Prenez d'abord cette discussion en charge"));
    }
    tell_team(st, id, false).await?;
    view(st, id).await
}

async fn release(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    end(&st, &u, id, "taken_by = NULL").await
}

async fn close(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    end(&st, &u, id, "closed_at = now()").await
}

#[derive(Deserialize)]
struct Reply {
    content: String,
}

async fn reply(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Reply>) -> ApiResult<Json<Value>> {
    guard::team(&st, &u).await?;
    let text = clean(&r.content)?;
    // Une seule requête : seule la personne qui a la discussion en charge à cet instant peut répondre.
    let n = sqlx::query(
        "WITH c AS (UPDATE pause_chats SET last_at = now() WHERE id = $1 AND taken_by = $2 AND closed_at IS NULL RETURNING id)
         INSERT INTO pause_messages (chat_id, author_id, from_team, content) SELECT id, $2, TRUE, $3 FROM c",
    )
    .bind(id)
    .bind(u.id)
    .bind(&text)
    .execute(&st.db)
    .await?;
    if n.rows_affected() == 0 {
        return Err(AppError::forbidden("Prenez d'abord cette discussion en charge"));
    }
    tell_team(&st, id, false).await?;
    view(&st, id).await
}

/// Pause levée : la discussion se termine, l'équipe la voit disparaître de sa liste.
pub(super) async fn finish(st: &AppState, user: i64) -> ApiResult<()> {
    let id: Option<i64> = sqlx::query_scalar("UPDATE pause_chats SET closed_at = now() WHERE user_id = $1 AND closed_at IS NULL RETURNING id").bind(user).fetch_optional(&st.db).await?;
    if let Some(id) = id {
        tell_team(st, id, false).await?;
    }
    Ok(())
}

/// Chaque minute : pauses arrivées à leur fin, et discussions terminées depuis 30 jours.
pub async fn tick(st: &AppState) {
    let over: Vec<i64> = sqlx::query_scalar(
        "UPDATE pause_chats c SET closed_at = now() FROM users u WHERE u.id = c.user_id AND c.closed_at IS NULL AND (u.paused_until IS NULL OR u.paused_until <= now()) RETURNING c.id",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for id in over {
        let _ = tell_team(st, id, false).await;
    }
    let _ = sqlx::query("DELETE FROM pause_chats WHERE closed_at < now() - interval '30 days'").execute(&st.db).await;
}
