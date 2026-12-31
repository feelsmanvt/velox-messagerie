//! Brouillons suivis d'un appareil à l'autre, « Mon espace » (conversation avec soi-même), suppression
//! de plusieurs messages et dépenses d'une conversation privée.

use axum::{
    extract::{Path, State},
    routing::{delete, get, post, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{bump_thread_count, can_write, channel_ctx, copies_gone, copies_of, emit, private_channel, view_once, ChannelCtx};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::event,
    servers::{self, perm},
    state::AppState,
    users::MINI_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me/drafts", get(list))
        .route("/channels/{id}/draft", put(save).delete(clear))
        .route("/channels/self", post(open_self))
        .route("/channels/{id}/bulk-delete", post(bulk_delete))
        .route("/channels/{id}/expenses", get(expenses).post(add_expense))
        .route("/channels/{id}/expenses/{eid}", delete(remove_expense))
}

// ------------------------------------------------------------------ Brouillons

const DRAFT: &str = "jsonb_build_object('channel_id', d.channel_id, 'content', d.content, 'encrypted', d.encrypted, 'device', d.device, 'client_id', d.client_id, 'updated_at', d.updated_at)";

async fn list(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Value = sqlx::query_scalar(&format!("SELECT coalesce(jsonb_agg({DRAFT}), '[]') FROM drafts d WHERE d.user_id = $1")).bind(u.id).fetch_one(&st.db).await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct Draft {
    content: String,
    #[serde(default)]
    encrypted: bool,
    #[serde(default)]
    device: String,
    #[serde(default)]
    client_id: String,
}

async fn save(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Draft>) -> ApiResult<Json<Value>> {
    let ctx = channel_ctx(&st, u.id, id).await?;
    if ctx.e2ee != r.encrypted {
        return Err(AppError::bad_request("Dans une conversation privée, le brouillon doit être chiffré"));
    }
    if r.content.trim().is_empty() || r.content.chars().count() > if r.encrypted { 60_000 } else { 4000 } || r.client_id.len() > 64 {
        return Err(AppError::bad_request("Brouillon invalide"));
    }
    let device = if matches!(r.device.as_str(), "phone" | "desktop") { r.device.as_str() } else { "web" };
    let v: Value = sqlx::query_scalar(&format!(
        "WITH d AS (INSERT INTO drafts (user_id, channel_id, content, encrypted, device, client_id) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (user_id, channel_id) DO UPDATE SET content = excluded.content, encrypted = excluded.encrypted, device = excluded.device, client_id = excluded.client_id, updated_at = now()
         RETURNING *) SELECT {DRAFT} FROM d"
    ))
    .bind(u.id)
    .bind(id)
    .bind(&r.content)
    .bind(r.encrypted)
    .bind(device)
    .bind(&r.client_id)
    .fetch_one(&st.db)
    .await?;
    st.hub.send_user(u.id, &event("DRAFT_UPDATE", v));
    Ok(Json(json!({ "ok": true })))
}

async fn clear(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let gone = sqlx::query("DELETE FROM drafts WHERE user_id = $1 AND channel_id = $2").bind(u.id).bind(id).execute(&st.db).await?;
    if gone.rows_affected() > 0 {
        st.hub.send_user(u.id, &event("DRAFT_UPDATE", json!({"channel_id": id, "content": ""})));
    }
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Mon espace

async fn open_self(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let bot: bool = sqlx::query_scalar("SELECT is_bot FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    if bot {
        return Err(AppError::forbidden("Réservé aux personnes"));
    }
    let mut tx = st.db.begin().await?;
    let created: Option<i64> = sqlx::query_scalar("INSERT INTO channels (kind, owner_id, e2ee) VALUES ('self', $1, TRUE) ON CONFLICT (owner_id) WHERE kind = 'self' DO NOTHING RETURNING id")
        .bind(u.id)
        .fetch_optional(&mut *tx)
        .await?;
    if let Some(id) = created {
        sqlx::query("INSERT INTO channel_members (channel_id, user_id) VALUES ($1,$2)").bind(id).bind(u.id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    let id: i64 = sqlx::query_scalar("SELECT id FROM channels WHERE kind = 'self' AND owner_id = $1").bind(u.id).fetch_one(&st.db).await?;
    let c = private_channel(&st, u.id, id).await?;
    if created.is_some() {
        st.hub.send_user(u.id, &event("CHANNEL_CREATE", c.clone()));
    }
    Ok(Json(c))
}

// ------------------------------------------------------------------ Plusieurs messages à la fois

#[derive(Deserialize)]
struct Bulk {
    ids: Vec<i64>,
}

/// Supprime les messages choisis (100 au plus) : les siens, ou ceux de tous avec « Gérer les messages ».
async fn bulk_delete(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Bulk>) -> ApiResult<Json<Value>> {
    if r.ids.is_empty() || r.ids.len() > 100 {
        return Err(AppError::bad_request("Choisissez entre 1 et 100 messages"));
    }
    let ctx = channel_ctx(&st, u.id, id).await?;
    let all = ctx.server_id.is_some() && ctx.can(perm::MANAGE_MESSAGES);
    let rows: Vec<(i64, Option<i64>)> = sqlx::query_as("SELECT id, author_id FROM messages WHERE channel_id = $1 AND id = ANY($2) AND ($3 OR author_id = $4)")
        .bind(id)
        .bind(&r.ids)
        .bind(all)
        .bind(u.id)
        .fetch_all(&st.db)
        .await?;
    let ids: Vec<i64> = rows.iter().map(|x| x.0).collect();
    for mid in &ids {
        view_once::drop_message(&st, *mid).await;
    }
    let copies = copies_of(&st, &ids).await;
    let gone: Vec<i64> = sqlx::query_scalar("DELETE FROM messages WHERE id = ANY($1) RETURNING id").bind(&ids).fetch_all(&st.db).await?;
    copies_gone(&st, copies).await;
    for mid in &gone {
        emit(&st, &ctx, event("MESSAGE_DELETE", json!({"id": mid, "channel_id": id}))).await;
    }
    bump_thread_count(&st, &ctx).await;
    let others = rows.iter().filter(|x| x.1 != Some(u.id)).count();
    if let (Some(sid), true) = (ctx.server_id, others > 0) {
        servers::audit(&st, sid, u.id, "message_purge", "channel", Some(id), json!({"count": others})).await;
    }
    Ok(Json(json!({ "deleted": gone.len() })))
}

// ------------------------------------------------------------------ Dépenses

/// Dépenses : dans une conversation privée chiffrée, à deux ou en groupe.
async fn money_ctx(st: &AppState, u: &AuthUser, id: i64) -> ApiResult<ChannelCtx> {
    let ctx = channel_ctx(st, u.id, id).await?;
    if !ctx.e2ee || !matches!(ctx.kind.as_str(), "dm" | "group") {
        return Err(AppError::bad_request("Les dépenses sont réservées aux conversations privées"));
    }
    Ok(ctx)
}

async fn expenses(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    money_ctx(&st, &u, id).await?;
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'author_id', e.author_id, 'content', e.content, 'created_at', e.created_at,
            'author', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = e.author_id)) ORDER BY e.id DESC), '[]') FROM expenses e WHERE e.channel_id = $1"
    ))
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct NewExpense {
    content: String,
}

async fn add_expense(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<NewExpense>) -> ApiResult<Json<Value>> {
    let ctx = money_ctx(&st, &u, id).await?;
    can_write(&st, &u, &ctx).await?;
    // Une enveloppe chiffrée, jamais un texte lisible.
    let sealed = r.content.len() <= 40_000 && serde_json::from_str::<Value>(&r.content).is_ok_and(|v| v["ct"].is_string() && v["keys"].is_object());
    if !sealed {
        return Err(AppError::bad_request("Dépense invalide"));
    }
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM expenses WHERE channel_id = $1").bind(id).fetch_one(&st.db).await?;
    if n >= 1000 {
        return Err(AppError::bad_request("1 000 dépenses au maximum par conversation"));
    }
    let eid: i64 = sqlx::query_scalar("INSERT INTO expenses (channel_id, author_id, content) VALUES ($1,$2,$3) RETURNING id").bind(id).bind(u.id).bind(&r.content).fetch_one(&st.db).await?;
    emit(&st, &ctx, event("EXPENSES", json!({ "channel_id": id }))).await;
    Ok(Json(json!({ "id": eid })))
}

async fn remove_expense(State(st): State<AppState>, u: AuthUser, Path((id, eid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    let ctx = money_ctx(&st, &u, id).await?;
    let gone = sqlx::query("DELETE FROM expenses WHERE id = $1 AND channel_id = $2 AND author_id = $3").bind(eid).bind(id).bind(u.id).execute(&st.db).await?;
    if gone.rows_affected() == 0 {
        return Err(AppError::forbidden("Seule la personne qui l'a ajoutée peut la retirer"));
    }
    emit(&st, &ctx, event("EXPENSES", json!({ "channel_id": id }))).await;
    Ok(Json(json!({ "ok": true })))
}
