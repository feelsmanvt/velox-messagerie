//! Bot `appeals` : une personne bannie peut demander à revenir. La demande arrive dans le salon choisi
//! ([[appeal:id]]), avec Accepter et Refuser. Après un refus, il faut attendre avant d'en refaire une.

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use super::config;
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::{event, notify},
    servers::{self, perm},
    state::AppState,
    users::MINI_USER_SQL,
};

const DEFAULT_TEXT: &str = "Expliquez calmement ce qui s'est passé.";

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/appeal", get(state).post(send)).route("/appeals/{aid}", get(one).post(answer))
}

pub fn sanitize(cfg: &mut Value) {
    *cfg = json!({
        "channel_id": cfg["channel_id"].as_i64(),
        "days": cfg["days"].as_i64().unwrap_or(30).clamp(1, 365),
        "other": cfg["other"].as_bool().unwrap_or(true),
        "text": cfg["text"].as_str().map(str::trim).filter(|t| !t.is_empty()).unwrap_or(DEFAULT_TEXT).chars().take(500).collect::<String>(),
    });
}

struct Ban {
    reason: String,
    by: Option<i64>,
    at: DateTime<Utc>,
}

async fn ban(st: &AppState, sid: i64, uid: i64) -> ApiResult<Option<Ban>> {
    let r: Option<(String, Option<i64>, DateTime<Utc>)> = sqlx::query_as("SELECT reason, actor_id, created_at FROM server_bans WHERE server_id = $1 AND user_id = $2").bind(sid).bind(uid).fetch_optional(&st.db).await?;
    Ok(r.map(|(reason, by, at)| Ban { reason, by, at }))
}

/// Date à partir de laquelle une nouvelle demande est possible (vide : tout de suite).
async fn next_at(st: &AppState, sid: i64, uid: i64, days: i64) -> ApiResult<Option<DateTime<Utc>>> {
    let last: Option<DateTime<Utc>> = sqlx::query_scalar("SELECT max(handled_at) FROM ban_appeals WHERE server_id = $1 AND user_id = $2 AND status = 'refused'").bind(sid).bind(uid).fetch_one(&st.db).await?;
    Ok(last.map(|d| d + Duration::days(days)).filter(|d| *d > Utc::now()))
}

/// Ce que voit la personne bannie. Rien n'est dit à quelqu'un qui ne l'est pas.
async fn state(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let b = ban(&st, id, u.id).await?.ok_or_else(|| AppError::not_found("Vous n'êtes pas banni de ce serveur"))?;
    let (name, pending): (String, bool) = sqlx::query_as("SELECT name, EXISTS(SELECT 1 FROM ban_appeals WHERE server_id = $1 AND user_id = $2 AND status = 'pending') FROM servers WHERE id = $1").bind(id).bind(u.id).fetch_one(&st.db).await?;
    let cfg = config(&st, id, "appeals").await.filter(|c| c["channel_id"].is_i64());
    let days = cfg.as_ref().and_then(|c| c["days"].as_i64()).unwrap_or(30);
    Ok(Json(json!({
        "server_name": name, "reason": b.reason, "banned_at": b.at, "open": cfg.is_some(), "pending": pending, "days": days,
        "text": cfg.as_ref().map(|c| c["text"].clone()), "next_at": next_at(&st, id, u.id, days).await?,
    })))
}

#[derive(Deserialize)]
struct Send {
    message: String,
}

async fn send(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Send>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "appeal")?;
    let b = ban(&st, id, u.id).await?.ok_or_else(|| AppError::not_found("Vous n'êtes pas banni de ce serveur"))?;
    let cfg = config(&st, id, "appeals").await.ok_or_else(|| AppError::forbidden("Ce serveur ne reçoit pas de demandes"))?;
    let channel: Option<i64> = sqlx::query_scalar("SELECT id FROM channels WHERE id = $1 AND server_id = $2").bind(cfg["channel_id"].as_i64()).bind(id).fetch_optional(&st.db).await?;
    let channel = channel.ok_or_else(|| AppError::forbidden("Ce serveur ne reçoit pas de demandes"))?;
    let text: String = r.message.trim().chars().take(1500).collect();
    if text.chars().count() < 10 {
        return Err(AppError::bad_request("Écrivez au moins une phrase"));
    }
    if next_at(&st, id, u.id, cfg["days"].as_i64().unwrap_or(30)).await?.is_some() {
        return Err(AppError::forbidden("Votre dernière demande a été refusée : il faut attendre avant d'en refaire une"));
    }
    // Proposée d'abord à quelqu'un qui n'a pas donné la sanction, de garde si possible.
    let suggested: Option<i64> = if cfg["other"] == true {
        let duty = crate::moderation::duty::now(&st, id).await?;
        let mut best = None;
        for m in crate::moderation::reports::team(&st, id).await? {
            if Some(m) == b.by || servers::member_perms(&st, id, m).await?.unwrap_or(0) & perm::BAN_MEMBERS == 0 {
                continue;
            }
            if duty.contains(&m) {
                best = Some(m);
                break;
            }
            best = best.or(Some(m));
        }
        best
    } else {
        None
    };
    let aid: Option<i64> = sqlx::query_scalar(
        "INSERT INTO ban_appeals (server_id, user_id, channel_id, message, ban_reason, banned_by, banned_at, suggested_id) VALUES ($1,$2,$3,$4,$5,(SELECT id FROM users WHERE id = $6),$7,$8)
         ON CONFLICT (server_id, user_id) WHERE status = 'pending' DO NOTHING RETURNING id",
    )
    .bind(id)
    .bind(u.id)
    .bind(channel)
    .bind(&text)
    .bind(&b.reason)
    .bind(b.by)
    .bind(b.at)
    .bind(suggested)
    .fetch_optional(&st.db)
    .await?;
    let aid = aid.ok_or_else(|| AppError::conflict("Votre demande est déjà envoyée"))?;
    messaging::post_system_message(&st, channel, &format!("[[appeal:{aid}]]"), suggested.into_iter().collect()).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn payload(st: &AppState, viewer: i64, aid: i64) -> ApiResult<Value> {
    let v: Option<Value> = sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object('id', a.id, 'server_id', a.server_id, 'channel_id', a.channel_id, 'message', a.message, 'ban_reason', a.ban_reason, 'banned_at', a.banned_at,
            'status', a.status, 'reply', a.reply, 'created_at', a.created_at,
            'user', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = a.user_id), 'banned_by', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = a.banned_by),
            'suggested', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = a.suggested_id), 'handled_by', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = a.handled_by))
           FROM ban_appeals a WHERE a.id = $1"
    ))
    .bind(aid)
    .fetch_optional(&st.db)
    .await?;
    let mut v = v.ok_or_else(|| AppError::not_found("Demande introuvable"))?;
    messaging::channel_ctx(st, viewer, v["channel_id"].as_i64().unwrap_or(0)).await?;
    let p = servers::member_perms(st, v["server_id"].as_i64().unwrap_or(0), viewer).await?.unwrap_or(0);
    v["can_answer"] = json!(p & perm::BAN_MEMBERS != 0);
    Ok(v)
}

async fn one(State(st): State<AppState>, u: AuthUser, Path(aid): Path<i64>) -> ApiResult<Json<Value>> {
    Ok(Json(payload(&st, u.id, aid).await?))
}

#[derive(Deserialize)]
struct Answer {
    accept: bool,
    #[serde(default)]
    reply: String,
}

async fn answer(State(st): State<AppState>, u: AuthUser, Path(aid): Path<i64>, Json(r): Json<Answer>) -> ApiResult<Json<Value>> {
    let a = payload(&st, u.id, aid).await?;
    let (sid, uid) = (a["server_id"].as_i64().unwrap_or(0), a["user"]["id"].as_i64().unwrap_or(0));
    servers::require_perm(&st, sid, u.id, perm::BAN_MEMBERS).await?;
    let reply: String = r.reply.trim().chars().take(500).collect();
    let n = sqlx::query("UPDATE ban_appeals SET status = $2, reply = $3, handled_by = $4, handled_at = now() WHERE id = $1 AND status = 'pending'")
        .bind(aid)
        .bind(if r.accept { "accepted" } else { "refused" })
        .bind(&reply)
        .bind(u.id)
        .execute(&st.db)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(AppError::conflict("Quelqu'un a déjà répondu à cette demande"));
    }
    let name: String = sqlx::query_scalar("SELECT name FROM servers WHERE id = $1").bind(sid).fetch_one(&st.db).await?;
    let said = if reply.is_empty() { String::new() } else { format!(" « {reply} »") };
    if r.accept {
        let _ = servers::unban_member(State(st.clone()), u.clone(), Path((sid, uid))).await?;
        notify(&st, uid, "server_notice", json!({ "server_id": sid, "server_name": name, "text": format!("Votre demande est acceptée : vous pouvez revenir.{said}") })).await;
        // Le serveur est peut-être privé : une invitation à une place, valable 7 jours.
        let code = crate::security::crypto::random_code(8);
        sqlx::query("INSERT INTO invites (code, server_id, creator_id, max_uses, expires_at) VALUES ($1,$2,$3,1, now() + interval '7 days')").bind(&code).bind(sid).bind(u.id).execute(&st.db).await?;
        notify(&st, uid, "server_invite", json!({ "from": u.id, "username": u.username, "code": code, "server_name": name })).await;
    } else {
        servers::audit(&st, sid, u.id, "appeal_refuse", "user", Some(uid), json!({})).await;
        notify(&st, uid, "server_notice", json!({ "server_id": sid, "server_name": name, "text": format!("Votre demande de retour est refusée.{said}") })).await;
    }
    let ids = servers::channel_audience(&st, sid, a["channel_id"].as_i64()).await?;
    st.hub.send_users(&ids, &event("APPEAL_UPDATE", json!({ "id": aid })));
    Ok(Json(payload(&st, u.id, aid).await?))
}
