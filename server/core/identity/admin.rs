//! Panel de l'Owner : applications, connexions d'un compte, journal, invitations à la bêta.

use axum::{
    extract::{Path, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::*;

fn owner(u: &AuthUser) -> ApiResult<()> {
    all_keys()?;
    if !u.is_owner() {
        return Err(AppError::forbidden("Réservé à l'Owner de Zouplin"));
    }
    Ok(())
}

pub async fn apps(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    Ok(Json(sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'client_id', a.client_id, 'name', a.name, 'website', a.website, 'privacy_url', a.privacy_url, 'logo_url', a.logo_url, 'verified', a.verified,
            'status', a.status, 'status_reason', a.status_reason, 'test_mode', a.test_mode, 'scopes', a.scopes, 'created_at', a.created_at,
            'owner', (SELECT username FROM users WHERE id = a.owner_id),
            'redirects', (SELECT coalesce(jsonb_agg(uri ORDER BY uri), '[]') FROM identity_redirects WHERE app_id = a.id),
            'grants', (SELECT count(*) FROM identity_grants g JOIN identity_subjects j ON j.sub = g.sub WHERE j.app_id = a.id AND j.user_id IS NOT NULL AND g.revoked_at IS NULL),
            'reports', (SELECT count(*) FROM reports r WHERE r.target_type = 'app' AND r.target_id = a.id AND r.status IN ('open','reviewing'))) ORDER BY a.id DESC), '[]')
         FROM identity_apps a WHERE a.status <> 'deleted'",
    )
    .fetch_one(&st.db)
    .await?))
}

#[derive(Deserialize)]
pub struct AppAction {
    action: String,
    #[serde(default)]
    reason: String,
}

pub async fn update_app(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<AppAction>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let row: Option<(String, Option<i64>)> = sqlx::query_as("SELECT name, owner_id FROM identity_apps WHERE id = $1 AND status <> 'deleted'").bind(id).fetch_optional(&st.db).await?;
    let (name, dev) = row.ok_or_else(|| AppError::not_found("Application introuvable"))?;
    let reason = r.reason.trim();
    let told = match r.action.as_str() {
        "verify" | "unverify" => {
            sqlx::query("UPDATE identity_apps SET verified = $2 WHERE id = $1").bind(id).bind(r.action == "verify").execute(&st.db).await?;
            if r.action == "verify" { "est maintenant vérifiée" } else { "n'est plus vérifiée" }
        }
        "suspend" => {
            if reason.is_empty() || reason.len() > 300 {
                return Err(AppError::bad_request("Indiquez un motif"));
            }
            let mut tx = st.db.begin().await?;
            sqlx::query("UPDATE identity_apps SET status = 'suspended', status_reason = $2 WHERE id = $1").bind(id).bind(reason).execute(&mut *tx).await?;
            // Les sessions ne reviennent pas quand l'application est réactivée.
            sqlx::query("UPDATE identity_sessions s SET revoked_at = now() FROM identity_grants g JOIN identity_subjects j ON j.sub = g.sub WHERE g.id = s.grant_id AND j.app_id = $1 AND s.revoked_at IS NULL").bind(id).execute(&mut *tx).await?;
            tx.commit().await?;
            "a été suspendue"
        }
        "activate" => {
            sqlx::query("UPDATE identity_apps SET status = 'active', status_reason = '' WHERE id = $1").bind(id).execute(&st.db).await?;
            "est de nouveau active"
        }
        "delete" => {
            super::account::delete_app(&st, id).await?;
            "a été supprimée"
        }
        _ => return Err(AppError::bad_request("Action inconnue")),
    };
    audit(&st, u.id, &format!("admin_app_{}", r.action), Some(id), json!({"name": name, "reason": reason})).await;
    notify_user(&st, dev, &format!("Votre application {name} {told}{}", if reason.is_empty() { String::new() } else { format!(" : {reason}") })).await;
    Ok(Json(json!({"ok": true})))
}

async fn find(st: &AppState, name: &str) -> ApiResult<(i64, String)> {
    sqlx::query_as("SELECT id, username FROM users WHERE lower(username) = lower($1) AND NOT is_bot").bind(name.trim().trim_start_matches('@')).fetch_optional(&st.db).await?.ok_or_else(|| AppError::not_found("Compte introuvable"))
}

/// Connexions d'un compte. Chaque consultation est inscrite au journal.
pub async fn user(State(st): State<AppState>, u: AuthUser, Path(name): Path<String>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let (id, username) = find(&st, &name).await?;
    let sites: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('name', a.name, 'website', a.website, 'scopes', g.scopes, 'since', g.created_at, 'last_used', g.last_used, 'expires_at', g.expires_at,
            'sessions', (SELECT count(*) FROM identity_sessions s WHERE s.grant_id = g.id AND s.revoked_at IS NULL AND s.expires_at > now())) ORDER BY g.last_used DESC), '[]')
         FROM identity_grants g JOIN identity_subjects j ON j.sub = g.sub JOIN identity_apps a ON a.id = j.app_id WHERE j.user_id = $1 AND g.revoked_at IS NULL",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    audit(&st, u.id, "admin_user_viewed", None, json!({"user_id": id})).await;
    Ok(Json(json!({"id": id, "username": username, "sites": sites})))
}

pub async fn revoke_user(State(st): State<AppState>, u: AuthUser, Path(name): Path<String>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let (id, _) = find(&st, &name).await?;
    let n = super::account::revoke_all(&st, id, "admin").await?;
    audit(&st, u.id, "admin_user_revoked", None, json!({"user_id": id, "sites": n})).await;
    if n > 0 {
        notify_user(&st, Some(id), "L'équipe Zouplin a déconnecté votre compte des sites reliés").await;
    }
    Ok(Json(json!({"ok": true, "sites": n})))
}

pub async fn audit_log(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    Ok(Json(sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'action', l.action, 'actor', (SELECT username FROM users WHERE id = l.actor_id), 'app', (SELECT name FROM identity_apps WHERE id = l.target_id), 'details', l.details, 'at', l.created_at) ORDER BY l.id DESC), '[]')
         FROM (SELECT * FROM audit_logs WHERE server_id = $1 ORDER BY id DESC LIMIT 200) l",
    )
    .bind(AUDIT_ID)
    .fetch_one(&st.db)
    .await?))
}

pub async fn beta(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let v = database::get_config(&st.db, "identity_beta").await?;
    let ids: Vec<i64> = v["users"].as_array().map(|l| l.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
    let names: Vec<String> = sqlx::query_scalar("SELECT username FROM users WHERE id = ANY($1) ORDER BY lower(username)").bind(ids).fetch_all(&st.db).await?;
    Ok(Json(json!({"open": v["open"] == true, "users": names})))
}

#[derive(Deserialize)]
pub struct BetaEdit {
    username: String,
    invited: bool,
}

/// Invite ou retire un compte. L'ouverture à tous n'est pas proposée : la bêta est privée.
pub async fn set_beta(State(st): State<AppState>, u: AuthUser, Json(r): Json<BetaEdit>) -> ApiResult<Json<Value>> {
    owner(&u)?;
    let (id, name) = find(&st, &r.username).await?;
    let mut v = database::get_config(&st.db, "identity_beta").await?;
    let mut ids: Vec<i64> = v["users"].as_array().map(|l| l.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
    ids.retain(|x| *x != id);
    if r.invited {
        ids.push(id);
    }
    if !v.is_object() {
        v = json!({"open": false});
    }
    v["users"] = json!(ids);
    database::set_config(&st.db, "identity_beta", &v).await?;
    audit(&st, u.id, if r.invited { "beta_invited" } else { "beta_removed" }, None, json!({"user_id": id})).await;
    if r.invited {
        notify_user(&st, Some(id), "Vous êtes invité à la bêta de Zouplin Connect : Paramètres, Zouplin Connect").await;
    }
    beta(State(st), AuthUser { id: u.id, username: name, session_id: u.session_id }).await
}
