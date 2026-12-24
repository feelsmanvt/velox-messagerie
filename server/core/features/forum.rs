//! Étiquettes de forum : un salon texte reçoit une liste d'étiquettes (résolu, question, idée…) et
//! chaque fil de ce salon peut en porter jusqu'à 5. Le client trie et filtre les fils avec.

use axum::{
    extract::{Path, State},
    routing::put,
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
        .route("/servers/{id}/channels/{cid}/forum-tags", put(set_forum_tags))
        .route("/channels/{tid}/tags", put(set_thread_tags))
}

#[derive(Deserialize)]
struct TagIn {
    #[serde(default)]
    id: Option<String>,
    name: String,
    #[serde(default)]
    emoji: Option<String>,
    #[serde(default)]
    color: Option<String>,
}

async fn set_forum_tags(State(st): State<AppState>, u: AuthUser, Path((id, cid)): Path<(i64, i64)>, Json(list): Json<Vec<TagIn>>) -> ApiResult<Json<Value>> {
    servers::require_channel_perm(&st, id, cid, u.id, perm::MANAGE_CHANNELS).await?;
    if list.len() > 20 {
        return Err(AppError::bad_request("20 étiquettes au maximum"));
    }
    let mut tags = Vec::new();
    for (i, t) in list.into_iter().enumerate() {
        let name: String = t.name.trim().chars().take(24).collect();
        if name.is_empty() {
            continue;
        }
        let id = t.id.filter(|x| !x.is_empty() && x.len() <= 16 && x.chars().all(|c| c.is_ascii_alphanumeric())).unwrap_or_else(|| {
            format!("t{}{}", chrono::Utc::now().timestamp_millis() % 1_000_000, i)
        });
        let color = t.color.filter(|c| c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit()));
        let emoji: Option<String> = t.emoji.map(|e| e.chars().take(8).collect()).filter(|e: &String| !e.trim().is_empty());
        tags.push(json!({"id": id, "name": name, "emoji": emoji, "color": color}));
    }
    let tags = Value::Array(tags);
    let n = sqlx::query("UPDATE channels SET forum_tags = $3 WHERE id = $1 AND server_id = $2 AND kind IN ('text','announcement')")
        .bind(cid)
        .bind(id)
        .bind(&tags)
        .execute(&st.db)
        .await?;
    if n.rows_affected() == 0 {
        return Err(AppError::not_found("Salon texte introuvable"));
    }
    // Les fils gardent seulement les étiquettes qui existent encore.
    let ids: Vec<String> = tags.as_array().into_iter().flatten().filter_map(|t| t["id"].as_str().map(str::to_string)).collect();
    sqlx::query("UPDATE channels SET tags = ARRAY(SELECT unnest(tags) INTERSECT SELECT unnest($2::text[])) WHERE parent_channel_id = $1 AND kind = 'thread'")
        .bind(cid)
        .bind(&ids)
        .execute(&st.db)
        .await?;
    servers::audit(&st, id, u.id, "channel_update", "channel", Some(cid), json!({"forum_tags": tags.as_array().map(|a| a.len())})).await;
    // Seulement aux membres qui voient ce salon : les étiquettes d'un salon privé restent privées.
    let ids = servers::channel_audience(&st, id, Some(cid)).await?;
    let ev = event("CHANNEL_UPDATE", json!({"channel_id": cid, "server_id": id, "forum_tags": tags}));
    st.hub.send_users(&ids, &ev);
    super::botapi::forward_events(&st, id, Some(&ids), &ev);
    Ok(Json(tags))
}

#[derive(Deserialize)]
struct ThreadTags {
    tags: Vec<String>,
}

async fn set_thread_tags(State(st): State<AppState>, u: AuthUser, Path(tid): Path<i64>, Json(r): Json<ThreadTags>) -> ApiResult<Json<Value>> {
    let ctx = messaging::channel_ctx(&st, u.id, tid).await?;
    if ctx.kind != "thread" {
        return Err(AppError::bad_request("Les étiquettes se posent sur un fil"));
    }
    if let Some(sid) = ctx.server_id {
        messaging::server_write_guard(&st, sid, u.id).await?;
    }
    let owner: Option<i64> = sqlx::query_scalar("SELECT owner_id FROM channels WHERE id = $1").bind(tid).fetch_one(&st.db).await?;
    if owner != Some(u.id) && !ctx.can(perm::MANAGE_MESSAGES) {
        return Err(AppError::forbidden("Seul l'auteur du fil ou l'équipe peut changer ses étiquettes"));
    }
    let allowed: Value = sqlx::query_scalar("SELECT forum_tags FROM channels WHERE id = $1").bind(ctx.root_id).fetch_one(&st.db).await?;
    let ok: Vec<String> = allowed.as_array().into_iter().flatten().filter_map(|t| t["id"].as_str().map(str::to_string)).collect();
    let mut tags: Vec<String> = r.tags.into_iter().filter(|t| ok.contains(t)).collect();
    tags.dedup();
    tags.truncate(5);
    sqlx::query("UPDATE channels SET tags = $2 WHERE id = $1").bind(tid).bind(&tags).execute(&st.db).await?;
    messaging::emit(&st, &ctx, event("THREAD_UPDATE", json!({"id": tid, "parent_channel_id": ctx.root_id, "tags": tags}))).await;
    Ok(Json(json!({ "tags": tags })))
}
