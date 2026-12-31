//! API publique des bots : chacun peut créer ses propres bots (comptes robots avec un jeton), les
//! ajouter à un serveur qu'il gère, déclarer des commandes /slash (avec autocomplétion côté client)
//! et envoyer des messages avec boutons et menus déroulants.
//!
//! Un bot utilise la même API que l'application, avec `Authorization: Bot <jeton>` (ou `Bearer`),
//! et reçoit les événements en temps réel par la passerelle WebSocket. Les commandes et les clics
//! lui arrivent en `INTERACTION_CREATE` (passerelle) et, s'il a une adresse d'interactions, en POST
//! signé (même signature que les webhooks sortants).

use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};

use axum::{
    extract::{Path, State},
    routing::{delete, get, post, put},
    Json, Router,
};
use chrono::Utc;
use dashmap::DashMap;
use once_cell::sync::Lazy;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::event,
    servers::{self, perm},
    state::AppState,
    users::MINI_USER_SQL,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me/bots", get(my_bots).post(create_bot))
        .route("/me/bots/{id}", axum::routing::patch(update_bot).delete(delete_bot))
        .route("/me/bots/{id}/token", post(reset_token))
        .route("/bots/{id}", get(bot_info))
        .route("/bots/@me/commands", put(set_commands).get(get_commands))
        .route("/bots/@me/servers/{sid}/commands", put(set_server_commands).get(get_server_commands))
        .route("/bots/public", get(directory))
        .route("/me/bots/{id}/stats", get(bot_stats))
        .route("/admin/bots/{id}/verified", put(set_verified))
        .route("/servers/{id}/apps", get(server_apps).post(install_bot))
        .route("/servers/{id}/apps/{bot}", delete(remove_bot))
        .route("/servers/{id}/commands", get(server_commands))
        .route("/channels/{id}/interactions", post(invoke_command))
        .route("/channels/{id}/messages/{mid}/interact", post(click_component))
        .route("/interactions/{token}/reply", post(reply))
        .route("/channels/{id}/ephemeral/{eid}/interact", post(click_ephemeral))
        .route("/interactions/modals/{token}", post(submit_modal))
}

async fn is_bot(st: &AppState, user_id: i64) -> bool {
    sqlx::query_scalar("SELECT is_bot FROM users WHERE id = $1").bind(user_id).fetch_optional(&st.db).await.ok().flatten().unwrap_or(false)
}

async fn require_my_bot(st: &AppState, owner: i64, bot: i64) -> ApiResult<()> {
    let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM bot_apps WHERE bot_id = $1 AND owner_id = $2)")
        .bind(bot)
        .bind(owner)
        .fetch_one(&st.db)
        .await?;
    if !ok {
        return Err(AppError::not_found("Bot introuvable"));
    }
    Ok(())
}

fn bot_sql() -> String {
    format!(
        "SELECT {MINI_USER_SQL} || jsonb_build_object('description', b.description, 'public', b.public,
            'created_at', b.created_at, 'owner_id', b.owner_id, 'verified', b.verified,
            'owner', (SELECT jsonb_build_object('id', o.id, 'username', o.username) FROM users o WHERE o.id = b.owner_id),
            'commands', (SELECT coalesce(jsonb_agg(jsonb_build_object('name', c.name, 'type', c.kind, 'description', c.description, 'options', c.options) ORDER BY c.kind, c.name), '[]') FROM bot_commands c WHERE c.bot_id = b.bot_id AND c.server_id IS NULL),
            'servers', (SELECT count(*) FROM server_members m WHERE m.user_id = b.bot_id))
         FROM bot_apps b JOIN users u ON u.id = b.bot_id"
    )
}

// ------------------------------------------------------------------ Portail des développeurs

async fn my_bots(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let mut v: Value = sqlx::query_scalar(&format!("SELECT coalesce(jsonb_agg(x ORDER BY (x->>'id')::bigint), '[]') FROM ({} WHERE b.owner_id = $1) t(x)", bot_sql()))
        .bind(u.id)
        .fetch_one(&st.db)
        .await?;
    // Adresse d'interactions et abonnements : réservés au propriétaire, absents des fiches publiques.
    let private: Vec<(i64, Option<String>, Value)> =
        sqlx::query_as("SELECT bot_id, interactions_url, to_jsonb(event_types) FROM bot_apps WHERE owner_id = $1").bind(u.id).fetch_all(&st.db).await?;
    // Secret de signature des interactions : visible seulement par le propriétaire, pour vérifier X-Velox-Signature.
    for b in v.as_array_mut().into_iter().flatten() {
        if let Some(id) = b["id"].as_i64() {
            b["interactions_secret"] = json!(interaction_secret(&st, id));
            if let Some((_, url, events)) = private.iter().find(|p| p.0 == id) {
                b["interactions_url"] = json!(url);
                b["event_types"] = events.clone();
            }
        }
    }
    Ok(Json(v))
}

#[derive(Deserialize)]
struct CreateBot {
    username: String,
    #[serde(default)]
    description: String,
}

async fn create_bot(State(st): State<AppState>, u: AuthUser, Json(r): Json<CreateBot>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "bot_create")?;
    if is_bot(&st, u.id).await {
        return Err(AppError::forbidden("Un bot ne peut pas créer de bot"));
    }
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM bot_apps WHERE owner_id = $1").bind(u.id).fetch_one(&st.db).await?;
    if n >= 10 {
        return Err(AppError::bad_request("10 bots au maximum par compte"));
    }
    let name = crate::users::check_username(&st, 0, &r.username).await?;
    if crate::webhooks::impersonates(&name) {
        return Err(AppError::bad_request("Ce nom imite Zouplin ou son équipe"));
    }
    let email = format!("bot-{}@bots.velox.invalid", Uuid::new_v4().simple());
    let mut tx = st.db.begin().await?;
    let (id,): (i64,) = sqlx::query_as("INSERT INTO users (username, email, password_hash, is_bot, email_verified) VALUES ($1,$2,'!bot',TRUE,TRUE) RETURNING id")
        .bind(&name)
        .bind(&email)
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO bot_apps (bot_id, owner_id, description) VALUES ($1,$2,$3)")
        .bind(id)
        .bind(u.id)
        .bind(r.description.trim().chars().take(400).collect::<String>())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let token = crate::auth::create_session(&st, id, "bot", "Bot", "").await?;
    let bot: Value = sqlx::query_scalar(&format!("{} WHERE b.bot_id = $1", bot_sql())).bind(id).fetch_one(&st.db).await?;
    Ok(Json(json!({ "bot": bot, "token": token })))
}

#[derive(Deserialize)]
struct UpdateBot {
    username: Option<String>,
    description: Option<String>,
    avatar_url: Option<String>,
    interactions_url: Option<String>,
    public: Option<bool>,
    /// Événements à recevoir par POST signé sur l'adresse d'interactions.
    event_types: Option<Vec<String>>,
}

async fn update_bot(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<UpdateBot>) -> ApiResult<Json<Value>> {
    require_my_bot(&st, u.id, id).await?;
    if let Some(n) = &r.username {
        let name = crate::users::check_username(&st, id, n).await?;
        if crate::webhooks::impersonates(&name) {
            return Err(AppError::bad_request("Ce nom imite Zouplin ou son équipe"));
        }
        sqlx::query("UPDATE users SET username = $2 WHERE id = $1").bind(id).bind(&name).execute(&st.db).await?;
    }
    if let Some(a) = &r.avatar_url {
        let a = a.trim();
        if !a.is_empty() && !crate::media::is_own(a) {
            return Err(AppError::bad_request("Image invalide"));
        }
        sqlx::query("UPDATE users SET avatar_url = NULLIF($2, '') WHERE id = $1").bind(id).bind(a).execute(&st.db).await?;
    }
    let url = match r.interactions_url.as_deref().map(str::trim) {
        Some("") => Some(None),
        Some(x) => {
            crate::webhooks::safe_client(x).await.map_err(AppError::bad_request)?;
            Some(Some(x.to_string()))
        }
        None => None,
    };
    sqlx::query(
        "UPDATE bot_apps SET description = COALESCE($2, description), public = COALESCE($3, public),
            interactions_url = CASE WHEN $4 THEN $5 ELSE interactions_url END WHERE bot_id = $1",
    )
    .bind(id)
    .bind(r.description.map(|d| d.trim().chars().take(400).collect::<String>()))
    .bind(r.public)
    .bind(url.is_some())
    .bind(url.flatten())
    .execute(&st.db)
    .await?;
    if let Some(types) = r.event_types {
        let mut list: Vec<String> = Vec::new();
        for t in types {
            let t = t.trim().to_uppercase();
            if !EVENT_TYPES.contains(&t.as_str()) {
                return Err(AppError::bad_request(format!("Événement inconnu : {t}")));
            }
            if !list.contains(&t) {
                list.push(t);
            }
        }
        sqlx::query("UPDATE bot_apps SET event_types = $2 WHERE bot_id = $1").bind(id).bind(&list).execute(&st.db).await?;
    }
    forget_subscriptions(None);
    crate::users::broadcast_user_update(&st, id).await;
    let mut bot: Value = sqlx::query_scalar(&format!("{} WHERE b.bot_id = $1", bot_sql())).bind(id).fetch_one(&st.db).await?;
    let (url, events): (Option<String>, Value) =
        sqlx::query_as("SELECT interactions_url, to_jsonb(event_types) FROM bot_apps WHERE bot_id = $1").bind(id).fetch_one(&st.db).await?;
    bot["interactions_url"] = json!(url);
    bot["event_types"] = events;
    Ok(Json(bot))
}

async fn delete_bot(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    require_my_bot(&st, u.id, id).await?;
    release_bot_servers(&st, &[id], Some(u.id)).await?;
    sqlx::query("DELETE FROM users WHERE id = $1 AND is_bot").bind(id).execute(&st.db).await?;
    st.hub.disconnect_user(id);
    Ok(Json(json!({ "ok": true })))
}

/// Nouveau jeton : les anciens sont révoqués.
/// Bots appartenant à un compte (pour suivre sa suspension ou sa suppression).
pub async fn owned_bots(st: &AppState, owner: i64) -> Vec<i64> {
    sqlx::query_scalar("SELECT bot_id FROM bot_apps WHERE owner_id = $1").bind(owner).fetch_all(&st.db).await.unwrap_or_default()
}

/// Serveurs créés autrefois par un bot (ce n'est plus possible) : ils passent à `heir`, ou sont
/// supprimés. Sans cela, la suppression du bot échouait.
async fn release_bot_servers(st: &AppState, bots: &[i64], heir: Option<i64>) -> ApiResult<()> {
    if let Some(h) = heir {
        sqlx::query("INSERT INTO server_members (server_id, user_id, accepted_rules) SELECT id, $2, TRUE FROM servers WHERE owner_id = ANY($1) ON CONFLICT DO NOTHING")
            .bind(bots)
            .bind(h)
            .execute(&st.db)
            .await?;
        sqlx::query("UPDATE servers SET owner_id = $2 WHERE owner_id = ANY($1)").bind(bots).bind(h).execute(&st.db).await?;
    } else {
        sqlx::query("DELETE FROM servers WHERE owner_id = ANY($1) AND NOT is_official").bind(bots).execute(&st.db).await?;
    }
    Ok(())
}

/// Supprime les comptes bots d'un propriétaire et ferme leurs connexions (à appeler avant de supprimer le propriétaire).
pub async fn delete_owned_bots(st: &AppState, owner: i64) -> ApiResult<()> {
    let bots = owned_bots(st, owner).await;
    if bots.is_empty() {
        return Ok(());
    }
    release_bot_servers(st, &bots, None).await?;
    sqlx::query("DELETE FROM users WHERE is_bot AND id = ANY($1)").bind(&bots).execute(&st.db).await?;
    for b in bots {
        st.hub.disconnect_user(b);
    }
    Ok(())
}

async fn reset_token(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    require_my_bot(&st, u.id, id).await?;
    sqlx::query("UPDATE sessions SET revoked = TRUE WHERE user_id = $1").bind(id).execute(&st.db).await?;
    st.hub.send_user(id, &event("SESSION_REVOKED", json!({})));
    // Les connexions ouvertes avec l'ancien jeton sont fermées.
    st.hub.disconnect_user(id);
    let token = crate::auth::create_session(&st, id, "bot", "Bot", "").await?;
    Ok(Json(json!({ "token": token })))
}

/// Fiche publique d'un bot (page d'ajout à un serveur).
async fn bot_info(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar(&format!("{} WHERE b.bot_id = $1 AND (b.public OR b.owner_id = $2)", bot_sql()))
        .bind(id)
        .bind(u.id)
        .fetch_optional(&st.db)
        .await?;
    Ok(Json(v.ok_or_else(|| AppError::not_found("Bot introuvable ou privé"))?))
}

// ------------------------------------------------------------------ Commandes

#[derive(Deserialize)]
struct CommandIn {
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    options: Vec<Value>,
    /// slash (par défaut), message (clic droit sur un message) ou user (clic droit sur un membre)
    #[serde(default, rename = "type")]
    kind: Option<String>,
    /// Permission demandée pour voir et utiliser la commande (ex. « manage_messages »).
    #[serde(default)]
    permission: Option<String>,
}

/// Noms de permission acceptés pour les commandes.
fn perm_from_name(name: &str) -> Option<i64> {
    Some(match name {
        "manage_messages" => perm::MANAGE_MESSAGES,
        "manage_channels" => perm::MANAGE_CHANNELS,
        "manage_roles" => perm::MANAGE_ROLES,
        "kick_members" => perm::KICK_MEMBERS,
        "ban_members" => perm::BAN_MEMBERS,
        "administrator" => perm::ADMINISTRATOR,
        "manage_server" => perm::MANAGE_SERVER,
        "manage_events" => perm::MANAGE_EVENTS,
        "manage_emojis" => perm::MANAGE_EMOJIS,
        "manage_nicknames" => perm::MANAGE_NICKNAMES,
        "view_audit_log" => perm::VIEW_AUDIT_LOG,
        "mention_everyone" => perm::MENTION_EVERYONE,
        _ => return None,
    })
}

fn has_perm(perms: i64, needed: Option<&str>) -> bool {
    match needed.and_then(perm_from_name) {
        None => true,
        Some(p) => perms & perm::ADMINISTRATOR != 0 || perms & p == p,
    }
}

/// Enregistre la liste des commandes d'un bot (globales si `server` vaut None) : remplace la précédente.
async fn save_commands(st: &AppState, bot: i64, server: Option<i64>, list: Vec<CommandIn>) -> ApiResult<()> {
    if list.len() > 50 {
        return Err(AppError::bad_request("50 commandes au maximum"));
    }
    let mut tx = st.db.begin().await?;
    sqlx::query("DELETE FROM bot_commands WHERE bot_id = $1 AND server_id IS NOT DISTINCT FROM $2").bind(bot).bind(server).execute(&mut *tx).await?;
    for c in list {
        let kind = match c.kind.as_deref().unwrap_or("slash") {
            k @ ("slash" | "message" | "user") => k,
            k => return Err(AppError::bad_request(format!("Type de commande inconnu : {k} (slash, message ou user)"))),
        };
        let name = if kind == "slash" {
            let n = c.name.trim().trim_start_matches('/').to_lowercase();
            if n.is_empty() || n.chars().count() > 32 || !n.chars().all(|x| x.is_alphanumeric() || x == '-' || x == '_') {
                return Err(AppError::bad_request(format!("Nom de commande invalide : {n}")));
            }
            n
        } else {
            // Commande de menu : un libellé lisible (« Traduire », « Signaler au staff »).
            let n = c.name.split_whitespace().collect::<Vec<_>>().join(" ");
            if n.is_empty() || n.chars().count() > 32 || n.chars().any(|x| x.is_control()) {
                return Err(AppError::bad_request(format!("Nom de commande invalide : {n}")));
            }
            n
        };
        let permission = match c.permission.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
            Some(p) if perm_from_name(p).is_some() => Some(p.to_string()),
            Some(p) => return Err(AppError::bad_request(format!("Permission inconnue : {p}"))),
            None => None,
        };
        let mut options = Vec::new();
        if kind == "slash" {
            for o in c.options.iter().take(10) {
                let on = o["name"].as_str().unwrap_or("").trim().to_lowercase();
                if on.is_empty() || on.len() > 32 {
                    continue;
                }
                let ty = match o["type"].as_str() {
                    Some(t @ ("string" | "number" | "user" | "channel" | "role" | "boolean")) => t,
                    _ => "string",
                };
                let choices: Vec<Value> = o["choices"].as_array().into_iter().flatten().take(25).filter_map(|c| c.as_str().map(|s| json!(s.chars().take(80).collect::<String>()))).collect();
                options.push(json!({"name": on, "description": o["description"].as_str().unwrap_or("").chars().take(100).collect::<String>(),
                                    "type": ty, "required": o["required"].as_bool().unwrap_or(false), "choices": choices}));
            }
        }
        sqlx::query(
            "INSERT INTO bot_commands (bot_id, server_id, kind, name, description, options, permission) VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (bot_id, kind, name, coalesce(server_id, 0)) DO NOTHING",
        )
        .bind(bot)
        .bind(server)
        .bind(kind)
        .bind(&name)
        .bind(c.description.trim().chars().take(100).collect::<String>())
        .bind(Value::Array(options))
        .bind(permission)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

async fn list_commands(st: &AppState, bot: i64, server: Option<i64>) -> ApiResult<Value> {
    Ok(sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('name', name, 'type', kind, 'description', description, 'options', options, 'permission', permission)
            ORDER BY kind, name), '[]') FROM bot_commands WHERE bot_id = $1 AND server_id IS NOT DISTINCT FROM $2",
    )
    .bind(bot)
    .bind(server)
    .fetch_one(&st.db)
    .await?)
}

/// Commandes globales, déclarées par le bot lui-même : remplace toute la liste.
async fn set_commands(State(st): State<AppState>, u: AuthUser, Json(list): Json<Vec<CommandIn>>) -> ApiResult<Json<Value>> {
    if !is_bot(&st, u.id).await {
        return Err(AppError::forbidden("Réservé aux bots"));
    }
    save_commands(&st, u.id, None, list).await?;
    Ok(Json(list_commands(&st, u.id, None).await?))
}

async fn get_commands(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    Ok(Json(list_commands(&st, u.id, None).await?))
}

/// Commandes propres à un serveur (en plus des globales ; une commande de même nom les remplace sur ce serveur).
async fn set_server_commands(State(st): State<AppState>, u: AuthUser, Path(sid): Path<i64>, Json(list): Json<Vec<CommandIn>>) -> ApiResult<Json<Value>> {
    if !is_bot(&st, u.id).await {
        return Err(AppError::forbidden("Réservé aux bots"));
    }
    servers::member_perms(&st, sid, u.id).await?.ok_or_else(|| AppError::forbidden("Le bot n'est pas sur ce serveur"))?;
    save_commands(&st, u.id, Some(sid), list).await?;
    Ok(Json(list_commands(&st, u.id, Some(sid)).await?))
}

async fn get_server_commands(State(st): State<AppState>, u: AuthUser, Path(sid): Path<i64>) -> ApiResult<Json<Value>> {
    Ok(Json(list_commands(&st, u.id, Some(sid)).await?))
}

/// Commandes utilisables sur un serveur par la personne qui demande : celles de ses bots, globales ou
/// propres au serveur, sans celles qui demandent une permission qu'elle n'a pas.
async fn server_commands(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let perms = servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Accès refusé"))?;
    let rows: Vec<Value> = sqlx::query_scalar(&format!(
        "SELECT DISTINCT ON (c.bot_id, c.kind, c.name) jsonb_build_object('bot', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = c.bot_id),
            'bot_id', c.bot_id, 'name', c.name, 'type', c.kind, 'description', c.description, 'options', c.options, 'permission', c.permission,
            'server_only', c.server_id IS NOT NULL)
         FROM bot_commands c JOIN server_members m ON m.user_id = c.bot_id AND m.server_id = $1
         WHERE c.server_id IS NULL OR c.server_id = $1
         ORDER BY c.bot_id, c.kind, c.name, c.server_id NULLS LAST"
    ))
    .bind(id)
    .fetch_all(&st.db)
    .await?;
    let mut out: Vec<Value> = rows.into_iter().filter(|c| has_perm(perms, c["permission"].as_str())).collect();
    out.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(Json(Value::Array(out)))
}


// ------------------------------------------------------------------ Bots d'un serveur

async fn server_apps(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(x), '[]') FROM ({} WHERE b.bot_id IN (SELECT user_id FROM server_members WHERE server_id = $1)) t(x)",
        bot_sql()
    ))
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct InstallReq {
    bot_id: i64,
}

async fn install_bot(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<InstallReq>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM bot_apps WHERE bot_id = $1 AND (public OR owner_id = $2))")
        .bind(r.bot_id)
        .bind(u.id)
        .fetch_one(&st.db)
        .await?;
    if !ok {
        return Err(AppError::not_found("Bot introuvable ou privé"));
    }
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM server_members m JOIN users x ON x.id = m.user_id WHERE m.server_id = $1 AND x.is_bot")
        .bind(id)
        .fetch_one(&st.db)
        .await?;
    if n >= 25 {
        return Err(AppError::bad_request("25 bots au maximum par serveur"));
    }
    servers::add_member(&st, id, r.bot_id).await?;
    sqlx::query("UPDATE server_members SET accepted_rules = TRUE WHERE server_id = $1 AND user_id = $2").bind(id).bind(r.bot_id).execute(&st.db).await?;
    servers::audit(&st, id, u.id, "bot_add", "user", Some(r.bot_id), json!({})).await;
    forget_subscriptions(Some(id));
    let payload = servers::server_payload(&st, id, r.bot_id).await?;
    st.hub.send_user(r.bot_id, &event("SERVER_CREATE", payload));
    Ok(Json(json!({ "ok": true })))
}

async fn remove_bot(State(st): State<AppState>, u: AuthUser, Path((id, bot)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER | perm::KICK_MEMBERS).await?;
    if !is_bot(&st, bot).await {
        return Err(AppError::bad_request("Ce membre n'est pas un bot"));
    }
    if servers::top_role_position(&st, id, bot).await? >= servers::top_role_position(&st, id, u.id).await? {
        return Err(AppError::forbidden("Ce bot a un rôle supérieur ou égal au vôtre"));
    }
    sqlx::query("DELETE FROM server_members WHERE server_id = $1 AND user_id = $2").bind(id).bind(bot).execute(&st.db).await?;
    sqlx::query("DELETE FROM member_roles WHERE server_id = $1 AND user_id = $2").bind(id).bind(bot).execute(&st.db).await?;
    servers::audit(&st, id, u.id, "bot_remove", "user", Some(bot), json!({})).await;
    forget_subscriptions(Some(id));
    st.hub.send_user(bot, &event("SERVER_DELETE", json!({"server_id": id})));
    servers::broadcast_server(&st, id, event("MEMBER_LEAVE", json!({"server_id": id, "user_id": bot}))).await;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Boutons et menus

/// Vérifie les composants d'un message (auteur bot uniquement).
/// Format : `[{"type":"buttons","buttons":[{"id","label","style","emoji","url","disabled"}]},
///            {"type":"select","id","placeholder","min","max","options":[{"label","value","description","emoji"}]}]`
pub async fn validate_components(st: &AppState, author: i64, c: &Value) -> ApiResult<Value> {
    if !is_bot(st, author).await {
        return Err(AppError::forbidden("Seuls les bots peuvent ajouter des boutons et des menus"));
    }
    let rows = c.as_array().ok_or_else(|| AppError::bad_request("Composants : liste attendue"))?;
    let embeds = rows.iter().filter(|r| r["type"] == "embed").count();
    if rows.len() - embeds > 5 {
        return Err(AppError::bad_request("5 rangées de boutons ou de menus au maximum"));
    }
    if embeds > 3 {
        return Err(AppError::bad_request("3 cartes (embed) au maximum par message"));
    }
    let text = |v: &Value, n: usize| -> String { v.as_str().unwrap_or("").chars().take(n).collect() };
    let mut out = Vec::new();
    for r in rows {
        match r["type"].as_str() {
            Some("buttons") => {
                let mut bs = Vec::new();
                for b in r["buttons"].as_array().into_iter().flatten().take(5) {
                    let style = match b["style"].as_str() {
                        Some(s @ ("primary" | "secondary" | "success" | "danger" | "link")) => s,
                        _ => "secondary",
                    };
                    let url = b["url"].as_str().filter(|u| u.starts_with("https://")).map(|u| u.chars().take(500).collect::<String>());
                    if style == "link" && url.is_none() {
                        return Err(AppError::bad_request("Un bouton lien demande une adresse https://"));
                    }
                    let id = text(&b["id"], 100);
                    if style != "link" && id.is_empty() {
                        return Err(AppError::bad_request("Chaque bouton a besoin d'un id"));
                    }
                    bs.push(json!({"id": id, "label": text(&b["label"], 80), "style": style, "emoji": text(&b["emoji"], 8), "url": url,
                                   "disabled": b["disabled"].as_bool().unwrap_or(false)}));
                }
                out.push(json!({"type": "buttons", "buttons": bs}));
            }
            Some("select") => {
                let opts: Vec<Value> = r["options"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .take(25)
                    .map(|o| json!({"label": text(&o["label"], 100), "value": text(&o["value"], 100), "description": text(&o["description"], 100), "emoji": text(&o["emoji"], 8)}))
                    .collect();
                let id = text(&r["id"], 100);
                if id.is_empty() || opts.is_empty() {
                    return Err(AppError::bad_request("Un menu a besoin d'un id et d'options"));
                }
                let max = r["max"].as_u64().unwrap_or(1).clamp(1, opts.len() as u64);
                out.push(json!({"type": "select", "id": id, "placeholder": text(&r["placeholder"], 100), "min": r["min"].as_u64().unwrap_or(1).min(max),
                                "max": max, "options": opts, "disabled": r["disabled"].as_bool().unwrap_or(false)}));
            }
            Some("embed") => out.push(embed(r)?),
            _ => return Err(AppError::bad_request("Type de composant inconnu (embed, buttons ou select)")),
        }
    }
    Ok(Value::Array(out))
}

/// Carte (embed) : titre, description en Markdown, couleur, champs, image, miniature, auteur et pied.
/// Les images viennent d'une adresse https:// ou d'un fichier envoyé sur Zouplin (/media/…).
fn embed(r: &Value) -> ApiResult<Value> {
    let text = |v: &Value, n: usize| -> String { v.as_str().unwrap_or("").trim().chars().take(n).collect() };
    let link = |v: &Value| -> Option<String> {
        v.as_str().map(str::trim).filter(|u| u.starts_with("https://") || (u.starts_with("/media/") && !u.contains(".."))).map(|u| u.chars().take(500).collect())
    };
    let color = r["color"].as_str().map(str::trim).filter(|c| c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit()));
    let fields: Vec<Value> = r["fields"]
        .as_array()
        .into_iter()
        .flatten()
        .take(25)
        .map(|f| json!({"name": text(&f["name"], 256), "value": text(&f["value"], 1024), "inline": f["inline"].as_bool().unwrap_or(false)}))
        .filter(|f| !f["name"].as_str().unwrap_or("").is_empty() || !f["value"].as_str().unwrap_or("").is_empty())
        .collect();
    let out = json!({
        "type": "embed",
        "title": text(&r["title"], 256),
        "url": link(&r["url"]).filter(|u| u.starts_with("https://")),
        "description": text(&r["description"], 4000),
        "color": color,
        "author": if r["author"].is_object() { json!({"name": text(&r["author"]["name"], 256), "icon": link(&r["author"]["icon"]), "url": link(&r["author"]["url"]).filter(|u| u.starts_with("https://"))}) } else { Value::Null },
        "fields": fields,
        "image": link(&r["image"]),
        "thumbnail": link(&r["thumbnail"]),
        "footer": text(&r["footer"], 200),
        "timestamp": r["timestamp"].as_str().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| t.to_rfc3339()),
    });
    let empty = ["title", "description", "image", "thumbnail", "footer"].iter().all(|k| out[k].is_null() || out[k] == "") && fields.is_empty() && out["author"].is_null();
    if empty {
        return Err(AppError::bad_request("Une carte (embed) a besoin au moins d'un titre, d'une description, d'une image ou de champs"));
    }
    Ok(out)
}

// ------------------------------------------------------------------ Interactions

/// Une interaction en cours (jeton valable 15 minutes, utilisable plusieurs fois).
#[derive(Clone, Copy)]
struct Inter {
    bot: i64,
    channel: i64,
    user: i64,
    /// Message du bot qui portait le bouton ou le menu (pour « update »).
    message: Option<i64>,
    /// Message éphémère qui portait le bouton (pour « update »).
    ephemeral: Option<u64>,
    at: Instant,
}

/// Message éphémère avec composants : visible par une seule personne, gardé 15 minutes en mémoire.
struct Ephemeral {
    bot: i64,
    channel: i64,
    user: i64,
    components: Value,
    at: Instant,
}

/// Fenêtre de saisie envoyée par un bot, en attente de la réponse de la personne.
#[derive(Clone)]
struct PendingModal {
    bot: i64,
    channel: i64,
    user: i64,
    message: Option<i64>,
    ephemeral: Option<u64>,
    custom_id: String,
    fields: Vec<Value>,
    at: Instant,
}

static INTERACTIONS: Lazy<DashMap<String, Inter>> = Lazy::new(DashMap::new);
static EPHEMERALS: Lazy<DashMap<u64, Ephemeral>> = Lazy::new(DashMap::new);
static MODALS: Lazy<DashMap<String, PendingModal>> = Lazy::new(DashMap::new);
static EPH_SEQ: AtomicU64 = AtomicU64::new(1);
const TTL: Duration = Duration::from_secs(900);
/// Messages éphémères et fenêtres gardés en mémoire par bot : au-delà, les plus anciens partent.
const MAX_LIVE: usize = 300;

/// Retire les entrées expirées et, si le bot en a trop, ses plus anciennes.
fn make_room<K: Eq + std::hash::Hash + Clone, V>(map: &DashMap<K, V>, bot: i64, info: impl Fn(&V) -> (i64, Instant)) {
    map.retain(|_, v| info(v).1.elapsed() < TTL);
    let mut mine: Vec<(Instant, K)> = map.iter().filter(|e| info(e.value()).0 == bot).map(|e| (info(e.value()).1, e.key().clone())).collect();
    if mine.len() >= MAX_LIVE {
        mine.sort_by_key(|x| x.0);
        for (_, k) in mine.drain(..MAX_LIVE / 10) {
            map.remove(&k);
        }
    }
}

fn new_token(bot: i64, channel: i64, user: i64, message: Option<i64>, ephemeral: Option<u64>) -> String {
    INTERACTIONS.retain(|_, v| v.at.elapsed() < TTL);
    let t = Uuid::new_v4().simple().to_string();
    INTERACTIONS.insert(t.clone(), Inter { bot, channel, user, message, ephemeral, at: Instant::now() });
    t
}

/// Compteur quotidien d'un bot (commandes, clics, erreurs…), affiché dans « Mes bots ».
fn stat(st: &AppState, bot: i64, col: &'static str) {
    let db = st.db.clone();
    tokio::spawn(async move {
        let _ = sqlx::query(&format!(
            "INSERT INTO bot_stats (bot_id, {col}) VALUES ($1, 1) ON CONFLICT (bot_id, day) DO UPDATE SET {col} = bot_stats.{col} + 1"
        ))
        .bind(bot)
        .execute(&db)
        .await;
    });
}

/// Secret de signature des interactions et des événements d'un bot (dérivé de la clé du serveur).
fn interaction_secret(st: &AppState, bot: i64) -> String {
    crate::security::crypto::sha256_hex(&format!("velox-interactions:{}:{bot}", hex::encode(&st.cfg.secret_key)))
}

/// POST JSON signé vers l'adresse du bot. Renvoie true si le bot a répondu 2xx.
async fn post_signed(st: &AppState, bot: i64, url: &str, kind: &str, body: String) -> bool {
    let secret = interaction_secret(st, bot);
    let ts = Utc::now().timestamp();
    let Ok((client, u)) = crate::webhooks::safe_client(url).await else { return false };
    client
        .post(u)
        .timeout(Duration::from_secs(10))
        .header("content-type", "application/json")
        .header("x-velox-event", kind)
        .header("x-velox-timestamp", ts.to_string())
        .header("x-velox-signature", crate::webhooks::sign(&secret, ts, &body))
        .body(body)
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

/// Transmet une interaction au bot : passerelle + adresse d'interactions éventuelle.
async fn deliver(st: &AppState, bot: i64, payload: Value) -> bool {
    let online = st.hub.presence_of(bot) != "offline";
    st.hub.send_user(bot, &event("INTERACTION_CREATE", payload.clone()));
    let url: Option<String> = sqlx::query_scalar("SELECT interactions_url FROM bot_apps WHERE bot_id = $1").bind(bot).fetch_optional(&st.db).await.ok().flatten().flatten();
    let delivered = online || url.is_some();
    if let Some(url) = url {
        let st2 = st.clone();
        tokio::spawn(async move {
            if !post_signed(&st2, bot, &url, "interaction", payload.to_string()).await && !online {
                stat(&st2, bot, "undelivered");
            }
        });
    } else if !online {
        stat(st, bot, "undelivered");
    }
    delivered
}

#[derive(Deserialize)]
struct InvokeReq {
    bot_id: i64,
    command: String,
    #[serde(default)]
    options: Value,
    /// slash (par défaut), message ou user
    #[serde(default, rename = "type")]
    kind: Option<String>,
    /// Message (commande « message ») ou membre (commande « user ») visé.
    target_id: Option<i64>,
}

/// Une interaction fait agir un bot à la place de la personne : mêmes conditions que pour écrire
/// un message (exclusion temporaire, règlement accepté, niveau de vérification).
async fn interaction_guard(st: &AppState, ctx: &messaging::ChannelCtx, user_id: i64) -> ApiResult<()> {
    if let Some(sid) = ctx.server_id {
        messaging::server_write_guard(st, sid, user_id).await?;
        crate::features::plus::check_verification(st, sid, user_id).await?;
    }
    Ok(())
}

async fn invoke_command(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<InvokeReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "interaction")?;
    let ctx = messaging::channel_ctx(&st, u.id, id).await?;
    let sid = ctx.server_id.ok_or_else(|| AppError::bad_request("Les commandes de bots s'utilisent dans un serveur"))?;
    if !ctx.can(perm::SEND_MESSAGES) {
        return Err(AppError::forbidden("Vous ne pouvez pas écrire dans ce salon"));
    }
    interaction_guard(&st, &ctx, u.id).await?;
    let kind = r.kind.as_deref().unwrap_or("slash");
    let name = if kind == "slash" { r.command.trim().trim_start_matches('/').to_lowercase() } else { r.command.split_whitespace().collect::<Vec<_>>().join(" ") };
    let cmd: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('name', c.name, 'options', c.options, 'permission', c.permission) FROM bot_commands c
         JOIN server_members m ON m.user_id = c.bot_id AND m.server_id = $1
         WHERE c.bot_id = $2 AND c.kind = $3 AND c.name = $4 AND (c.server_id IS NULL OR c.server_id = $1)
         ORDER BY c.server_id NULLS LAST LIMIT 1",
    )
    .bind(sid)
    .bind(r.bot_id)
    .bind(kind)
    .bind(&name)
    .fetch_optional(&st.db)
    .await?;
    let cmd = cmd.ok_or_else(|| AppError::not_found("Commande inconnue sur ce serveur"))?;
    // Permissions dans ce salon (dérogations comprises), pas seulement au niveau du serveur.
    if !has_perm(ctx.perms, cmd["permission"].as_str()) {
        return Err(AppError::forbidden("Vous n'avez pas la permission d'utiliser cette commande"));
    }
    let target = match kind {
        "message" => {
            let mid = r.target_id.ok_or_else(|| AppError::bad_request("Message visé manquant"))?;
            let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM messages WHERE id = $1 AND channel_id = $2 AND NOT encrypted)").bind(mid).bind(id).fetch_one(&st.db).await?;
            if !ok {
                return Err(AppError::not_found("Message introuvable dans ce salon"));
            }
            messaging::load_message(&st, u.id, mid).await?
        }
        "user" => {
            let uid = r.target_id.ok_or_else(|| AppError::bad_request("Membre visé manquant"))?;
            servers::member_perms(&st, sid, uid).await?.ok_or_else(|| AppError::not_found("Ce membre n'est pas sur le serveur"))?;
            crate::users::public_user(&st, uid).await?
        }
        _ => Value::Null,
    };
    if r.options.to_string().len() > 20_000 {
        return Err(AppError::bad_request("Options de commande trop longues"));
    }
    let token = new_token(r.bot_id, id, u.id, None, None);
    let user = crate::users::public_user(&st, u.id).await?;
    let mut payload = json!({"type": "command", "command_type": kind, "token": token, "server_id": sid, "channel_id": id, "user": user,
                             "command": cmd["name"], "options": if r.options.is_object() { r.options } else { json!({}) }});
    if !target.is_null() {
        payload["target"] = target;
    }
    let delivered = deliver(&st, r.bot_id, payload).await;
    stat(&st, r.bot_id, "commands");
    Ok(Json(json!({ "ok": true, "delivered": delivered, "token": token })))
}

#[derive(Deserialize)]
struct ClickReq {
    custom_id: String,
    #[serde(default)]
    values: Vec<String>,
}

fn has_component(comps: &Value, custom_id: &str) -> bool {
    comps.as_array().is_some_and(|rows| {
        rows.iter().any(|row| row["id"].as_str() == Some(custom_id) || row["buttons"].as_array().is_some_and(|b| b.iter().any(|b| b["id"].as_str() == Some(custom_id))))
    })
}

fn clean_values(values: Vec<String>) -> Vec<String> {
    values.into_iter().take(25).map(|v| v.chars().take(100).collect()).collect()
}

async fn click_component(State(st): State<AppState>, u: AuthUser, Path((id, mid)): Path<(i64, i64)>, Json(r): Json<ClickReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "interaction")?;
    let ctx = messaging::channel_ctx(&st, u.id, id).await?;
    interaction_guard(&st, &ctx, u.id).await?;
    let row: Option<(Option<i64>, Option<Value>)> = sqlx::query_as("SELECT author_id, components FROM messages WHERE id = $1 AND channel_id = $2")
        .bind(mid)
        .bind(id)
        .fetch_optional(&st.db)
        .await?;
    let (author, comps) = row.ok_or_else(|| AppError::not_found("Message introuvable"))?;
    let bot = author.ok_or_else(|| AppError::bad_request("Message sans bot"))?;
    if !comps.as_ref().is_some_and(|c| has_component(c, &r.custom_id)) {
        return Err(AppError::bad_request("Composant introuvable"));
    }
    let token = new_token(bot, id, u.id, Some(mid), None);
    let user = crate::users::public_user(&st, u.id).await?;
    let payload = json!({"type": "component", "token": token, "server_id": ctx.server_id, "channel_id": id, "message_id": mid,
                         "user": user, "custom_id": r.custom_id, "values": clean_values(r.values)});
    let delivered = deliver(&st, bot, payload).await;
    stat(&st, bot, "clicks");
    Ok(Json(json!({ "ok": true, "delivered": delivered })))
}

/// Clic sur un bouton d'un message éphémère (visible par la seule personne).
async fn click_ephemeral(State(st): State<AppState>, u: AuthUser, Path((id, eid)): Path<(i64, u64)>, Json(r): Json<ClickReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "interaction")?;
    let (bot, ok) = {
        let e = EPHEMERALS.get(&eid).ok_or_else(|| AppError::not_found("Message expiré"))?;
        (e.bot, e.user == u.id && e.channel == id && e.at.elapsed() < TTL && has_component(&e.components, &r.custom_id))
    };
    if !ok {
        return Err(AppError::bad_request("Composant introuvable"));
    }
    let ctx = messaging::channel_ctx(&st, u.id, id).await?;
    interaction_guard(&st, &ctx, u.id).await?;
    let token = new_token(bot, id, u.id, None, Some(eid));
    let user = crate::users::public_user(&st, u.id).await?;
    let payload = json!({"type": "component", "token": token, "server_id": ctx.server_id, "channel_id": id, "message_id": null, "ephemeral_id": eid,
                         "user": user, "custom_id": r.custom_id, "values": clean_values(r.values)});
    let delivered = deliver(&st, bot, payload).await;
    stat(&st, bot, "clicks");
    Ok(Json(json!({ "ok": true, "delivered": delivered })))
}

/// Réaction ajoutée ou retirée sur un message d'un bot : le bot reçoit une interaction « reaction ».
pub fn on_reaction(st: &AppState, server_id: Option<i64>, channel: i64, mid: i64, user: i64, emoji: &str, added: bool) {
    let st = st.clone();
    let emoji = emoji.to_string();
    tokio::spawn(async move {
        let author: Option<(i64,)> = sqlx::query_as("SELECT m.author_id FROM messages m JOIN users u ON u.id = m.author_id WHERE m.id = $1 AND u.is_bot")
            .bind(mid)
            .fetch_optional(&st.db)
            .await
            .ok()
            .flatten();
        let Some((bot,)) = author else { return };
        if bot == user {
            return;
        }
        let Ok(u) = crate::users::public_user(&st, user).await else { return };
        let token = new_token(bot, channel, user, Some(mid), None);
        let payload = json!({"type": "reaction", "token": token, "server_id": server_id, "channel_id": channel, "message_id": mid,
                             "user": u, "emoji": emoji, "added": added});
        deliver(&st, bot, payload).await;
        stat(&st, bot, "reactions");
    });
}

/// Fenêtre de saisie : 1 à 5 champs texte.
fn validate_modal(m: &Value) -> ApiResult<(String, String, Vec<Value>)> {
    let text = |v: &Value, n: usize| -> String { v.as_str().unwrap_or("").trim().chars().take(n).collect() };
    let id = text(&m["id"], 100);
    let title = text(&m["title"], 45);
    if id.is_empty() || title.is_empty() {
        return Err(AppError::bad_request("Une fenêtre de saisie a besoin d'un id et d'un titre"));
    }
    let mut fields = Vec::new();
    for f in m["fields"].as_array().into_iter().flatten() {
        let fid = text(&f["id"], 100);
        let label = text(&f["label"], 45);
        if fid.is_empty() || label.is_empty() {
            return Err(AppError::bad_request("Chaque champ a besoin d'un id et d'un libellé"));
        }
        let style = if f["style"].as_str() == Some("paragraph") { "paragraph" } else { "short" };
        let cap = if style == "paragraph" { 4000 } else { 400 };
        let max = f["max_length"].as_u64().unwrap_or(cap).clamp(1, cap);
        let min = f["min_length"].as_u64().unwrap_or(0).min(max);
        fields.push(json!({"id": fid, "label": label, "style": style, "required": f["required"].as_bool().unwrap_or(true),
                           "placeholder": text(&f["placeholder"], 100), "value": text(&f["value"], max as usize), "min_length": min, "max_length": max}));
    }
    if fields.is_empty() || fields.len() > 5 {
        return Err(AppError::bad_request("Une fenêtre de saisie a 1 à 5 champs"));
    }
    Ok((id, title, fields))
}

#[derive(Deserialize)]
struct ModalSubmit {
    #[serde(default)]
    values: serde_json::Map<String, Value>,
}

/// Réponse de la personne à une fenêtre de saisie.
async fn submit_modal(State(st): State<AppState>, u: AuthUser, Path(mtoken): Path<String>, Json(r): Json<ModalSubmit>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "interaction")?;
    MODALS.retain(|_, m| m.at.elapsed() < TTL);
    // La fenêtre n'est consommée qu'une fois les valeurs valides : une erreur laisse la personne corriger.
    let m = MODALS.get(&mtoken).map(|e| e.clone()).ok_or_else(|| AppError::not_found("Fenêtre expirée"))?;
    if m.user != u.id {
        return Err(AppError::forbidden("Cette fenêtre ne vous est pas destinée"));
    }
    let mut values = serde_json::Map::new();
    for f in &m.fields {
        let fid = f["id"].as_str().unwrap_or_default();
        let v: String = r.values.get(fid).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
        let n = v.chars().count() as u64;
        if f["required"].as_bool() == Some(true) && v.is_empty() {
            return Err(AppError::bad_request(format!("Le champ « {} » est obligatoire", f["label"].as_str().unwrap_or(fid))));
        }
        if !v.is_empty() && (n < f["min_length"].as_u64().unwrap_or(0) || n > f["max_length"].as_u64().unwrap_or(4000)) {
            return Err(AppError::bad_request(format!("Longueur invalide pour « {} »", f["label"].as_str().unwrap_or(fid))));
        }
        values.insert(fid.to_string(), json!(v));
    }
    let ctx = messaging::channel_ctx(&st, u.id, m.channel).await?;
    interaction_guard(&st, &ctx, u.id).await?;
    if MODALS.remove(&mtoken).is_none() {
        return Err(AppError::not_found("Fenêtre expirée"));
    }
    let token = new_token(m.bot, m.channel, u.id, m.message, m.ephemeral);
    let user = crate::users::public_user(&st, u.id).await?;
    let payload = json!({"type": "modal", "token": token, "server_id": ctx.server_id, "channel_id": m.channel, "message_id": m.message,
                         "ephemeral_id": m.ephemeral, "user": user, "custom_id": m.custom_id, "values": values});
    let delivered = deliver(&st, m.bot, payload).await;
    stat(&st, m.bot, "modals");
    Ok(Json(json!({ "ok": true, "delivered": delivered })))
}

#[derive(Deserialize)]
struct ReplyReq {
    #[serde(default)]
    content: String,
    #[serde(default)]
    components: Option<Value>,
    /// Visible seulement par la personne qui a utilisé la commande.
    #[serde(default)]
    ephemeral: bool,
    /// Après un clic : modifie le message (ou le message éphémère) qui portait le bouton ou le menu.
    #[serde(default)]
    update: bool,
    /// Mentionne la personne au début de la réponse.
    #[serde(default)]
    mention_user: bool,
    /// Ouvre une fenêtre de saisie chez la personne.
    #[serde(default)]
    modal: Option<Value>,
}

/// Réponse du bot à une interaction (dans les 15 minutes).
async fn reply(State(st): State<AppState>, u: AuthUser, Path(token): Path<String>, Json(r): Json<ReplyReq>) -> ApiResult<Json<Value>> {
    let it = INTERACTIONS.get(&token).map(|v| *v.value()).filter(|v| v.at.elapsed() < TTL).ok_or_else(|| AppError::not_found("Interaction expirée"))?;
    if it.bot != u.id {
        return Err(AppError::forbidden("Cette interaction appartient à un autre bot"));
    }
    let components = match &r.components {
        Some(c) if !c.is_null() => Some(validate_components(&st, u.id, c).await?),
        _ => None,
    };
    if let Some(m) = &r.modal {
        let (custom_id, title, fields) = validate_modal(m)?;
        make_room(&MODALS, u.id, |m| (m.bot, m.at));
        let mtoken = Uuid::new_v4().simple().to_string();
        MODALS.insert(mtoken.clone(), PendingModal {
            bot: u.id, channel: it.channel, user: it.user, message: it.message, ephemeral: it.ephemeral,
            custom_id: custom_id.clone(), fields: fields.clone(), at: Instant::now(),
        });
        st.hub.send_user(it.user, &event("INTERACTION_MODAL", json!({"modal_token": mtoken, "channel_id": it.channel, "bot_id": u.id,
            "modal": {"id": custom_id, "title": title, "fields": fields}})));
        return Ok(Json(json!({ "ok": true })));
    }
    if r.update {
        if let Some(eid) = it.ephemeral {
            let mut e = EPHEMERALS.get_mut(&eid).ok_or_else(|| AppError::not_found("Message expiré"))?;
            if let Some(c) = &components {
                e.components = c.clone();
            }
            e.at = Instant::now();
            let comps = e.components.clone();
            drop(e);
            let content = crate::webhooks::neutralize_tokens(&r.content.chars().take(2000).collect::<String>());
            st.hub.send_user(it.user, &event("INTERACTION_EPHEMERAL", json!({"id": eid, "channel_id": it.channel, "bot_id": u.id, "content": content,
                "components": comps, "update": true})));
            return Ok(Json(json!({ "ok": true, "ephemeral_id": eid })));
        }
        let mid = it.message.ok_or_else(|| AppError::bad_request("« update » ne s'utilise qu'en réponse à un clic, une réaction ou une fenêtre ouverte depuis un message"))?;
        let edit = messaging::EditReq { content: r.content, mentions: vec![], components: if components.is_some() { components } else { r.components } };
        return Ok(Json(messaging::edit_own_message(&st, &u, it.channel, mid, edit).await?));
    }
    if r.ephemeral {
        let content = crate::webhooks::neutralize_tokens(&r.content.chars().take(2000).collect::<String>());
        let eid = EPH_SEQ.fetch_add(1, Ordering::Relaxed);
        make_room(&EPHEMERALS, u.id, |e| (e.bot, e.at));
        let comps = components.clone().unwrap_or(json!([]));
        EPHEMERALS.insert(eid, Ephemeral { bot: u.id, channel: it.channel, user: it.user, components: comps.clone(), at: Instant::now() });
        st.hub.send_user(it.user, &event("INTERACTION_EPHEMERAL", json!({"id": eid, "channel_id": it.channel, "bot_id": u.id, "content": content,
            "components": comps, "message_id": it.message})));
        return Ok(Json(json!({ "ok": true, "ephemeral_id": eid })));
    }
    let ctx = messaging::channel_ctx(&st, u.id, it.channel).await?;
    let user = it.user;
    let content = if r.mention_user && !r.content.contains(&format!("<@{user}>")) { format!("<@{user}> {}", r.content) } else { r.content };
    let msg = messaging::NewMessage {
        content,
        encrypted: false,
        kind: "default".into(),
        reply_to_id: None,
        attachments: vec![],
        mentions: vec![],
        poll_id: None,
        checklist_id: None,
        view_once: None,
        capsule: None,
        sticker_id: None,
        expires_in: None,
        nonce: None,
        components,
    };
    Ok(Json(messaging::create_message(&st, &u, &ctx, msg, true).await?))
}

// ------------------------------------------------------------------ Événements par webhook

/// Événements qu'un bot peut recevoir par POST signé (bots sans connexion permanente).
pub const EVENT_TYPES: [&str; 8] = ["MESSAGE_CREATE", "MESSAGE_UPDATE", "MESSAGE_DELETE", "REACTION_ADD", "REACTION_REMOVE", "MEMBER_JOIN", "MEMBER_LEAVE", "THREAD_CREATE"];

type Subs = Vec<(i64, String, Vec<String>)>;
/// Abonnés aux événements par serveur (bot, adresse, types), mis en cache 30 secondes.
static EVENT_SUBS: Lazy<DashMap<i64, (Instant, Subs)>> = Lazy::new(DashMap::new);

fn author_of(ev: &Value) -> Option<i64> {
    let d = &ev["d"];
    d["author_id"].as_i64().or_else(|| d["user_id"].as_i64()).or_else(|| d["user"]["id"].as_i64())
}

/// Envoie un événement de serveur aux bots abonnés. `audience` : personnes autorisées à le voir (salon privé).
pub fn forward_events(st: &AppState, server_id: i64, audience: Option<&[i64]>, ev: &Value) {
    let t = ev["t"].as_str().unwrap_or("");
    if !EVENT_TYPES.contains(&t) {
        return;
    }
    if let Some(e) = EVENT_SUBS.get(&server_id) {
        if e.0.elapsed() < Duration::from_secs(30) && e.1.is_empty() {
            return;
        }
    }
    let st = st.clone();
    let ev = ev.clone();
    let t = t.to_string();
    let audience = audience.map(|a| a.to_vec());
    tokio::spawn(async move {
        let fresh = EVENT_SUBS.get(&server_id).filter(|e| e.0.elapsed() < Duration::from_secs(30)).map(|e| e.1.clone());
        let subs = match fresh {
            Some(s) => s,
            None => {
                let rows: Subs = sqlx::query_as(
                    "SELECT b.bot_id, b.interactions_url, b.event_types FROM bot_apps b JOIN server_members m ON m.user_id = b.bot_id AND m.server_id = $1
                     WHERE b.interactions_url IS NOT NULL AND cardinality(b.event_types) > 0",
                )
                .bind(server_id)
                .fetch_all(&st.db)
                .await
                .unwrap_or_default();
                EVENT_SUBS.insert(server_id, (Instant::now(), rows.clone()));
                rows
            }
        };
        let author = author_of(&ev);
        for (bot, url, types) in subs {
            if !types.contains(&t) || author == Some(bot) || audience.as_ref().is_some_and(|a| !a.contains(&bot)) {
                continue;
            }
            let body = json!({"type": "event", "event": t, "server_id": server_id, "data": ev["d"]}).to_string();
            let ok = post_signed(&st, bot, &url, &t, body).await;
            stat(&st, bot, if ok { "events_sent" } else { "events_failed" });
        }
    });
}

fn forget_subscriptions(server_id: Option<i64>) {
    match server_id {
        Some(s) => {
            EVENT_SUBS.remove(&s);
        }
        None => EVENT_SUBS.clear(),
    }
}

// ------------------------------------------------------------------ Annuaire, statistiques, badge

#[derive(Deserialize)]
struct DirectoryQuery {
    #[serde(default)]
    q: String,
}

/// Annuaire des bots publics (onglet « Bots » de Découvrir).
async fn directory(State(st): State<AppState>, _u: AuthUser, axum::extract::Query(q): axum::extract::Query<DirectoryQuery>) -> ApiResult<Json<Value>> {
    let q = q.q.trim().chars().take(64).collect::<String>();
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT coalesce(jsonb_agg(x ORDER BY (x->>'verified')::boolean DESC, (x->>'servers')::bigint DESC, x->>'username'), '[]')
         FROM ({} WHERE b.public AND ($1 = '' OR u.username ILIKE '%' || $1 || '%' OR b.description ILIKE '%' || $1 || '%') LIMIT 60) t(x)",
        bot_sql()
    ))
    .bind(&q)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

/// Statistiques des 30 derniers jours d'un bot (propriétaire seulement).
async fn bot_stats(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    require_my_bot(&st, u.id, id).await?;
    let days: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(to_jsonb(s) - 'bot_id' ORDER BY s.day), '[]') FROM bot_stats s WHERE s.bot_id = $1 AND s.day > current_date - 30",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    let servers: i64 = sqlx::query_scalar("SELECT count(*) FROM server_members WHERE user_id = $1").bind(id).fetch_one(&st.db).await?;
    let members: i64 = sqlx::query_scalar(
        "SELECT count(DISTINCT m.user_id) FROM server_members m WHERE m.server_id IN (SELECT server_id FROM server_members WHERE user_id = $1) AND m.user_id <> $1",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    let mut totals = serde_json::Map::new();
    for k in ["commands", "clicks", "modals", "reactions", "undelivered", "events_sent", "events_failed"] {
        let n: i64 = days.as_array().into_iter().flatten().map(|d| d[k].as_i64().unwrap_or(0)).sum();
        totals.insert(k.into(), json!(n));
    }
    Ok(Json(json!({ "servers": servers, "members": members, "online": st.hub.presence_of(id) != "offline", "days": days, "totals": totals })))
}

#[derive(Deserialize)]
struct VerifyReq {
    verified: bool,
}

/// Badge « Bot vérifié » : donné par l'équipe Zouplin après relecture.
async fn set_verified(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<VerifyReq>) -> ApiResult<Json<Value>> {
    if !u.is_owner() {
        return Err(AppError::forbidden("Réservé à l'équipe Zouplin"));
    }
    let n = sqlx::query("UPDATE bot_apps SET verified = $2 WHERE bot_id = $1").bind(id).bind(r.verified).execute(&st.db).await?.rows_affected();
    if n == 0 {
        return Err(AppError::not_found("Bot introuvable"));
    }
    crate::users::broadcast_user_update(&st, id).await;
    Ok(Json(json!({ "ok": true, "verified": r.verified })))
}
