//! Galerie d'automatisations : modèles proposés par les membres, relus par l'équipe Zouplin.
//!
//! Un modèle ne garde ni salon ni rôle du serveur d'origine. L'installer ouvre l'éditeur habituel :
//! tous les contrôles d'une automatisation écrite à la main s'appliquent.

use axum::{
    extract::{Path, Query, State},
    routing::{delete, get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::{staff, AuthUser},
    error::{ApiResult, AppError},
    notifications,
    servers::{self, perm},
    social::clean,
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/automation-templates", get(list))
        .route("/automation-templates/review", get(review_list))
        .route("/automation-templates/{tid}", delete(remove))
        .route("/automation-templates/{tid}/review", post(review))
        .route("/servers/{id}/automations/{aid}/share", post(share))
}

const TEMPLATE_SQL: &str = "jsonb_build_object('id', t.id, 'name', t.name, 'description', t.description, 'trigger', t.trigger, 'conditions', t.conditions, 'actions', t.actions,
    'state', t.state, 'reason', t.reason, 'official', t.official, 'mine', t.author_id IS NOT DISTINCT FROM $1,
    'author', (SELECT coalesce(nullif(u.display_name, ''), u.username) FROM users u WHERE u.id = t.author_id),
    'servers', (SELECT count(*) FROM automation_installs i WHERE i.template_id = t.id))";

#[derive(Deserialize)]
struct ListQ {
    #[serde(default)]
    q: String,
    #[serde(default)]
    sort: String,
}

/// Modèles acceptés, et les miens même en attente.
async fn list(State(st): State<AppState>, u: AuthUser, Query(q): Query<ListQ>) -> ApiResult<Json<Value>> {
    let word = format!("%{}%", clean(&q.q, 60).replace(['\\', '%', '_'], ""));
    let order = if q.sort == "new" { "t.id DESC" } else { "(SELECT count(*) FROM automation_installs i WHERE i.template_id = t.id) DESC, t.id" };
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(x.j), '[]') FROM (SELECT {TEMPLATE_SQL} AS j FROM automation_templates t WHERE (t.state = 'shown' OR t.author_id = $1) AND (t.name ILIKE $2 OR t.description ILIKE $2) ORDER BY {order} LIMIT 100) x"
    ))
    .bind(u.id)
    .bind(word)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

/// Retire tout ce qui désigne le serveur d'origine.
fn neutral(v: &mut Value) {
    match v {
        Value::Object(o) => {
            for (k, x) in o.iter_mut() {
                match k.as_str() {
                    "channel_id" => *x = Value::Null,
                    "channels" => *x = json!([]),
                    "role_id" => *x = json!(0),
                    _ => neutral(x),
                }
            }
        }
        Value::Array(l) => l.iter_mut().for_each(neutral),
        _ => {}
    }
}

#[derive(Deserialize)]
struct Share {
    description: String,
}

async fn share(State(st): State<AppState>, u: AuthUser, Path((id, aid)): Path<(i64, i64)>, Json(r): Json<Share>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let description = clean(&r.description, 160);
    if description.chars().count() < 10 {
        return Err(AppError::bad_request("Expliquez en une phrase ce que fait ce modèle"));
    }
    let (name, mut trigger, mut conditions, mut actions): (String, Value, Value, Value) = sqlx::query_as("SELECT name, trigger, conditions, actions FROM automations WHERE id = $1 AND server_id = $2")
        .bind(aid)
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Automatisation introuvable"))?;
    [&mut trigger, &mut conditions, &mut actions].into_iter().for_each(neutral);
    st.actions.check(&st.db, u.id, "template_new")?;
    let tid: i64 = sqlx::query_scalar("INSERT INTO automation_templates (author_id, name, description, trigger, conditions, actions) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id")
        .bind(u.id)
        .bind(name)
        .bind(description)
        .bind(trigger)
        .bind(conditions)
        .bind(actions)
        .fetch_one(&st.db)
        .await?;
    Ok(Json(json!({ "id": tid, "state": "pending" })))
}

/// Compte une installation (une fois par serveur). Un modèle pas encore accepté ne compte pas.
pub(super) async fn installed(st: &AppState, server_id: i64, template: i64) {
    let _ = sqlx::query("INSERT INTO automation_installs (template_id, server_id) SELECT id, $2 FROM automation_templates WHERE id = $1 AND state = 'shown' ON CONFLICT DO NOTHING")
        .bind(template)
        .bind(server_id)
        .execute(&st.db)
        .await;
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path(tid): Path<i64>) -> ApiResult<Json<Value>> {
    let staff = staff::can(&st, &u, "automations").await;
    let n = sqlx::query("DELETE FROM automation_templates WHERE id = $1 AND (author_id = $2 OR $3)").bind(tid).bind(u.id).bind(staff).execute(&st.db).await?.rows_affected();
    if n == 0 {
        return Err(AppError::not_found("Modèle introuvable"));
    }
    Ok(Json(json!({ "ok": true })))
}

async fn review_list(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    staff::require(&st, &u, "automations").await?;
    let v: Value = sqlx::query_scalar(&format!("SELECT coalesce(jsonb_agg({TEMPLATE_SQL} ORDER BY t.id), '[]') FROM automation_templates t WHERE t.state = 'pending'")).bind(u.id).fetch_one(&st.db).await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct Review {
    accept: bool,
    #[serde(default)]
    reason: String,
}

async fn review(State(st): State<AppState>, u: AuthUser, Path(tid): Path<i64>, Json(r): Json<Review>) -> ApiResult<Json<Value>> {
    staff::require(&st, &u, "automations").await?;
    let reason = clean(&r.reason, 300);
    let (author, name): (Option<i64>, String) = sqlx::query_as("UPDATE automation_templates SET state = $2, reason = $3 WHERE id = $1 AND state = 'pending' RETURNING author_id, name")
        .bind(tid)
        .bind(if r.accept { "shown" } else { "refused" })
        .bind(&reason)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::conflict("Ce modèle a déjà été relu"))?;
    if let Some(a) = author.filter(|a| *a != u.id) {
        notifications::notify(&st, a, "reviewed", json!({ "what": "template", "title": name, "accepted": r.accept, "reason": reason })).await;
    }
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modele_sans_serveur() {
        let mut v = json!([{ "type": "message", "channel_id": 12, "text": "a" }, { "type": "role_add", "role_id": 9 }, { "type": "message", "channels": [1, 2] }]);
        neutral(&mut v);
        assert_eq!(v, json!([{ "type": "message", "channel_id": null, "text": "a" }, { "type": "role_add", "role_id": 0 }, { "type": "message", "channels": [] }]));
    }
}
