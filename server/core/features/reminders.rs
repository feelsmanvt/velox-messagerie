//! Rappels : « Me le rappeler » sur un message (dans 1 h, ce soir, demain…). À l'échéance, une
//! notification (et un Web Push) renvoie vers le message. Gratuit : 10 rappels en attente ; Zouplin+ : illimité.

use axum::{
    extract::{Path, State},
    routing::{delete, get},
    Json, Router,
};
use chrono::{DateTime, Duration, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    state::AppState,
};

/// Rappels et messages programmés en attente pour un compte gratuit (Zouplin+ : sans limite).
pub const FREE_PENDING: i64 = 10;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me/reminders", get(list).post(create))
        .route("/me/reminders/{id}", delete(remove))
}

#[derive(Deserialize)]
struct ReminderReq {
    message_id: Option<i64>,
    channel_id: Option<i64>,
    remind_at: DateTime<Utc>,
    #[serde(default)]
    note: String,
    /// Relance : seulement si personne n'a répondu d'ici là (conversation privée, après son propre message).
    #[serde(default)]
    unless_reply: bool,
}

async fn create(State(st): State<AppState>, u: AuthUser, Json(r): Json<ReminderReq>) -> ApiResult<Json<Value>> {
    let now = Utc::now();
    if r.remind_at < now + Duration::seconds(30) || r.remind_at > now + Duration::days(366) {
        return Err(AppError::bad_request("Choisissez un moment entre 1 minute et 1 an"));
    }
    if !super::is_plus(&st, u.id).await {
        let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM reminders WHERE user_id = $1").bind(u.id).fetch_one(&st.db).await?;
        if n >= FREE_PENDING {
            return Err(AppError::forbidden(format!("{FREE_PENDING} rappels en attente au maximum (illimité avec Zouplin+)")));
        }
    }
    let note: String = r.note.trim().chars().take(300).collect();
    let (mut channel_id, mut server_id, mut preview) = (r.channel_id, None::<i64>, String::new());
    if let Some(mid) = r.message_id {
        let row: Option<(i64, String, bool)> = sqlx::query_as("SELECT channel_id, content, encrypted FROM messages WHERE id = $1")
            .bind(mid)
            .fetch_optional(&st.db)
            .await?;
        let (cid, content, enc) = row.ok_or_else(|| AppError::not_found("Message introuvable"))?;
        channel_id = Some(cid);
        if !enc {
            preview = content.chars().take(160).collect();
        }
    }
    if let Some(cid) = channel_id {
        let ctx = messaging::channel_ctx(&st, u.id, cid).await?;
        server_id = ctx.server_id;
        if r.unless_reply {
            let mine: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM messages WHERE id = $1 AND author_id = $2)").bind(r.message_id).bind(u.id).fetch_one(&st.db).await?;
            if !mine || !matches!(ctx.root_kind.as_str(), "dm" | "group") {
                return Err(AppError::bad_request("Une relance se pose sur un de vos messages privés"));
            }
        }
    } else if note.is_empty() || r.unless_reply {
        return Err(AppError::bad_request("Rappel vide"));
    }
    let v: Value = sqlx::query_scalar(
        "INSERT INTO reminders (user_id, message_id, channel_id, server_id, note, preview, remind_at, unless_reply)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING to_jsonb(reminders)",
    )
    .bind(u.id)
    .bind(r.message_id)
    .bind(channel_id)
    .bind(server_id)
    .bind(&note)
    .bind(&preview)
    .bind(r.remind_at)
    .bind(r.unless_reply)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

/// Quelqu'un d'autre a écrit après le message de la relance (`r` = la relance).
const ANSWERED: &str = "EXISTS(SELECT 1 FROM messages m WHERE m.channel_id = r.channel_id AND m.id > r.message_id AND m.author_id IS NOT NULL AND m.author_id <> r.user_id)";

async fn list(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Value = sqlx::query_scalar(&format!("SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.remind_at), '[]') FROM reminders r WHERE user_id = $1 AND NOT (unless_reply AND {ANSWERED})"))
        .bind(u.id)
        .fetch_one(&st.db)
        .await?;
    Ok(Json(v))
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM reminders WHERE id = $1 AND user_id = $2").bind(id).bind(u.id).execute(&st.db).await?;
    Ok(Json(json!({ "ok": true })))
}

/// Envoie les rappels arrivés à échéance (notification persistante + Web Push).
pub async fn dispatch(st: &AppState) {
    let due: Vec<(i64, i64, Option<i64>, Option<i64>, Option<i64>, String, String, bool, bool)> = match sqlx::query_as(&format!(
        "DELETE FROM reminders r WHERE id IN (SELECT id FROM reminders WHERE remind_at <= now() ORDER BY remind_at LIMIT 100)
         RETURNING id, user_id, message_id, channel_id, server_id, note, preview, unless_reply,
            unless_reply AND ({ANSWERED} OR NOT EXISTS(SELECT 1 FROM messages x WHERE x.id = r.message_id))"
    ))
    .fetch_all(&st.db)
    .await
    {
        Ok(r) => r,
        Err(_) => return,
    };
    for (id, user_id, message_id, channel_id, server_id, note, preview, nudge, answered) in due {
        // Relance : la personne a répondu (ou le message a été supprimé), il n'y a plus rien à rappeler.
        if answered {
            continue;
        }
        crate::notifications::notify(
            st,
            user_id,
            if nudge { "nudge" } else { "reminder" },
            json!({"reminder_id": id, "message_id": message_id, "channel_id": channel_id, "server_id": server_id,
                   "note": note, "preview": preview}),
        )
        .await;
    }
}
