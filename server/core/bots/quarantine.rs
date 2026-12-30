//! Bot `quarantine` : une personne isolée ne voit plus qu'un seul salon, le temps d'une vérification.
//! Ses rôles restent attachés à son compte mais ne donnent plus aucun droit (fonction SQL `channel_perms`
//! et `servers::member_perms`) : elle les retrouve donc à la sortie, avec leur date de fin.

use axum::{
    extract::{Path, State},
    routing::{delete, get},
    Json, Router,
};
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

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/quarantine", get(list).post(add))
        .route("/servers/{id}/quarantine/{uid}", delete(remove))
}

/// Réglages remis dans leurs bornes ; sans salon choisi, crée un salon « quarantaine » vu par l'équipe seulement.
pub async fn prepare(st: &AppState, id: i64, u: &AuthUser, perms: i64, enabled: bool, cfg: &mut Value) -> ApiResult<()> {
    if perms & perm::KICK_MEMBERS == 0 {
        return Err(AppError::forbidden("Il faut la permission « Expulser des membres » pour régler la quarantaine"));
    }
    let flag = |k: &str| cfg[k].as_bool().unwrap_or(false);
    *cfg = json!({
        "channel_id": cfg["channel_id"].as_i64(),
        "recent": flag("recent"),
        "hours": cfg["hours"].as_i64().unwrap_or(24).clamp(1, 720),
        "raid": flag("raid"),
        "warns": flag("warns"),
        "warn_count": cfg["warn_count"].as_i64().unwrap_or(3).clamp(1, 50),
    });
    if let Some(c) = cfg["channel_id"].as_i64() {
        let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channels WHERE id = $1 AND server_id = $2 AND kind = 'text' AND NOT is_ticket)").bind(c).bind(id).fetch_one(&st.db).await?;
        if !ok {
            cfg["channel_id"] = Value::Null;
        }
    }
    if enabled && cfg["channel_id"].is_null() {
        servers::check_channel_room(st, id).await?;
        let cid: i64 = sqlx::query_scalar(
            "WITH c AS (INSERT INTO channels (server_id, kind, name, topic, position) VALUES ($1, 'text', 'quarantaine', 'Personnes isolées le temps d''une vérification.', 999) RETURNING id),
                  o AS (INSERT INTO channel_overwrites (channel_id, kind, target_id, allow, deny)
                        SELECT c.id, 'role', r.id, CASE WHEN r.is_default THEN 0 ELSE 3 END, CASE WHEN r.is_default THEN 1 ELSE 0 END
                          FROM c, roles r WHERE r.server_id = $1 AND (r.is_default OR r.permissions & 8228 <> 0)
                        UNION ALL SELECT c.id, 'user', $2, 3, 0 FROM c)
             SELECT id FROM c",
        )
        .bind(id)
        .bind(u.id)
        .fetch_one(&st.db)
        .await?;
        cfg["channel_id"] = json!(cid);
        servers::audit(st, id, u.id, "channel_create", "channel", Some(cid), json!({ "name": "quarantaine", "kind": "text" })).await;
    }
    Ok(())
}

/// Après l'enregistrement : les personnes isolées suivent le salon choisi, ou sortent si le bot est coupé.
pub async fn saved(st: &AppState, id: i64, enabled: bool, cfg: &Value) -> ApiResult<()> {
    let ids: Vec<i64> = if enabled {
        sqlx::query_scalar("UPDATE member_quarantine SET channel_id = $2 WHERE server_id = $1 AND channel_id IS DISTINCT FROM $2 RETURNING user_id").bind(id).bind(cfg["channel_id"].as_i64()).fetch_all(&st.db).await?
    } else {
        sqlx::query_scalar("DELETE FROM member_quarantine WHERE server_id = $1 RETURNING user_id").bind(id).fetch_all(&st.db).await?
    };
    st.hub.send_users(&ids, &event("SERVER_UPDATE", json!({ "server_id": id })));
    Ok(())
}

/// Isole un membre. `actor` vide : règle du bot (jamais sur l'équipe du serveur).
/// Renvoie `false` si la personne est déjà isolée, n'est pas membre, ou est protégée.
pub async fn isolate(st: &AppState, sid: i64, uid: i64, actor: Option<i64>, reason: &str) -> ApiResult<bool> {
    let cfg = config(st, sid, "quarantine").await.ok_or_else(|| AppError::bad_request("Activez d'abord le bot Quarantaine (Paramètres du serveur, Bots)"))?;
    let channel = cfg["channel_id"].as_i64();
    if actor.is_none() && crate::moderation::reports::team(st, sid).await?.contains(&uid) {
        return Ok(false);
    }
    let n = sqlx::query(
        "INSERT INTO member_quarantine (server_id, user_id, channel_id, actor_id, reason)
         SELECT $1, $2, (SELECT id FROM channels WHERE id = $3 AND server_id = $1), $4, $5
           FROM server_members m JOIN servers s ON s.id = m.server_id JOIN users u ON u.id = m.user_id AND NOT u.is_bot
          WHERE m.server_id = $1 AND m.user_id = $2 AND s.owner_id <> $2 ON CONFLICT DO NOTHING",
    )
    .bind(sid)
    .bind(uid)
    .bind(channel)
    .bind(actor)
    .bind(reason)
    .execute(&st.db)
    .await?
    .rows_affected();
    if n == 0 {
        return Ok(false);
    }
    crate::features::cases::record(st, sid, uid, actor, "quarantine", reason, json!({})).await;
    servers::audit(st, sid, actor.unwrap_or(0), "member_quarantine", "user", Some(uid), json!({ "reason": reason })).await;
    let name: String = sqlx::query_scalar("SELECT name FROM servers WHERE id = $1").bind(sid).fetch_one(&st.db).await?;
    notify(st, uid, "server_notice", json!({ "server_id": sid, "server_name": name, "text": "Vous êtes en quarantaine : vous ne voyez qu'un seul salon le temps d'une vérification.", "channel_id": channel })).await;
    refresh(st, sid, uid).await;
    if let Some(c) = channel {
        let text = format!("[[mod:quarantine:{uid}:{}:0]]{}", actor.unwrap_or(0), if reason.is_empty() { String::new() } else { format!("\n{reason}") });
        let _ = messaging::post_system_message(st, c, &text, vec![]).await;
    }
    Ok(true)
}

async fn refresh(st: &AppState, sid: i64, uid: i64) {
    st.hub.send_user(uid, &event("SERVER_UPDATE", json!({ "server_id": sid })));
    // Retire aussi la personne du vocal qu'elle ne voit plus.
    servers::broadcast_server(st, sid, event("MEMBER_UPDATE", json!({ "server_id": sid, "user_id": uid }))).await;
}

/// Une personne vient d'arriver : compte récent ?
pub async fn on_join(st: &AppState, sid: i64, uid: i64) {
    let Some(cfg) = config(st, sid, "quarantine").await else { return };
    if cfg["recent"] != true {
        return;
    }
    let hours = cfg["hours"].as_i64().unwrap_or(24);
    let recent: bool = sqlx::query_scalar("SELECT created_at > now() - make_interval(hours => $2) FROM users WHERE id = $1").bind(uid).bind(hours as i32).fetch_one(&st.db).await.unwrap_or(false);
    if recent {
        let _ = isolate(st, sid, uid, None, &format!("Compte créé depuis moins de {hours} heure{}", if hours > 1 { "s" } else { "" })).await;
    }
}

/// Arrivées comptées dans une alerte Anti-raid.
pub async fn on_raid(st: &AppState, sid: i64, ids: &[i64]) {
    if config(st, sid, "quarantine").await.is_some_and(|c| c["raid"] == true) {
        for uid in ids {
            let _ = isolate(st, sid, *uid, None, "Arrivée pendant une alerte Anti-raid").await;
        }
    }
}

pub async fn on_warn(st: &AppState, sid: i64, uid: i64, total: i64) {
    let Some(cfg) = config(st, sid, "quarantine").await else { return };
    if cfg["warns"] == true && total >= cfg["warn_count"].as_i64().unwrap_or(3) {
        let _ = isolate(st, sid, uid, None, &format!("{total} avertissement{}", if total > 1 { "s" } else { "" })).await;
    }
}

async fn list(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::KICK_MEMBERS).await?;
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('user', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = q.user_id), 'reason', q.reason, 'created_at', q.created_at,
            'actor', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = q.actor_id)) ORDER BY q.created_at DESC), '[]') FROM member_quarantine q WHERE q.server_id = $1"
    ))
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

/// Même règle que les autres sanctions : on n'agit pas sur un rang égal ou supérieur.
pub async fn check_rank(st: &AppState, id: i64, actor: i64, uid: i64) -> ApiResult<()> {
    servers::require_perm(st, id, actor, perm::KICK_MEMBERS).await?;
    if uid == actor || servers::top_role_position(st, id, uid).await? >= servers::top_role_position(st, id, actor).await? {
        return Err(AppError::forbidden("Ce membre a un rôle supérieur ou égal au vôtre"));
    }
    Ok(())
}

#[derive(Deserialize)]
struct Add {
    user_id: i64,
    #[serde(default)]
    reason: String,
}

async fn add(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Add>) -> ApiResult<Json<Value>> {
    check_rank(&st, id, u.id, r.user_id).await?;
    let reason: String = r.reason.trim().chars().take(400).collect();
    if !isolate(&st, id, r.user_id, Some(u.id), &reason).await? {
        return Err(AppError::conflict("Cette personne est déjà en quarantaine, ou n'est pas membre du serveur"));
    }
    Ok(Json(json!({ "ok": true })))
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path((id, uid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    check_rank(&st, id, u.id, uid).await?;
    let n = sqlx::query("DELETE FROM member_quarantine WHERE server_id = $1 AND user_id = $2").bind(id).bind(uid).execute(&st.db).await?.rows_affected();
    if n == 0 {
        return Err(AppError::not_found("Cette personne n'est pas en quarantaine"));
    }
    servers::audit(&st, id, u.id, "member_unquarantine", "user", Some(uid), json!({})).await;
    let name: String = sqlx::query_scalar("SELECT name FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    notify(&st, uid, "server_notice", json!({ "server_id": id, "server_name": name, "text": "Votre quarantaine est terminée. Vous retrouvez vos rôles et vos salons." })).await;
    refresh(&st, id, uid).await;
    Ok(Json(json!({ "ok": true })))
}
