//! Bot `honor` (tableau d'honneur) : quand un message reçoit assez de réactions choisies, une carte est
//! publiée dans le salon des meilleurs moments. La carte ne recopie rien : elle lit le message d'origine,
//! et l'accès au salon d'origine est revérifié à chaque affichage.

use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use serde_json::{json, Value};

use super::config;
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::event,
    servers,
    state::AppState,
    users::MINI_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/honor/{mid}", get(get_card))
}

pub fn sanitize(cfg: &mut Value) -> ApiResult<()> {
    let emoji = cfg["emoji"].as_str().unwrap_or("⭐").to_string();
    if !messaging::valid_reaction(&emoji) {
        return Err(AppError::bad_request("Réaction invalide"));
    }
    let mut ignored: Vec<i64> = cfg["ignored"].as_array().map(|a| a.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
    ignored.sort_unstable();
    ignored.dedup();
    ignored.truncate(100);
    *cfg = json!({
        "emoji": emoji,
        "count": cfg["count"].as_i64().unwrap_or(5).clamp(1, 100),
        "channel_id": cfg["channel_id"].as_i64(),
        "ignored": ignored,
        "count_author": cfg["count_author"].as_bool().unwrap_or(false),
        "remove_deleted": cfg["remove_deleted"].as_bool().unwrap_or(true),
    });
    Ok(())
}

/// Tout le monde peut-il lire ce salon ? (rôle par défaut, dérogations comprises ; jamais un ticket)
async fn readable_by_all(st: &AppState, server_id: i64, root: i64) -> ApiResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT NOT c.is_ticket AND NOT c.season_closed AND ((r.permissions & ~coalesce(o.deny, 0)) | coalesce(o.allow, 0)) & 1 <> 0
           FROM channels c JOIN roles r ON r.server_id = c.server_id AND r.is_default
           LEFT JOIN channel_overwrites o ON o.channel_id = c.id AND o.kind = 'role' AND o.target_id = r.id
          WHERE c.id = $1 AND c.server_id = $2",
    )
    .bind(root)
    .bind(server_id)
    .fetch_optional(&st.db)
    .await?
    .unwrap_or(false))
}

pub async fn on_reaction(st: &AppState, server_id: i64, message_id: i64, emoji: &str) {
    let Some(cfg) = config(st, server_id, "honor").await else { return };
    if cfg["emoji"].as_str() != Some(emoji) {
        return;
    }
    let Some(target) = cfg["channel_id"].as_i64() else { return };
    if let Err(e) = update(st, server_id, message_id, emoji, target, &cfg).await {
        tracing::warn!(server_id, message_id, "tableau d'honneur : {e:?}");
    }
}

async fn update(st: &AppState, server_id: i64, message_id: i64, emoji: &str, target: i64, cfg: &Value) -> ApiResult<()> {
    let row: Option<(i64, i64, i64)> = sqlx::query_as(
        "SELECT m.channel_id, coalesce(c.parent_channel_id, c.id), m.author_id FROM messages m JOIN channels c ON c.id = m.channel_id
          WHERE m.id = $1 AND c.server_id = $2 AND m.author_id IS NOT NULL AND NOT m.encrypted AND m.expires_at IS NULL AND m.kind <> 'system'",
    )
    .bind(message_id)
    .bind(server_id)
    .fetch_optional(&st.db)
    .await?;
    let Some((source, root, author)) = row else { return Ok(()) };
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM reactions r JOIN users u ON u.id = r.user_id WHERE r.message_id = $1 AND r.emoji = $2 AND NOT u.is_bot AND ($3 OR r.user_id <> $4)",
    )
    .bind(message_id)
    .bind(emoji)
    .bind(cfg["count_author"].as_bool().unwrap_or(false))
    .bind(author)
    .fetch_one(&st.db)
    .await?;
    // Déjà au tableau : seul le compteur change.
    let known: Option<(i64, i32)> = sqlx::query_as("SELECT channel_id, count FROM honor_posts WHERE message_id = $1").bind(message_id).fetch_optional(&st.db).await?;
    if let Some((channel, old)) = known {
        if old as i64 != count {
            sqlx::query("UPDATE honor_posts SET count = $2 WHERE message_id = $1").bind(message_id).bind(count as i32).execute(&st.db).await?;
            let ids = servers::channel_audience(st, server_id, Some(channel)).await?;
            st.hub.send_users(&ids, &event("HONOR_UPDATE", json!({ "id": message_id, "count": count })));
        }
        return Ok(());
    }
    let ignored = cfg["ignored"].as_array().is_some_and(|a| a.iter().any(|x| x.as_i64() == Some(root) || x.as_i64() == Some(source)));
    if count < cfg["count"].as_i64().unwrap_or(5) || root == target || ignored || !readable_by_all(st, server_id, root).await? {
        return Ok(());
    }
    // Le salon a pu être supprimé ou changer de type depuis le réglage.
    let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channels WHERE id = $1 AND server_id = $2 AND kind IN ('text', 'announcement') AND NOT is_ticket)")
        .bind(target)
        .bind(server_id)
        .fetch_one(&st.db)
        .await?;
    if !ok {
        return Ok(());
    }
    // Deux réactions en même temps : une seule ligne, donc une seule carte.
    let new = sqlx::query(
        "INSERT INTO honor_posts (message_id, server_id, source_id, channel_id, author_id, emoji, count) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING",
    )
    .bind(message_id)
    .bind(server_id)
    .bind(source)
    .bind(target)
    .bind(author)
    .bind(emoji)
    .bind(count as i32)
    .execute(&st.db)
    .await?;
    if new.rows_affected() > 0 {
        let post = messaging::post_system_message_id(st, target, &format!("[[honor:{message_id}]]"), vec![]).await?;
        sqlx::query("UPDATE honor_posts SET post_id = $2 WHERE message_id = $1").bind(message_id).bind(post).execute(&st.db).await?;
    }
    Ok(())
}

/// Messages d'origine supprimés : retire leur carte, sauf si le serveur a choisi de la garder.
pub async fn tick(st: &AppState) {
    let rows: Vec<(i64, i64, Option<i64>)> = sqlx::query_as(
        "DELETE FROM honor_posts h USING server_bots b
          WHERE h.gone AND b.server_id = h.server_id AND b.bot = 'honor' AND coalesce((b.config->>'remove_deleted')::boolean, TRUE)
          RETURNING h.message_id, h.channel_id, h.post_id",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for (_, channel, post) in rows {
        if let Some(p) = post {
            messaging::remove_system_message(st, channel, p).await;
        }
    }
}

async fn get_card(State(st): State<AppState>, u: AuthUser, Path(mid): Path<i64>) -> ApiResult<Json<Value>> {
    let row: Option<(i64, i64, i64, bool)> =
        sqlx::query_as("SELECT h.server_id, h.channel_id, h.source_id, h.gone FROM honor_posts h WHERE h.message_id = $1").bind(mid).fetch_optional(&st.db).await?;
    let (sid, channel, source, gone) = row.ok_or_else(|| AppError::not_found("Message introuvable"))?;
    messaging::channel_ctx(&st, u.id, channel).await?;
    // Salon d'origine devenu privé depuis : seuls ceux qui le voient encore lisent la carte.
    let root: i64 = sqlx::query_scalar("SELECT coalesce(parent_channel_id, id) FROM channels WHERE id = $1").bind(source).fetch_one(&st.db).await?;
    if !readable_by_all(&st, sid, root).await? && messaging::channel_ctx(&st, u.id, source).await.is_err() {
        return Err(AppError::forbidden("Ce message n'est plus visible"));
    }
    let sql = format!(
        "SELECT jsonb_build_object('id', h.message_id, 'server_id', h.server_id, 'channel_id', h.source_id, 'channel_name', c.name,
            'emoji', h.emoji, 'count', h.count, 'gone', h.gone,
            'author', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = h.author_id),
            'content', CASE WHEN h.gone THEN h.content ELSE m.content END,
            'attachments', CASE WHEN h.gone THEN h.attachments ELSE m.attachments END)
         FROM honor_posts h JOIN channels c ON c.id = h.source_id LEFT JOIN messages m ON m.id = h.message_id WHERE h.message_id = $1"
    );
    let mut v: Value = sqlx::query_scalar(&sql).bind(mid).fetch_one(&st.db).await?;
    v["gone"] = json!(gone);
    Ok(Json(v))
}
