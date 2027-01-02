//! Panneau Minecraft : relie le serveur Minecraft d'une communauté à son serveur Zouplin.
//!
//! Le plugin (apps/minecraft) ouvre lui-même une connexion vers Zouplin (`link.rs`) : aucun port à ouvrir,
//! aucun mot de passe à donner. L'état du jeu reste en mémoire ; la base garde les réglages, 30 jours de
//! statistiques et la carte. La console n'est jamais enregistrée, et ses adresses IP sont masquées.

pub mod host;
pub mod link;

use axum::{
    extract::{Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::event,
    servers::{self, perm},
    state::AppState,
    webhooks,
};
use link::live;

/// Dernière version du plugin, proposée au téléchargement (apps/web/public/minecraft/zouplin.jar).
pub const PLUGIN_VERSION: &str = "1.0.0";
const EVENTS: [&str; 4] = ["chat", "join", "death", "advancement"];

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/minecraft/ws", get(link::ws_handler))
        .route("/minecraft/heads/{mc}/{uuid}", get(head))
        .route("/servers/{id}/minecraft", get(panel).delete(unlink))
        .route("/servers/{id}/minecraft/code", post(pair_code))
        .route("/servers/{id}/minecraft/channel", post(restore_channel))
        .route("/servers/{id}/minecraft/settings", get(get_settings).put(set_settings))
        .route("/servers/{id}/minecraft/host", put(host::save).delete(host::remove))
        .route("/servers/{id}/minecraft/host/test", post(host::test))
        .route("/servers/{id}/minecraft/power", post(power))
        .route("/servers/{id}/minecraft/known", get(known))
        .route("/servers/{id}/minecraft/lists/{list}", get(lists))
        .route("/servers/{id}/minecraft/players/{uuid}/inventory", get(inventory))
        .route("/servers/{id}/minecraft/action", post(action))
        .route("/servers/{id}/minecraft/console", get(console).post(command))
        .route("/servers/{id}/minecraft/stats", get(stats))
        .route("/servers/{id}/minecraft/tiles", get(tiles))
        .route("/servers/{id}/minecraft/tiles/{world}/{x}/{z}", get(tile))
        .route("/me/minecraft", get(my_accounts).post(link_account))
        .route("/me/minecraft/{mc}", axum::routing::patch(update_account).delete(remove_account))
}

// ------------------------------------------------------------------ Droits

#[derive(sqlx::FromRow, Clone)]
pub struct Mc {
    pub id: i64,
    pub server_id: i64,
    pub channel_id: Option<i64>,
    pub linked_at: DateTime<Utc>,
    pub software: String,
    pub plugin_version: String,
    pub address: String,
    pub last_seen: Option<DateTime<Utc>>,
    pub view_role: i64,
    pub players_role: i64,
    pub console_role: i64,
    pub chat_channel: Option<i64>,
    pub chat_events: Vec<String>,
    pub alert_channel: Option<i64>,
    pub alert_down: bool,
    pub alert_slow: bool,
    pub alert_players: i32,
    pub is_down: bool,
    pub player_role: Option<i64>,
    pub host_kind: String,
    pub host_url: String,
    pub host_server: String,
    pub host_key: Option<String>,
}

pub async fn by_server(st: &AppState, sid: i64) -> ApiResult<Option<Mc>> {
    Ok(sqlx::query_as("SELECT * FROM mc_servers WHERE server_id = $1").bind(sid).fetch_optional(&st.db).await?)
}

pub async fn by_id(st: &AppState, id: i64) -> ApiResult<Option<Mc>> {
    Ok(sqlx::query_as("SELECT * FROM mc_servers WHERE id = $1").bind(id).fetch_optional(&st.db).await?)
}

pub struct Rights {
    pub view: bool,
    pub players: bool,
    pub console: bool,
    /// Relier, régler le chat et les alertes.
    pub manage: bool,
    pub owner: bool,
}

/// Ce que cette personne peut faire. Une personne en quarantaine ou qui ne voit pas le salon n'a rien.
async fn rights(st: &AppState, mc: &Mc, uid: i64) -> ApiResult<Rights> {
    let p = servers::member_perms(st, mc.server_id, uid).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    let (owner, roles): (i64, Vec<i64>) = sqlx::query_as(
        "SELECT s.owner_id, ARRAY(SELECT role_id FROM member_roles WHERE server_id = s.id AND user_id = $2) FROM servers s WHERE s.id = $1",
    )
    .bind(mc.server_id)
    .bind(uid)
    .fetch_one(&st.db)
    .await?;
    let owner = owner == uid;
    let seen = match mc.channel_id {
        Some(c) => servers::channel_perms(st, mc.server_id, c, uid).await? & perm::VIEW_CHANNELS != 0,
        None => true,
    } && p & perm::VIEW_CHANNELS != 0;
    let has = |r: i64| r != 0 && roles.contains(&r);
    let admin = p & perm::ADMINISTRATOR != 0;
    let console = owner || (seen && has(mc.console_role));
    let players = owner || (seen && (admin || has(mc.players_role)));
    Ok(Rights { view: owner || (seen && (mc.view_role == 0 || admin || has(mc.view_role) || players || console)), players, console, manage: owner || p & perm::MANAGE_SERVER != 0, owner })
}

async fn open(st: &AppState, sid: i64, uid: i64) -> ApiResult<(Mc, Rights)> {
    servers::member_perms(st, sid, uid).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    let mc = by_server(st, sid).await?.ok_or_else(|| AppError::not_found("Aucun serveur Minecraft relié"))?;
    let r = rights(st, &mc, uid).await?;
    Ok((mc, r))
}

async fn viewer(st: &AppState, sid: i64, uid: i64) -> ApiResult<(Mc, Rights)> {
    let (mc, r) = open(st, sid, uid).await?;
    if r.view { Ok((mc, r)) } else { Err(AppError::forbidden("Ce panneau est réservé à un rôle")) }
}

async fn player_manager(st: &AppState, sid: i64, uid: i64) -> ApiResult<Mc> {
    let (mc, r) = open(st, sid, uid).await?;
    if r.players { Ok(mc) } else { Err(AppError::forbidden("Il faut le droit de gérer les joueurs")) }
}

async fn console_user(st: &AppState, sid: i64, uid: i64) -> ApiResult<Mc> {
    let (mc, r) = open(st, sid, uid).await?;
    if r.console { Ok(mc) } else { Err(AppError::forbidden("La console est réservée à la personne propriétaire ou au rôle qu'elle a choisi")) }
}

pub(crate) async fn owner_only(st: &AppState, sid: i64, uid: i64) -> ApiResult<Mc> {
    let (mc, r) = open(st, sid, uid).await?;
    if r.owner { Ok(mc) } else { Err(AppError::forbidden("Seule la personne propriétaire du serveur peut le faire")) }
}

// ------------------------------------------------------------------ Liaison

async fn pair_code(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    if by_server(&st, id).await?.is_some() {
        return Err(AppError::conflict("Un serveur Minecraft est déjà relié : coupez d'abord le lien"));
    }
    Ok(Json(json!({ "code": link::new_pairing(id, u.id), "expires_in": link::CODE_SECS, "version": PLUGIN_VERSION })))
}

/// Le plugin a donné un bon code : on crée le lien et le salon du panneau. Renvoie le jeton, montré une seule fois au plugin.
pub(crate) async fn create_link(st: &AppState, sid: i64, uid: i64, software: &str, version: &str) -> ApiResult<(Mc, String)> {
    // Dix minutes ont pu passer : la personne doit toujours gérer ce serveur.
    servers::require_perm(st, sid, uid, perm::MANAGE_SERVER).await?;
    let token = crate::security::crypto::random_token(32);
    let id: Option<i64> = sqlx::query_scalar(
        "INSERT INTO mc_servers (server_id, token_hash, linked_by, software, plugin_version, last_seen) VALUES ($1, $2, $3, $4, $5, now()) ON CONFLICT DO NOTHING RETURNING id",
    )
    .bind(sid)
    .bind(crate::security::crypto::sha256_hex(&token))
    .bind(uid)
    .bind(software)
    .bind(version)
    .fetch_optional(&st.db)
    .await?;
    let id = id.ok_or_else(|| AppError::conflict("Un serveur Minecraft est déjà relié"))?;
    panel_channel(st, sid, id).await?;
    servers::audit(st, sid, uid, "mc_link", "server", Some(sid), json!({ "software": software })).await;
    let mc = by_id(st, id).await?.ok_or_else(AppError::internal)?;
    Ok((mc, token))
}

async fn panel_channel(st: &AppState, sid: i64, mc_id: i64) -> ApiResult<i64> {
    let existing: Option<i64> = sqlx::query_scalar("SELECT id FROM channels WHERE server_id = $1 AND kind = 'minecraft' ORDER BY id LIMIT 1").bind(sid).fetch_optional(&st.db).await?;
    let cid = match existing {
        Some(c) => c,
        None => new_channel(st, sid, "minecraft", "minecraft").await?,
    };
    sqlx::query("UPDATE mc_servers SET channel_id = $2 WHERE id = $1").bind(mc_id).bind(cid).execute(&st.db).await?;
    servers::broadcast_server(st, sid, event("SERVER_UPDATE", json!({ "server_id": sid }))).await;
    Ok(cid)
}

/// Salon créé par le panneau, dans la catégorie du premier salon texte.
async fn new_channel(st: &AppState, sid: i64, kind: &str, name: &str) -> ApiResult<i64> {
    servers::check_channel_room(st, sid).await?;
    Ok(sqlx::query_scalar(
        "INSERT INTO channels (server_id, category_id, kind, name, position)
         VALUES ($1, (SELECT category_id FROM channels WHERE server_id = $1 AND kind = 'text' AND NOT is_ticket ORDER BY position, id LIMIT 1), $2, $3, 99) RETURNING id",
    )
    .bind(sid)
    .bind(kind)
    .bind(name)
    .fetch_one(&st.db)
    .await?)
}

async fn restore_channel(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER | perm::MANAGE_CHANNELS).await?;
    let (mc, _) = open(&st, id, u.id).await?;
    Ok(Json(json!({ "channel_id": panel_channel(&st, id, mc.id).await? })))
}

async fn unlink(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let (mc, _) = open(&st, id, u.id).await?;
    sqlx::query("DELETE FROM mc_servers WHERE id = $1").bind(mc.id).execute(&st.db).await?;
    sqlx::query("DELETE FROM channels WHERE server_id = $1 AND kind = 'minecraft'").bind(id).execute(&st.db).await?;
    link::drop_link(mc.id, "Le lien avec Zouplin a été coupé");
    servers::audit(&st, id, u.id, "mc_unlink", "server", Some(id), json!({})).await;
    servers::broadcast_server(&st, id, event("SERVER_UPDATE", json!({ "server_id": id }))).await;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Panneau

/// État du panneau. Sans lien : `linked: false`, et si la personne peut en créer un.
async fn panel(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let Some(mc) = by_server(&st, id).await? else {
        let p = servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
        return Ok(Json(json!({ "linked": false, "rights": { "manage": p & perm::MANAGE_SERVER != 0 }, "version": PLUGIN_VERSION })));
    };
    let (mc, r) = viewer(&st, mc.server_id, u.id).await?;
    let l = live(mc.id);
    let accounts: Vec<(String, bool, Value)> = sqlx::query_as(
        "SELECT a.uuid, a.hide_map, jsonb_build_object('id', u.id, 'name', COALESCE(NULLIF(u.display_name, ''), u.username))
           FROM mc_accounts a JOIN users u ON u.id = a.user_id JOIN server_members m ON m.server_id = $2 AND m.user_id = u.id WHERE a.mc_id = $1",
    )
    .bind(mc.id)
    .bind(id)
    .fetch_all(&st.db)
    .await?;
    let mut state = l.as_ref().map(|l| l.state()).unwrap_or(Value::Null);
    if let Some(list) = state["players"].as_array_mut() {
        for p in list {
            if let Some(a) = accounts.iter().find(|a| Some(a.0.as_str()) == p["uuid"].as_str()) {
                p["user"] = a.2.clone();
                if a.1 {
                    p["x"] = Value::Null;
                    p["z"] = Value::Null;
                }
            }
        }
    }
    let day: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('at', at, 'players', players, 'online', online) ORDER BY at), '[]') FROM mc_samples WHERE mc_id = $1 AND at > now() - interval '24 hours'",
    )
    .bind(mc.id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({
        "linked": true, "mc_id": mc.id, "online": l.is_some(), "state": state, "day": day,
        "software": mc.software, "plugin_version": mc.plugin_version, "version": PLUGIN_VERSION,
        "address": mc.address, "last_seen": mc.last_seen, "linked_at": mc.linked_at, "channel_id": mc.channel_id, "chat_channel": mc.chat_channel,
        "can_start": mc.host_key.is_some() && r.console, "team_warned": mc.is_down && mc.alert_down && mc.alert_channel.is_some(),
        "rights": { "view": r.view, "players": r.players, "console": r.console, "manage": r.manage, "owner": r.owner },
    })))
}

async fn known(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (mc, _) = viewer(&st, id, u.id).await?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(p), '[]') FROM (SELECT uuid, name, last_seen FROM mc_players WHERE mc_id = $1 ORDER BY last_seen DESC LIMIT 300) p",
    )
    .bind(mc.id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

/// Liste blanche ou personnes bannies, demandées au serveur Minecraft.
async fn lists(State(st): State<AppState>, u: AuthUser, Path((id, list)): Path<(i64, String)>) -> ApiResult<Json<Value>> {
    let mc = player_manager(&st, id, u.id).await?;
    if !matches!(list.as_str(), "whitelist" | "bans") {
        return Err(AppError::not_found("Liste inconnue"));
    }
    Ok(Json(link::names(&link::ask(mc.id, json!({ "kind": list })).await?)))
}

async fn inventory(State(st): State<AppState>, u: AuthUser, Path((id, uuid)): Path<(i64, String)>) -> ApiResult<Json<Value>> {
    let mc = player_manager(&st, id, u.id).await?;
    let uuid = link::clean_uuid(&uuid).ok_or_else(|| AppError::bad_request("Joueur inconnu"))?;
    let v = link::items(&link::ask(mc.id, json!({ "kind": "inventory", "uuid": uuid })).await?);
    servers::audit(&st, id, u.id, "mc_inventory", "server", Some(id), json!({ "name": player_name(&st, mc.id, &uuid).await })).await;
    Ok(Json(v))
}

async fn player_name(st: &AppState, mc: i64, uuid: &str) -> Option<String> {
    sqlx::query_scalar("SELECT name FROM mc_players WHERE mc_id = $1 AND uuid = $2").bind(mc).bind(uuid).fetch_optional(&st.db).await.ok().flatten()
}

#[derive(Deserialize)]
struct Action {
    kind: String,
    name: String,
    #[serde(default)]
    text: String,
}

async fn action(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Action>) -> ApiResult<Json<Value>> {
    let mc = player_manager(&st, id, u.id).await?;
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    if !matches!(r.kind.as_str(), "kick" | "ban" | "unban" | "message" | "whitelist_add" | "whitelist_remove" | "whitelist_on" | "whitelist_off") {
        return Err(AppError::bad_request("Action inconnue"));
    }
    let toggles = matches!(r.kind.as_str(), "whitelist_on" | "whitelist_off");
    let name = if toggles { String::new() } else { link::clean_name(&r.name).ok_or_else(|| AppError::bad_request("Pseudo Minecraft invalide"))? };
    let text = link::line(&r.text, 200);
    if r.kind == "message" && text.is_empty() {
        return Err(AppError::bad_request("Écrivez un message"));
    }
    link::ask(mc.id, json!({ "kind": r.kind, "name": name, "text": text, "by": u.username })).await?;
    servers::audit(&st, id, u.id, &format!("mc_{}", r.kind), "server", Some(id), json!({ "name": name, "text": if r.kind == "message" { "" } else { &text } })).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct Power {
    action: String,
}

/// Démarrer passe par l'hébergeur ; arrêter et redémarrer par lui s'il est réglé, sinon par le plugin.
async fn power(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Power>) -> ApiResult<Json<Value>> {
    let mc = console_user(&st, id, u.id).await?;
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    if !matches!(r.action.as_str(), "start" | "stop" | "restart") {
        return Err(AppError::bad_request("Action inconnue"));
    }
    if mc.host_key.is_some() {
        host::signal(&st, &mc, &r.action).await?;
    } else if r.action == "start" {
        return Err(AppError::bad_request("Ajoutez la clé de votre hébergeur pour démarrer un serveur éteint"));
    } else {
        link::ask(mc.id, json!({ "kind": r.action })).await?;
    }
    servers::audit(&st, id, u.id, "mc_power", "server", Some(id), json!({ "action": r.action })).await;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Console

#[derive(Deserialize)]
struct After {
    #[serde(default)]
    after: u64,
}

async fn console(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Query(q): Query<After>) -> ApiResult<Json<Value>> {
    let mc = console_user(&st, id, u.id).await?;
    let Some(l) = live(mc.id) else { return Ok(Json(json!({ "online": false, "lines": [] }))) };
    Ok(Json(json!({ "online": true, "blocked": !l.console, "lines": l.log_after(q.after) })))
}

#[derive(Deserialize)]
struct Command {
    command: String,
}

async fn command(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<Command>) -> ApiResult<Json<Value>> {
    let mc = console_user(&st, id, u.id).await?;
    st.actions.check(&st.db, u.id, "mc_command")?;
    let cmd = link::line(r.command.trim().trim_start_matches('/'), 1000);
    if cmd.is_empty() {
        return Err(AppError::bad_request("Écrivez une commande"));
    }
    let l = live(mc.id).ok_or_else(link::offline)?;
    if !l.console {
        return Err(AppError::forbidden("La console est bloquée dans les réglages du plugin"));
    }
    // Notée avant d'être envoyée : une commande qui coupe le serveur laisse quand même une trace.
    servers::audit(&st, id, u.id, "mc_command", "server", Some(id), json!({ "command": cmd.chars().take(200).collect::<String>() })).await;
    l.log("ZOUPLIN", &format!("{} : {cmd}", u.username));
    link::ask(mc.id, json!({ "kind": "command", "command": cmd })).await?;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Statistiques et carte

#[derive(Deserialize)]
struct Period {
    days: Option<i32>,
}

async fn stats(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Query(q): Query<Period>) -> ApiResult<Json<Value>> {
    let (mc, _) = viewer(&st, id, u.id).await?;
    let days = q.days.unwrap_or(30).clamp(1, 30);
    let v: Value = sqlx::query_scalar(
        "WITH s AS (SELECT * FROM mc_samples WHERE mc_id = $1 AND at > now() - make_interval(days => $2)),
              p AS (SELECT * FROM mc_playtime WHERE mc_id = $1 AND day > (now() AT TIME ZONE 'Europe/Paris')::date - $2)
         SELECT jsonb_build_object(
            'people', (SELECT count(DISTINCT uuid) FROM p),
            'seconds', (SELECT coalesce(sum(seconds), 0) FROM p),
            'peak', (SELECT jsonb_build_object('players', players, 'at', at) FROM s WHERE players > 0 ORDER BY players DESC, at DESC LIMIT 1),
            'uptime', (SELECT round(100.0 * count(*) FILTER (WHERE online) / NULLIF(count(*), 0), 1) FROM s),
            'days', (SELECT coalesce(jsonb_agg(jsonb_build_object('day', d, 'players', m) ORDER BY d), '[]')
                     FROM (SELECT (at AT TIME ZONE 'Europe/Paris')::date AS d, max(players) AS m FROM s GROUP BY 1) x),
            'top', (SELECT coalesce(jsonb_agg(x), '[]') FROM (SELECT p.uuid, pl.name, sum(p.seconds) AS seconds FROM p JOIN mc_players pl ON pl.mc_id = $1 AND pl.uuid = p.uuid
                     GROUP BY p.uuid, pl.name ORDER BY 3 DESC LIMIT 10) x),
            'tps', (SELECT coalesce(jsonb_agg(jsonb_build_object('at', at, 'tps', tps, 'players', players) ORDER BY at), '[]') FROM mc_samples
                     WHERE mc_id = $1 AND at > now() - interval '24 hours' AND tps IS NOT NULL))",
    )
    .bind(mc.id)
    .bind(days)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

async fn tiles(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (mc, _) = viewer(&st, id, u.id).await?;
    let v: Value = sqlx::query_scalar("SELECT coalesce(jsonb_agg(jsonb_build_array(world, x, z, extract(epoch FROM at)::bigint)), '[]') FROM mc_tiles WHERE mc_id = $1").bind(mc.id).fetch_one(&st.db).await?;
    Ok(Json(v))
}

fn png(data: Vec<u8>, cache: &'static str) -> Response {
    ([(header::CONTENT_TYPE, "image/png"), (header::CACHE_CONTROL, cache), (header::X_CONTENT_TYPE_OPTIONS, "nosniff")], data).into_response()
}

async fn tile(State(st): State<AppState>, u: AuthUser, Path((id, world, x, z)): Path<(i64, String, i32, i32)>) -> ApiResult<Response> {
    let (mc, _) = viewer(&st, id, u.id).await?;
    let data: Option<Vec<u8>> =
        sqlx::query_scalar("SELECT png FROM mc_tiles WHERE mc_id = $1 AND world = $2 AND x = $3 AND z = $4").bind(mc.id).bind(world).bind(x).bind(z).fetch_optional(&st.db).await?;
    Ok(png(data.ok_or_else(|| AppError::not_found("Zone pas encore dessinée"))?, "private, no-store"))
}

/// Tête d'un joueur, découpée dans son skin : gardée ici pour que personne n'ait à demander l'image à un autre site.
async fn head(State(st): State<AppState>, Path((mc, uuid)): Path<(i64, String)>) -> ApiResult<Response> {
    let data: Option<Option<Vec<u8>>> = sqlx::query_scalar("SELECT head FROM mc_players WHERE mc_id = $1 AND uuid = $2").bind(mc).bind(uuid.to_lowercase()).fetch_optional(&st.db).await?;
    Ok(png(data.flatten().ok_or_else(|| AppError::not_found("Pas de tête"))?, "public, max-age=3600"))
}

// ------------------------------------------------------------------ Réglages

async fn get_settings(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (mc, r) = open(&st, id, u.id).await?;
    if !r.manage {
        return Err(AppError::forbidden("Permission insuffisante"));
    }
    Ok(Json(json!({
        "address": mc.address, "view_role": mc.view_role, "players_role": mc.players_role, "console_role": mc.console_role,
        "chat_channel": mc.chat_channel, "chat_events": mc.chat_events, "alert_channel": mc.alert_channel,
        "alert_down": mc.alert_down, "alert_slow": mc.alert_slow, "alert_players": mc.alert_players,
        "online": live(mc.id).is_some(), "software": mc.software, "plugin_version": mc.plugin_version, "version": PLUGIN_VERSION, "linked_at": mc.linked_at,
        "channel_id": mc.channel_id, "owner": r.owner,
        // La clé n'est jamais renvoyée, seulement le fait qu'elle existe.
        "host": { "kind": mc.host_kind, "url": mc.host_url, "server": mc.host_server, "has_key": mc.host_key.is_some() },
    })))
}

#[derive(Deserialize)]
struct SettingsReq {
    address: String,
    view_role: i64,
    players_role: i64,
    console_role: i64,
    chat_channel: Option<i64>,
    /// Créer le salon « chat-minecraft » et le relier.
    #[serde(default)]
    new_chat: bool,
    chat_events: Vec<String>,
    alert_channel: Option<i64>,
    alert_down: bool,
    alert_slow: bool,
    alert_players: i32,
}

async fn set_settings(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<SettingsReq>) -> ApiResult<Json<Value>> {
    let (mc, me) = open(&st, id, u.id).await?;
    if !me.manage {
        return Err(AppError::forbidden("Permission insuffisante"));
    }
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    // Donner la console ou la gestion des joueurs, c'est donner un pouvoir sur le serveur Minecraft.
    if r.console_role != mc.console_role && !me.owner {
        return Err(AppError::forbidden("Seule la personne propriétaire choisit qui utilise la console"));
    }
    let admin = servers::member_perms(&st, id, u.id).await?.unwrap_or(0) & perm::ADMINISTRATOR != 0;
    if r.players_role != mc.players_role && !me.owner && !admin {
        return Err(AppError::forbidden("Seule l'administration choisit qui gère les joueurs"));
    }
    for (new, old, sensitive) in [(r.view_role, mc.view_role, false), (r.players_role, mc.players_role, true), (r.console_role, mc.console_role, true)] {
        if new == old || new == 0 {
            continue;
        }
        let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM roles WHERE id = $1 AND server_id = $2 AND NOT (is_default AND $3))").bind(new).bind(id).bind(sensitive).fetch_one(&st.db).await?;
        if !ok {
            return Err(AppError::bad_request("Rôle invalide"));
        }
    }
    for (new, old) in [(r.chat_channel, mc.chat_channel), (r.alert_channel, mc.alert_channel)] {
        if let Some(c) = new.filter(|_| new != old) {
            webhooks::check_channel(&st, id, c, u.id).await?;
        }
    }
    let address = link::line(&r.address, 100);
    if !address.chars().all(|c| c.is_ascii_alphanumeric() || ".-:_[]".contains(c)) {
        return Err(AppError::bad_request("Adresse du serveur invalide"));
    }
    let mut chat = r.chat_channel;
    if r.new_chat {
        servers::require_perm(&st, id, u.id, perm::MANAGE_CHANNELS).await?;
        chat = Some(new_channel(&st, id, "text", "chat-minecraft").await?);
        servers::broadcast_server(&st, id, event("SERVER_UPDATE", json!({ "server_id": id }))).await;
    }
    let events: Vec<&str> = EVENTS.into_iter().filter(|e| r.chat_events.iter().any(|x| x == e)).collect();
    sqlx::query(
        "UPDATE mc_servers SET address = $2, view_role = $3, players_role = $4, console_role = $5, chat_channel = $6, chat_events = $7, alert_channel = $8,
            alert_down = $9, alert_slow = $10, alert_players = $11 WHERE id = $1",
    )
    .bind(mc.id)
    .bind(address)
    .bind(r.view_role)
    .bind(r.players_role)
    .bind(r.console_role)
    .bind(chat)
    .bind(events)
    .bind(r.alert_channel)
    .bind(r.alert_down)
    .bind(r.alert_slow)
    .bind(r.alert_players.clamp(0, 1000))
    .execute(&st.db)
    .await?;
    servers::audit(&st, id, u.id, "mc_settings", "server", Some(id), json!({ "view_role": r.view_role, "players_role": r.players_role, "console_role": r.console_role })).await;
    Ok(Json(json!({ "ok": true, "chat_channel": chat })))
}

// ------------------------------------------------------------------ Comptes

async fn my_accounts(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('mc_id', a.mc_id, 'server_id', s.id, 'server', s.name, 'uuid', a.uuid, 'name', a.name,
            'show_profile', a.show_profile, 'use_name', a.use_name, 'hide_map', a.hide_map) ORDER BY a.linked_at), '[]')
           FROM mc_accounts a JOIN mc_servers m ON m.id = a.mc_id JOIN servers s ON s.id = m.server_id WHERE a.user_id = $1",
    )
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct LinkReq {
    code: String,
}

async fn link_account(State(st): State<AppState>, u: AuthUser, Json(r): Json<LinkReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "mc_code")?;
    let bad = || AppError::bad_request("Code inconnu ou expiré : tapez /zouplin compte dans le jeu pour en avoir un nouveau");
    let (mc_id, uuid, name) = link::account_code(&r.code).ok_or_else(bad)?;
    let mc = by_id(&st, mc_id).await?.ok_or_else(bad)?;
    if servers::member_perms(&st, mc.server_id, u.id).await?.is_none() {
        return Err(AppError::forbidden("Rejoignez d'abord le serveur Zouplin de ce serveur Minecraft"));
    }
    link::forget_account_code(&r.code);
    let mut tx = st.db.begin().await?;
    sqlx::query("DELETE FROM mc_accounts WHERE mc_id = $1 AND (user_id = $2 OR uuid = $3)").bind(mc_id).bind(u.id).bind(&uuid).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO mc_accounts (mc_id, user_id, uuid, name) VALUES ($1, $2, $3, $4)").bind(mc_id).bind(u.id).bind(&uuid).bind(&name).execute(&mut *tx).await?;
    tx.commit().await?;
    give_player_role(&st, &mc, u.id).await?;
    Ok(Json(json!({ "ok": true, "name": name })))
}

/// Rôle « Joueur » : créé une fois, sans aucune permission. S'il a été supprimé, il ne revient pas.
async fn give_player_role(st: &AppState, mc: &Mc, uid: i64) -> ApiResult<()> {
    let role = match mc.player_role {
        Some(r) => r,
        None => {
            let id: i64 = sqlx::query_scalar("INSERT INTO roles (server_id, name, color, permissions, position) VALUES ($1, 'Joueur', '#4ade80', 0, 1) RETURNING id").bind(mc.server_id).fetch_one(&st.db).await?;
            sqlx::query("UPDATE mc_servers SET player_role = $2 WHERE id = $1").bind(mc.id).bind(id).execute(&st.db).await?;
            servers::broadcast_server(st, mc.server_id, event("SERVER_UPDATE", json!({ "server_id": mc.server_id }))).await;
            id
        }
    };
    // Seulement tant que ce rôle ne donne aucun pouvoir de gestion : il s'obtient sans l'accord de l'équipe.
    sqlx::query("INSERT INTO member_roles (server_id, user_id, role_id) SELECT $1, $2, id FROM roles WHERE id = $3 AND server_id = $1 AND permissions & ~$4::bigint = 0 ON CONFLICT DO NOTHING")
        .bind(mc.server_id)
        .bind(uid)
        .bind(role)
        .bind(perm::DEFAULT)
        .execute(&st.db)
        .await?;
    servers::broadcast_server(st, mc.server_id, event("MEMBER_UPDATE", json!({ "server_id": mc.server_id, "user_id": uid }))).await;
    Ok(())
}

#[derive(Deserialize)]
struct AccountReq {
    show_profile: Option<bool>,
    use_name: Option<bool>,
    hide_map: Option<bool>,
}

async fn update_account(State(st): State<AppState>, u: AuthUser, Path(mc): Path<i64>, Json(r): Json<AccountReq>) -> ApiResult<Json<Value>> {
    sqlx::query("UPDATE mc_accounts SET show_profile = COALESCE($3, show_profile), use_name = COALESCE($4, use_name), hide_map = COALESCE($5, hide_map) WHERE mc_id = $1 AND user_id = $2")
        .bind(mc)
        .bind(u.id)
        .bind(r.show_profile)
        .bind(r.use_name)
        .bind(r.hide_map)
        .execute(&st.db)
        .await?;
    my_accounts(State(st), u).await
}

async fn remove_account(State(st): State<AppState>, u: AuthUser, Path(mc): Path<i64>) -> ApiResult<Json<Value>> {
    let n = sqlx::query("DELETE FROM mc_accounts WHERE mc_id = $1 AND user_id = $2").bind(mc).bind(u.id).execute(&st.db).await?.rows_affected();
    if let Some(m) = by_id(&st, mc).await?.filter(|_| n > 0) {
        if let Some(role) = m.player_role {
            sqlx::query("DELETE FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id = $3").bind(m.server_id).bind(u.id).bind(role).execute(&st.db).await?;
            servers::broadcast_server(&st, m.server_id, event("MEMBER_UPDATE", json!({ "server_id": m.server_id, "user_id": u.id }))).await;
        }
    }
    my_accounts(State(st), u).await
}

/// Pseudos Minecraft que la personne a choisi de montrer sur son profil.
pub async fn shown_names(st: &AppState, uid: i64) -> Vec<String> {
    sqlx::query_scalar("SELECT DISTINCT name FROM mc_accounts WHERE user_id = $1 AND show_profile ORDER BY name LIMIT 5").bind(uid).fetch_all(&st.db).await.unwrap_or_default()
}

// ------------------------------------------------------------------ Zouplin vers le jeu, alertes, mesures

/// Un message du salon relié part dans le jeu.
pub async fn relay(st: &AppState, sid: i64, cid: i64, uid: i64, text: &str) {
    if text.trim().is_empty() || link::nobody() {
        return;
    }
    let id: Option<i64> = sqlx::query_scalar("SELECT id FROM mc_servers WHERE server_id = $1 AND chat_channel = $2 AND 'chat' = ANY(chat_events)").bind(sid).bind(cid).fetch_optional(&st.db).await.ok().flatten();
    let Some(l) = id.and_then(live) else { return };
    let name: Option<String> = sqlx::query_scalar("SELECT COALESCE(NULLIF(display_name, ''), username) FROM users WHERE id = $1").bind(uid).fetch_optional(&st.db).await.ok().flatten();
    l.send(json!({ "op": "SAY", "name": link::line(&name.unwrap_or_default(), 32), "text": link::line(&link::readable(st, text).await, 256) }));
}

async fn alert(st: &AppState, mc: &Mc, text: &str) {
    if let Some(c) = mc.alert_channel {
        let _ = messaging::post_webhook_message(st, c, text, json!({ "id": mc.id, "name": "Minecraft", "avatar_url": null, "source": "minecraft", "mc": { "kind": "alert" } })).await;
    }
}

/// Toutes les minutes : temps de jeu, mesures, alertes et ménage.
pub async fn tick(st: &AppState) {
    let list: Vec<Mc> = match sqlx::query_as("SELECT * FROM mc_servers").fetch_all(&st.db).await {
        Ok(l) => l,
        Err(e) => return tracing::warn!("panneau Minecraft : {e}"),
    };
    for mc in list {
        if let Err(e) = tick_one(st, &mc).await {
            tracing::warn!("panneau Minecraft {} : {}", mc.id, e.message);
        }
    }
    for q in [
        "DELETE FROM mc_samples WHERE at < now() - interval '31 days'",
        "DELETE FROM mc_playtime WHERE day < current_date - 31",
        "DELETE FROM mc_players p WHERE last_seen < now() - interval '12 months' AND NOT EXISTS (SELECT 1 FROM mc_accounts a WHERE a.mc_id = p.mc_id AND a.uuid = p.uuid)",
    ] {
        let _ = sqlx::query(q).execute(&st.db).await;
    }
    link::sweep();
}

async fn tick_one(st: &AppState, mc: &Mc) -> ApiResult<()> {
    let l = live(mc.id);
    let state = l.as_ref().map(|l| l.state()).unwrap_or(Value::Null);
    let uuids: Vec<&str> = state["players"].as_array().into_iter().flatten().filter_map(|p| p["uuid"].as_str()).collect();
    if !uuids.is_empty() {
        sqlx::query(
            "INSERT INTO mc_playtime (mc_id, uuid, day, seconds) SELECT $1, x, (now() AT TIME ZONE 'Europe/Paris')::date, 60 FROM unnest($2::text[]) x
             ON CONFLICT (mc_id, uuid, day) DO UPDATE SET seconds = mc_playtime.seconds + 60",
        )
        .bind(mc.id)
        .bind(&uuids)
        .execute(&st.db)
        .await?;
    }
    // Une mesure toutes les 5 minutes suffit pour 30 jours de courbes.
    sqlx::query(
        "INSERT INTO mc_samples (mc_id, online, players, tps) SELECT $1, $2, $3, $4
         WHERE NOT EXISTS (SELECT 1 FROM mc_samples WHERE mc_id = $1 AND at > now() - interval '290 seconds')",
    )
    .bind(mc.id)
    .bind(l.is_some())
    .bind(uuids.len() as i32)
    .bind(state["tps"].as_f64().map(|t| t as f32))
    .execute(&st.db)
    .await?;

    match &l {
        Some(l) => {
            sqlx::query("UPDATE mc_servers SET last_seen = now(), is_down = FALSE WHERE id = $1").bind(mc.id).execute(&st.db).await?;
            if mc.is_down && mc.alert_down {
                alert(st, mc, "Le serveur Minecraft est revenu en ligne.").await;
            }
            match l.slow_minutes(state["tps"].as_f64()) {
                2 if mc.alert_slow => alert(st, mc, &format!("Le serveur Minecraft ralentit : moins de 15 TPS depuis 2 minutes, avec {} en jeu.", people(uuids.len()))).await,
                _ => {}
            }
            if mc.alert_players > 0 && uuids.len() as i32 >= mc.alert_players {
                let first = sqlx::query("UPDATE mc_servers SET full_alert_on = (now() AT TIME ZONE 'Europe/Paris')::date WHERE id = $1 AND full_alert_on IS DISTINCT FROM (now() AT TIME ZONE 'Europe/Paris')::date")
                    .bind(mc.id)
                    .execute(&st.db)
                    .await?;
                if first.rows_affected() > 0 {
                    alert(st, mc, &format!("Il y a {} sur le serveur Minecraft.", people(uuids.len()))).await;
                }
            }
        }
        // Au démarrage de Zouplin, les plugins ont 3 minutes pour se reconnecter : pas de fausse alerte.
        None if !mc.is_down && st.started.elapsed().as_secs() > 180 && mc.last_seen.is_some_and(|t| Utc::now() - t > chrono::Duration::seconds(90)) => {
            sqlx::query("UPDATE mc_servers SET is_down = TRUE WHERE id = $1").bind(mc.id).execute(&st.db).await?;
            if mc.alert_down {
                alert(st, mc, "Le serveur Minecraft ne répond plus : il est éteint ou a perdu sa connexion.").await;
            }
        }
        None => {}
    }
    Ok(())
}

fn people(n: usize) -> String {
    if n > 1 { format!("{n} personnes") } else { format!("{n} personne") }
}
