//! Casier de modération : avertissements, notes du staff et sanctions de chaque membre, visibles
//! par l'équipe du serveur (permission « Expulser » ou « Voir le journal d'audit »).

use axum::{
    extract::{Path, State},
    routing::{delete, get},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    servers::{self, perm},
    state::AppState,
    users::MINI_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/members/{uid}/cases", get(list).post(create))
        .route("/servers/{id}/cases/{cid}", delete(remove))
}

/// Ajoute une entrée au casier (appelé aussi par les sanctions et l'AutoMod).
pub async fn record(st: &AppState, server_id: i64, user_id: i64, moderator: Option<i64>, kind: &str, reason: &str, details: Value) {
    let _ = sqlx::query("INSERT INTO mod_cases (server_id, user_id, moderator_id, kind, reason, details) VALUES ($1,$2,$3,$4,$5,$6)")
        .bind(server_id)
        .bind(user_id)
        .bind(moderator.filter(|m| *m > 0))
        .bind(kind)
        .bind(reason.chars().take(400).collect::<String>())
        .bind(details)
        .execute(&st.db)
        .await;
}

async fn require_staff(st: &AppState, server_id: i64, user_id: i64) -> ApiResult<i64> {
    let p = servers::member_perms(st, server_id, user_id).await?.ok_or_else(|| AppError::forbidden("Accès refusé"))?;
    if p & (perm::KICK_MEMBERS | perm::VIEW_AUDIT_LOG | perm::ADMINISTRATOR) == 0 {
        return Err(AppError::forbidden("Réservé à l'équipe de modération"));
    }
    Ok(p)
}

async fn list(State(st): State<AppState>, u: AuthUser, Path((id, uid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_staff(&st, id, u.id).await?;
    let sql = format!(
        "SELECT coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object('moderator', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = c.moderator_id))
                ORDER BY c.created_at DESC), '[]')
         FROM mod_cases c WHERE c.server_id = $1 AND c.user_id = $2"
    );
    let cases: Value = sqlx::query_scalar(&sql).bind(id).bind(uid).fetch_one(&st.db).await?;
    let counts: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_object_agg(kind, n), '{}') FROM (SELECT kind, count(*) n FROM mod_cases WHERE server_id = $1 AND user_id = $2 GROUP BY kind) x",
    )
    .bind(id)
    .bind(uid)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({ "cases": cases, "counts": counts })))
}

#[derive(Deserialize)]
struct CaseReq {
    kind: String,
    #[serde(default)]
    reason: String,
    /// Salon où annoncer un avertissement (facultatif).
    channel_id: Option<i64>,
}

/// Avertissement (commande /warn ou fiche du membre).
pub async fn warn(st: &AppState, u: &AuthUser, id: i64, uid: i64, reason: &str, channel_id: Option<i64>) -> ApiResult<Value> {
    let Json(v) = create(
        State(st.clone()),
        u.clone(),
        Path((id, uid)),
        Json(CaseReq { kind: "warn".into(), reason: reason.to_string(), channel_id }),
    )
    .await?;
    Ok(v)
}

async fn create(State(st): State<AppState>, u: AuthUser, Path((id, uid)): Path<(i64, i64)>, Json(r): Json<CaseReq>) -> ApiResult<Json<Value>> {
    let p = require_staff(&st, id, u.id).await?;
    if !matches!(r.kind.as_str(), "warn" | "note") {
        return Err(AppError::bad_request("Type d'entrée inconnu"));
    }
    if r.kind == "warn" && p & (perm::KICK_MEMBERS | perm::ADMINISTRATOR) == 0 {
        return Err(AppError::forbidden("Il faut la permission « Expulser des membres » pour avertir"));
    }
    if uid == u.id {
        return Err(AppError::bad_request("Vous ne pouvez pas vous avertir vous-même"));
    }
    let reason: String = r.reason.trim().chars().take(400).collect();
    if reason.is_empty() {
        return Err(AppError::bad_request("Indiquez une raison"));
    }
    let member: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2)")
        .bind(id)
        .bind(uid)
        .fetch_one(&st.db)
        .await?;
    if !member {
        return Err(AppError::not_found("Ce membre n'est pas sur le serveur"));
    }
    if r.kind == "warn" && servers::top_role_position(&st, id, uid).await? >= servers::top_role_position(&st, id, u.id).await? {
        let owner: bool = sqlx::query_scalar("SELECT owner_id = $2 FROM servers WHERE id = $1").bind(id).bind(u.id).fetch_one(&st.db).await?;
        if !owner {
            return Err(AppError::forbidden("Ce membre a un rôle supérieur ou égal au vôtre"));
        }
    }
    record(&st, id, uid, Some(u.id), &r.kind, &reason, json!({})).await;
    if r.kind == "warn" {
        servers::audit(&st, id, u.id, "member_warn", "user", Some(uid), json!({"reason": reason})).await;
        let next = crate::moderation::sanctions::after_warn(&st, id, uid).await;
        let name: String = sqlx::query_scalar("SELECT name FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?;
        crate::notifications::notify(&st, uid, "warn", json!({"server_id": id, "server_name": name, "reason": reason, "next": next, "from": u.id})).await;
        if let Some(cid) = crate::messaging::announce_channel(&st, id, r.channel_id, u.id).await {
            {
                let _ = crate::messaging::post_system_message(&st, cid, &format!("[[mod:warn:{uid}:{}:0]]\n{reason}", u.id), vec![uid]).await;
            }
        }
    }
    Ok(Json(json!({ "ok": true })))
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path((id, cid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::BAN_MEMBERS).await?;
    let target: Option<i64> = sqlx::query_scalar("SELECT user_id FROM mod_cases WHERE id = $1 AND server_id = $2").bind(cid).bind(id).fetch_optional(&st.db).await?;
    let target = target.ok_or_else(|| AppError::not_found("Entrée introuvable"))?;
    // Ni son propre casier, ni celui d'un membre de rang égal ou supérieur (le créateur du serveur peut tout).
    let top = servers::top_role_position(&st, id, u.id).await?;
    if top != i32::MAX && (target == u.id || servers::top_role_position(&st, id, target).await? >= top) {
        return Err(AppError::forbidden("Vous ne pouvez pas effacer votre casier ni celui d'un membre de rang égal ou supérieur"));
    }
    let r = sqlx::query("DELETE FROM mod_cases WHERE id = $1 AND server_id = $2").bind(cid).bind(id).execute(&st.db).await?;
    if r.rows_affected() == 0 {
        return Err(AppError::not_found("Entrée introuvable"));
    }
    servers::audit(&st, id, u.id, "case_delete", "case", Some(cid), json!({})).await;
    Ok(Json(json!({ "ok": true })))
}
