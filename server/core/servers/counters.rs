//! Bot Compteurs : une ligne verrouillée de la liste des salons, dont le nom montre un nombre.
//! Personne ne peut les ouvrir ni y écrire (refusé dans `channel_ctx`).

use axum::{
    extract::{Path, State},
    routing::{post, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{audit, broadcast_server, channel_audience, check_channel_room, check_same_server, perm, require_channel_perm, require_perm};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::event,
    state::AppState,
};

const MAX_COUNTERS: i64 = 10;

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/counters", post(create)).route("/servers/{id}/counters/{cid}", put(update))
}

#[derive(Deserialize)]
struct CounterReq {
    /// members, boosts, online, role ou flame
    what: String,
    role_id: Option<i64>,
    /// Nom affiché, avec `{n}` à la place du nombre.
    text: String,
    category_id: Option<i64>,
}

async fn clean(st: &AppState, id: i64, r: &CounterReq) -> ApiResult<Value> {
    if !matches!(r.what.as_str(), "members" | "boosts" | "online" | "role" | "flame") {
        return Err(AppError::bad_request("Compteur invalide"));
    }
    let text = r.text.trim();
    if text.matches("{n}").count() != 1 || text.chars().count() > 48 || text.chars().any(char::is_control) {
        return Err(AppError::bad_request("Le nom doit contenir une fois le nombre, et 45 caractères au plus"));
    }
    if r.what == "role" {
        check_same_server(st, id, "roles", Some(r.role_id.ok_or_else(|| AppError::bad_request("Choisissez un rôle"))?)).await?;
    }
    Ok(json!({"what": r.what, "role_id": r.role_id.filter(|_| r.what == "role"), "text": text}))
}

/// Nom affiché : le nombre du moment, avec un espace entre les milliers.
async fn render(st: &AppState, id: i64, c: &Value) -> ApiResult<String> {
    let n: i64 = match c["what"].as_str().unwrap_or("") {
        "online" => super::member_ids(st, id).await?.iter().filter(|u| st.hub.presence_of(**u) != "offline").count() as i64,
        "boosts" => sqlx::query_scalar("SELECT boosts::bigint FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?,
        "role" => sqlx::query_scalar("SELECT count(*) FROM member_roles WHERE server_id = $1 AND role_id = $2").bind(id).bind(c["role_id"].as_i64()).fetch_one(&st.db).await?,
        "flame" => sqlx::query_scalar("SELECT coalesce((SELECT f.count::bigint FROM server_flames f JOIN servers s ON s.id = f.server_id WHERE s.id = $1 AND s.boost_level > 0), 0)").bind(id).fetch_one(&st.db).await?,
        _ => sqlx::query_scalar("SELECT count(*) FROM server_members WHERE server_id = $1").bind(id).fetch_one(&st.db).await?,
    };
    Ok(c["text"].as_str().unwrap_or("{n}").replace("{n}", &spaced(n)))
}

fn spaced(n: i64) -> String {
    let d = n.to_string();
    let mut out = String::new();
    for (i, c) in d.chars().enumerate() {
        if i > 0 && (d.len() - i) % 3 == 0 {
            out.push('\u{202F}');
        }
        out.push(c);
    }
    out
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<CounterReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_CHANNELS).await?;
    check_channel_room(&st, id).await?;
    if crate::bots::config(&st, id, "counters").await.is_none() {
        return Err(AppError::bad_request("Activez d'abord le bot Compteurs"));
    }
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM channels WHERE server_id = $1 AND kind = 'counter'").bind(id).fetch_one(&st.db).await?;
    if n >= MAX_COUNTERS {
        return Err(AppError::bad_request("10 compteurs au plus par serveur"));
    }
    check_same_server(&st, id, "categories", r.category_id).await?;
    let c = clean(&st, id, &r).await?;
    let name = render(&st, id, &c).await?;
    let v: Value = sqlx::query_scalar(
        "INSERT INTO channels (server_id, category_id, kind, name, position, counter, counter_at) VALUES ($1,$2,'counter',$3,-1,$4,now()) RETURNING to_jsonb(channels)",
    )
    .bind(id)
    .bind(r.category_id)
    .bind(&name)
    .bind(&c)
    .fetch_one(&st.db)
    .await?;
    audit(&st, id, u.id, "channel_create", "channel", v["id"].as_i64(), json!({"name": name, "kind": "counter"})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(v))
}

async fn update(State(st): State<AppState>, u: AuthUser, Path((id, cid)): Path<(i64, i64)>, Json(r): Json<CounterReq>) -> ApiResult<Json<Value>> {
    require_channel_perm(&st, id, cid, u.id, perm::MANAGE_CHANNELS).await?;
    check_same_server(&st, id, "categories", r.category_id).await?;
    let c = clean(&st, id, &r).await?;
    let name = render(&st, id, &c).await?;
    let v: Option<Value> = sqlx::query_scalar("UPDATE channels SET name = $3, counter = $4, category_id = $5, counter_at = now() WHERE id = $1 AND server_id = $2 AND kind = 'counter' RETURNING to_jsonb(channels)")
        .bind(cid)
        .bind(id)
        .bind(&name)
        .bind(&c)
        .bind(r.category_id)
        .fetch_optional(&st.db)
        .await?;
    let v = v.ok_or_else(|| AppError::not_found("Compteur introuvable"))?;
    audit(&st, id, u.id, "channel_update", "channel", Some(cid), json!({"name": name})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(v))
}

/// Toutes les minutes : compteurs pas revus depuis 5 minutes. Seul un nombre changé est envoyé.
pub async fn tick(st: &AppState) {
    let due: Vec<(i64, i64, String, Value)> = sqlx::query_as(
        "UPDATE channels SET counter_at = now() WHERE id IN (SELECT id FROM channels WHERE kind = 'counter' AND counter_at < now() - interval '295 seconds'
            AND EXISTS(SELECT 1 FROM server_bots b WHERE b.server_id = channels.server_id AND b.bot = 'counters' AND b.enabled) ORDER BY counter_at LIMIT 200)
         RETURNING id, server_id, name, counter",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for (cid, sid, old, c) in due {
        let Ok(name) = render(st, sid, &c).await else { continue };
        if name == old {
            continue;
        }
        if sqlx::query("UPDATE channels SET name = $2 WHERE id = $1").bind(cid).bind(&name).execute(&st.db).await.is_ok() {
            if let Ok(ids) = channel_audience(st, sid, Some(cid)).await {
                st.hub.send_users(&ids, &event("COUNTER_UPDATE", json!({"server_id": sid, "channel_id": cid, "name": name})));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn thousands() {
        assert_eq!(super::spaced(7), "7");
        assert_eq!(super::spaced(248), "248");
        assert_eq!(super::spaced(12_345), "12\u{202F}345");
        assert_eq!(super::spaced(1_234_567), "1\u{202F}234\u{202F}567");
    }
}
