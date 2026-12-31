//! Commandes de modération de base (/ban, /unban, /kick, /timeout, /untimeout, /purge).
//! Chaque sanction réutilise les règles existantes (permissions, hiérarchie des rôles, journal d'audit)
//! puis l'annonce dans le salon où la commande a été tapée, par un message système
//! `[[mod:action:cible:auteur:secondes]]` suivi de la raison, que chaque client traduit.

pub mod duty;
pub mod images;
pub mod reasons;
pub mod reports;
pub mod sanctions;

use axum::{
    extract::{Path, State},
    routing::post,
    Json, Router,
};
use chrono::{Duration, Utc};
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
        .route("/servers/{id}/moderate", post(moderate))
        .route("/channels/{cid}/purge", post(purge))
        .merge(reports::routes())
        .merge(duty::routes())
        .merge(images::routes())
        .merge(reasons::routes())
        .merge(sanctions::routes())
}

#[derive(Deserialize)]
struct ModReq {
    action: String,
    user_id: i64,
    #[serde(default)]
    reason: String,
    /// Durée du timeout, en secondes.
    #[serde(default)]
    seconds: i64,
    /// Salon où annoncer la sanction.
    channel_id: Option<i64>,
    #[serde(default)]
    delete_messages: bool,
}

async fn moderate(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ModReq>) -> ApiResult<Json<Value>> {
    let reason: String = r.reason.trim().chars().take(400).collect();
    if r.user_id == u.id {
        return Err(AppError::bad_request("Vous ne pouvez pas vous sanctionner vous-même"));
    }
    let mut secs = 0;
    match r.action.as_str() {
        "ban" => {
            servers::ban_member(
                State(st.clone()),
                u.clone(),
                Path(id),
                Json(servers::BanReq { user_id: r.user_id, reason: reason.clone(), delete_messages: r.delete_messages }),
            )
            .await?;
        }
        "warn" => {
            // Même règles que l'avertissement depuis la fiche du membre (casier, notification, annonce).
            let ok = crate::features::cases::warn(&st, &u, id, r.user_id, &reason, r.channel_id).await?;
            return Ok(Json(ok));
        }
        "unban" => {
            servers::unban_member(State(st.clone()), u.clone(), Path((id, r.user_id))).await?;
        }
        "kick" => {
            servers::kick_member(State(st.clone()), u.clone(), Path((id, r.user_id))).await?;
        }
        "timeout" | "untimeout" => {
            servers::require_perm(&st, id, u.id, perm::KICK_MEMBERS).await?;
            let (is_member, is_owner): (bool, bool) = sqlx::query_as(
                "SELECT EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2), (SELECT owner_id = $2 FROM servers WHERE id = $1)",
            )
            .bind(id)
            .bind(r.user_id)
            .fetch_one(&st.db)
            .await?;
            if !is_member {
                return Err(AppError::not_found("Ce membre n'est pas sur le serveur"));
            }
            if is_owner || servers::top_role_position(&st, id, r.user_id).await? >= servers::top_role_position(&st, id, u.id).await? {
                return Err(AppError::forbidden("Ce membre a un rôle supérieur ou égal au vôtre"));
            }
            if r.action == "timeout" {
                secs = r.seconds.clamp(60, 28 * 24 * 3600);
                let until = Utc::now() + Duration::seconds(secs);
                sqlx::query("UPDATE server_members SET timeout_until = $3 WHERE server_id = $1 AND user_id = $2")
                    .bind(id)
                    .bind(r.user_id)
                    .bind(until)
                    .execute(&st.db)
                    .await?;
                servers::audit(&st, id, u.id, "member_timeout", "user", Some(r.user_id), json!({"seconds": secs, "reason": reason})).await;
                crate::features::cases::record(&st, id, r.user_id, Some(u.id), "timeout", &reason, json!({"seconds": secs})).await;
                st.hub.send_user(r.user_id, &event("MEMBER_TIMEOUT", json!({"server_id": id, "until": until})));
                // Le membre exclu quitte aussi le vocal du serveur.
                crate::voice::revalidate(&st, Some(id)).await;
            } else {
                sqlx::query("UPDATE server_members SET timeout_until = NULL WHERE server_id = $1 AND user_id = $2")
                    .bind(id)
                    .bind(r.user_id)
                    .execute(&st.db)
                    .await?;
                servers::audit(&st, id, u.id, "member_untimeout", "user", Some(r.user_id), json!({})).await;
                st.hub.send_user(r.user_id, &event("MEMBER_TIMEOUT", json!({"server_id": id, "until": null})));
            }
        }
        _ => return Err(AppError::bad_request("Action de modération inconnue")),
    }
    // Annonce dans le salon de la commande (s'il appartient bien à ce serveur).
    if let Some(cid) = messaging::announce_channel(&st, id, r.channel_id, u.id).await {
        {
            let mut text = format!("[[mod:{}:{}:{}:{}]]", r.action, r.user_id, u.id, secs);
            if !reason.is_empty() {
                text.push('\n');
                text.push_str(&reason);
            }
            let _ = messaging::post_system_message(&st, cid, &text, vec![]).await;
        }
    }
    Ok(Json(json!({ "ok": true })))
}

/// Sanction faite par une automatisation, au nom de `u` : mêmes contrôles qu'à la main.
pub async fn sanction(st: &AppState, u: &AuthUser, sid: i64, uid: i64, action: &str, seconds: i64, reason: &str, delete_messages: bool) -> ApiResult<()> {
    let r = ModReq { action: action.into(), user_id: uid, reason: reason.into(), seconds, channel_id: None, delete_messages };
    moderate(State(st.clone()), u.clone(), Path(sid), Json(r)).await.map(|_| ())
}

#[derive(Deserialize)]
struct PurgeReq {
    count: i64,
    /// Ne supprimer que les messages de ce membre.
    user_id: Option<i64>,
}

/// Supprime les derniers messages d'un salon de serveur (100 au plus).
async fn purge(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>, Json(r): Json<PurgeReq>) -> ApiResult<Json<Value>> {
    let ctx = messaging::channel_ctx(&st, u.id, cid).await?;
    let Some(sid) = ctx.server_id else {
        return Err(AppError::bad_request("Uniquement dans un salon de serveur"));
    };
    if !ctx.can(perm::MANAGE_MESSAGES) {
        return Err(AppError::forbidden("Il faut la permission « Gérer les messages »"));
    }
    let n = r.count.clamp(1, 100);
    let ids: Vec<i64> = sqlx::query_scalar("SELECT id FROM messages WHERE channel_id = $1 AND ($3::bigint IS NULL OR author_id = $3) ORDER BY id DESC LIMIT $2")
        .bind(cid)
        .bind(n)
        .bind(r.user_id)
        .fetch_all(&st.db)
        .await?;
    let copies = messaging::copies_of(&st, &ids).await;
    let pictures = images::before_delete(&st, sid, u.id, &ids).await;
    let ids: Vec<i64> = sqlx::query_scalar("DELETE FROM messages WHERE id = ANY($1) RETURNING id").bind(&ids).fetch_all(&st.db).await?;
    messaging::copies_gone(&st, copies).await;
    images::remember(&st, sid, u.id, pictures, String::new());
    for mid in &ids {
        messaging::emit(&st, &ctx, event("MESSAGE_DELETE", json!({"id": mid, "channel_id": cid}))).await;
    }
    servers::audit(&st, sid, u.id, "message_purge", "channel", Some(cid), json!({"count": ids.len(), "user_id": r.user_id})).await;
    Ok(Json(json!({ "deleted": ids.len() })))
}
