//! Bots intégrés que l'on active par serveur (Paramètres du serveur → Bots) :
//!  - `xp`       : niveaux par serveur (XP par message avec délai), annonce de passage de niveau,
//!                 rôles de récompense, classement.
//!  - `tickets`  : salon privé entre un membre et la modération.
//!  - `giveaway` : concours avec lot, nombre de gagnants et durée ; tirage automatique.
//!  - `autothread` : crée un fil sur chaque message des salons choisis.
//!  - `roles`    : menus de rôles (réagir avec un emoji donne le rôle, retirer la réaction l'enlève).
//!  - `boost`    : remerciement publié dans un salon choisi quand un membre place un boost sur le serveur.
//!  - `grades`   : échelle de grades ; /rankup et /derank font monter ou descendre un membre d'un grade,
//!                 pour toujours ou pour une durée (le grade d'avant est rendu à l'échéance).
//!  - `autorole` : rôle donné automatiquement à chaque nouveau membre.
//!  - `raid`     : prévient l'équipe quand trop de comptes arrivent d'un coup (voir `raid.rs`).
//!  - `honor`    : tableau d'honneur, les messages les plus aimés dans un salon à part (voir `honor.rs`).
//!  - `counters` : compteurs affichés dans la liste des salons (voir `servers/counters.rs`).
//!  - `counting` : les membres comptent ensemble dans un salon, un nombre par message (voir `counting.rs`).
//!  - `quarantine` : isole un membre dans un seul salon le temps d'une vérification (voir `quarantine.rs`).
//!  - `appeals`  : demandes de retour des personnes bannies (voir `appeals.rs`).
//!  - `birthdays` : fête l'anniversaire des membres qui l'ont choisi (voir `social/birthdays.rs`).
//!  - `replies`  : réponses automatiques à des mots choisis (voir `automations.rs`).
//!  - `economy`  : monnaie fictive, boutique de rôles et petits jeux (voir `economy.rs`).
//!  - `github`   : nouvelles des dépôts GitHub reliés, dans un salon (voir `github.rs`).
//! Les messages des bots sont des messages système contenant un jeton (`[[levelup:…]]`,
//! `[[giveaway:id]]`…) que chaque client affiche dans sa propre langue.

pub mod appeals;
pub mod automations;
pub mod counting;
pub mod economy;
pub mod gallery;
pub mod github;
pub mod honor;
pub mod quarantine;
pub mod raid;

use axum::{
    extract::{Path, State},
    routing::{get, post, put},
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
    users::MINI_USER_SQL,
};

const BOTS: [&str; 19] = ["xp", "tickets", "giveaway", "autothread", "roles", "boost", "grades", "autorole", "automod", "raid", "honor", "counters", "counting", "quarantine", "appeals", "birthdays", "replies", "economy", "github"];

/// Message de remerciement par défaut du bot `boost`.
pub const BOOST_THANKS_DEFAULT: &str = "🚀 Merci {user} d'avoir boosté **{server}** ! Le serveur compte maintenant **{boosts} boosts**.";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/bots", get(list_bots))
        .route("/servers/{id}/bots/{bot}", put(set_bot))
        .route("/servers/{id}/xp", get(leaderboard))
        .route("/servers/{id}/xp/{uid}", get(rank))
        .route("/servers/{id}/tickets", post(open_ticket))
        .route("/channels/{cid}/ticket/close", post(close_ticket))
        .route("/servers/{id}/giveaways", post(create_giveaway))
        .route("/giveaways/{gid}", get(get_giveaway))
        .route("/giveaways/{gid}/enter", post(enter_giveaway))
        .route("/giveaways/{gid}/end", post(end_giveaway))
        .route("/giveaways/{gid}/reroll", post(reroll_giveaway))
        .route("/reports/{rid}/evidence", get(report_evidence))
        .route("/transcripts/{tid}", get(get_transcript))
        .route("/servers/{id}/role-menus", post(create_role_menu))
        .route("/servers/{id}/rank", post(rank_member))
        .route("/servers/{id}/autorole/apply", post(autorole_apply))
        .merge(raid::routes())
        .merge(honor::routes())
        .merge(counting::routes())
        .merge(quarantine::routes())
        .merge(appeals::routes())
        .merge(automations::routes())
        .merge(gallery::routes())
        .merge(economy::routes())
        .merge(github::routes())
}

/// Configuration d'un bot s'il est activé sur ce serveur.
pub(crate) async fn config(st: &AppState, server_id: i64, bot: &str) -> Option<Value> {
    sqlx::query_scalar("SELECT config FROM server_bots WHERE server_id = $1 AND bot = $2 AND enabled")
        .bind(server_id)
        .bind(bot)
        .fetch_optional(&st.db)
        .await
        .ok()
        .flatten()
}

// ------------------------------------------------------------------ Configuration

async fn list_bots(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let rows: Vec<(String, bool, Value)> = sqlx::query_as("SELECT bot, enabled, config FROM server_bots WHERE server_id = $1")
        .bind(id)
        .fetch_all(&st.db)
        .await?;
    let mut out = serde_json::Map::new();
    for b in BOTS {
        let r = rows.iter().find(|r| r.0 == b);
        out.insert(b.into(), json!({ "enabled": r.is_some_and(|r| r.1), "config": r.map(|r| r.2.clone()).unwrap_or(json!({})) }));
    }
    out["counting"]["state"] = counting::summary(&st, id).await?;
    Ok(Json(Value::Object(out)))
}

#[derive(Deserialize)]
struct SetBot {
    enabled: bool,
    #[serde(default)]
    config: Value,
}

async fn set_bot(State(st): State<AppState>, u: AuthUser, Path((id, bot)): Path<(i64, String)>, Json(r): Json<SetBot>) -> ApiResult<Json<Value>> {
    if !BOTS.contains(&bot.as_str()) {
        return Err(AppError::not_found("Bot inconnu"));
    }
    let perms = servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let mut cfg = if r.config.is_object() { r.config } else { json!({}) };
    if cfg.to_string().len() > if bot == "replies" { 60_000 } else { 8000 } {
        return Err(AppError::bad_request("Configuration trop longue"));
    }
    let stored = config_any(&st, id, &bot).await.unwrap_or(json!({}));
    if bot == "raid" {
        raid::sanitize(&mut cfg);
        // Prévenir un rôle entier : même droit que de le mentionner à la main.
        if let Some(role) = cfg["role_id"].as_i64().filter(|r| stored["role_id"].as_i64() != Some(*r)) {
            if perms & perm::MENTION_EVERYONE == 0 {
                return Err(AppError::forbidden("Il faut la permission de mentionner les rôles pour choisir le rôle à prévenir"));
            }
            let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM roles WHERE id = $1 AND server_id = $2 AND NOT is_default)").bind(role).bind(id).fetch_one(&st.db).await?;
            if !ok {
                return Err(AppError::bad_request("Rôle à prévenir introuvable"));
            }
        }
    }
    if bot == "quarantine" {
        quarantine::prepare(&st, id, &u, perms, r.enabled, &mut cfg).await?;
    }
    if bot == "appeals" {
        // Répondre lève un bannissement : même droit que de bannir.
        if perms & perm::BAN_MEMBERS == 0 {
            return Err(AppError::forbidden("Il faut la permission « Bannir des membres » pour régler les contestations"));
        }
        appeals::sanitize(&mut cfg);
    }
    if bot == "birthdays" {
        crate::social::birthdays::sanitize(&mut cfg);
    }
    if bot == "replies" {
        automations::sanitize_replies(&mut cfg)?;
    }
    if bot == "economy" {
        economy::sanitize(&mut cfg);
    }
    if bot == "honor" {
        honor::sanitize(&mut cfg)?;
    }
    if bot == "counters" || bot == "github" {
        cfg = json!({});
    }
    if bot == "counting" {
        counting::sanitize(&st, id, &mut cfg).await?;
        // Nouveau salon : le compte reprend à 1.
        if cfg["channel_id"] != stored["channel_id"] {
            sqlx::query("UPDATE counting_state SET count = 0, last_user = NULL WHERE server_id = $1").bind(id).execute(&st.db).await?;
        }
    }
    if bot == "automod" {
        crate::features::automod::sanitize(&mut cfg)?;
        // Exclure temporairement par l'AutoMod demande le même droit que le faire à la main.
        if cfg["action"] == "timeout" {
            if perms & perm::KICK_MEMBERS == 0 {
                return Err(AppError::forbidden("Il faut la permission Expulser des membres pour que l'AutoMod exclue temporairement"));
            }
            cfg["set_by_rank"] = json!(servers::top_role_position(&st, id, u.id).await?);
        }
    }
    if bot == "xp" {
        // Une récompense nouvelle ou modifiée distribue un rôle : mêmes règles que l'attribution manuelle.
        let old = stored["rewards"].as_array().cloned().unwrap_or_default();
        let rewards = cfg["rewards"].as_array().cloned().unwrap_or_default();
        if rewards.len() > 50 {
            return Err(AppError::bad_request("Trop de récompenses"));
        }
        let added: Vec<i64> = rewards.iter().filter(|x| !old.contains(x)).filter_map(|x| x["role_id"].as_i64()).collect();
        if !added.is_empty() {
            if perms & perm::MANAGE_ROLES == 0 {
                return Err(AppError::forbidden("Il faut la permission Gérer les rôles pour configurer des rôles de récompense"));
            }
            let top = servers::top_role_position(&st, id, u.id).await?;
            let (bad,): (i64,) = sqlx::query_as(
                "SELECT count(*) FROM unnest($2::bigint[]) AS a(rid)
                 WHERE NOT EXISTS(SELECT 1 FROM roles WHERE id = a.rid AND server_id = $1 AND NOT is_default AND position < $3 AND permissions & $4 = 0)",
            )
            .bind(id)
            .bind(&added)
            .bind(top)
            .bind(ROLE_MENU_FORBIDDEN)
            .fetch_one(&st.db)
            .await?;
            if bad > 0 {
                return Err(AppError::forbidden("Rôle de récompense invalide : rôle supérieur au vôtre ou avec des permissions de modération"));
            }
        }
    }
    if bot == "tickets" {
        // Rôles qui voient les tickets : rôles de ce serveur, sans @everyone, 10 au plus.
        let roles: Vec<i64> = cfg["staff_roles"].as_array().map(|a| a.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
        if roles.len() > 10 {
            return Err(AppError::bad_request("10 rôles au plus pour les tickets"));
        }
        let (ok,): (i64,) = sqlx::query_as("SELECT count(*) FROM roles WHERE server_id = $1 AND NOT is_default AND id = ANY($2)")
            .bind(id)
            .bind(&roles)
            .fetch_one(&st.db)
            .await?;
        let mut uniq = roles.clone();
        uniq.sort_unstable();
        uniq.dedup();
        if ok as usize != uniq.len() {
            return Err(AppError::bad_request("Rôle invalide pour les tickets (rôle d'un autre serveur ou @everyone)"));
        }
        // Ajouter un rôle donne accès à tous les tickets : mêmes règles que l'attribution d'un rôle.
        let old: Vec<i64> = stored["staff_roles"].as_array().map(|a| a.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
        let added: Vec<i64> = uniq.iter().copied().filter(|r| !old.contains(r)).collect();
        if !added.is_empty() {
            if perms & perm::MANAGE_ROLES == 0 {
                return Err(AppError::forbidden("Il faut la permission Gérer les rôles pour choisir qui voit les tickets"));
            }
            let top = servers::top_role_position(&st, id, u.id).await?;
            let above: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM roles WHERE server_id = $1 AND id = ANY($2) AND position >= $3)")
                .bind(id)
                .bind(&added)
                .bind(top)
                .fetch_one(&st.db)
                .await?;
            if above {
                return Err(AppError::forbidden("Vous ne pouvez choisir que des rôles placés sous le vôtre pour les tickets"));
            }
        }
        cfg["staff_roles"] = json!(uniq);
    }
    if bot == "roles" {
        // Les menus ne se créent que via /role-menus (contrôles de rôle) : ici on peut seulement en retirer.
        let old = stored["menus"].as_array().cloned().unwrap_or_default();
        let kept: Vec<Value> = cfg["menus"].as_array().cloned().unwrap_or_default().into_iter().filter(|m| old.contains(m)).collect();
        cfg["menus"] = Value::Array(kept);
    }
    if bot == "grades" {
        // Échelle de grades, du plus bas au plus haut : 2 à 15 rôles de ce serveur, sans @everyone ni doublon.
        let ladder: Vec<i64> = cfg["ladder"].as_array().map(|a| a.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
        if ladder.len() > 15 {
            return Err(AppError::bad_request("15 grades au plus"));
        }
        let mut uniq = ladder.clone();
        uniq.sort_unstable();
        uniq.dedup();
        if uniq.len() != ladder.len() {
            return Err(AppError::bad_request("Un rôle ne peut apparaître qu'une fois dans l'échelle"));
        }
        let (ok,): (i64,) = sqlx::query_as("SELECT count(*) FROM roles WHERE server_id = $1 AND NOT is_default AND id = ANY($2)")
            .bind(id)
            .bind(&ladder)
            .fetch_one(&st.db)
            .await?;
        if ok as usize != ladder.len() {
            return Err(AppError::bad_request("Rôle invalide dans l'échelle (rôle d'un autre serveur ou @everyone)"));
        }
        if perms & perm::MANAGE_ROLES == 0 && !ladder.is_empty() {
            return Err(AppError::forbidden("Il faut la permission Gérer les rôles pour configurer les grades"));
        }
        cfg["ladder"] = json!(ladder);
    }
    if bot == "autorole" {
        // Rôle d'arrivée : rôle de ce serveur, sous le vôtre, sans permission de modération.
        if let Some(rid) = cfg["role_id"].as_i64() {
            if perms & perm::MANAGE_ROLES == 0 {
                return Err(AppError::forbidden("Il faut la permission Gérer les rôles pour choisir le rôle d'arrivée"));
            }
            let top = servers::top_role_position(&st, id, u.id).await?;
            let ok: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM roles WHERE id = $1 AND server_id = $2 AND NOT is_default AND position < $3 AND permissions & $4 = 0)",
            )
            .bind(rid)
            .bind(id)
            .bind(top)
            .bind(ROLE_MENU_FORBIDDEN)
            .fetch_one(&st.db)
            .await?;
            if !ok {
                return Err(AppError::forbidden("Rôle d'arrivée invalide : rôle supérieur au vôtre ou avec des permissions de modération"));
            }
        }
    }
    if bot == "boost" {
        // Salon des remerciements : un salon texte de ce serveur (pas un ticket ni un salon vocal).
        if let Some(c) = cfg["channel_id"].as_i64() {
            let ok: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM channels WHERE id = $1 AND server_id = $2 AND kind IN ('text', 'announcement') AND NOT is_ticket)",
            )
            .bind(c)
            .bind(id)
            .fetch_one(&st.db)
            .await?;
            if !ok {
                return Err(AppError::bad_request("Salon invalide pour les remerciements de boost"));
            }
        }
        if cfg["message"].as_str().is_some_and(|m| m.chars().count() > 500) {
            return Err(AppError::bad_request("Message de remerciement : 500 caractères au plus"));
        }
    }
    // Salon où ce bot publie (annonces, transcriptions, journal) : s'il change, ou si le texte publié
    // change, la personne doit pouvoir écrire elle-même dans ce salon.
    for key in ["channel_id", "transcript_channel_id", "log_channel"] {
        let target = cfg[key].as_i64();
        if target.is_some()
            && (target != stored[key].as_i64() || (key == "channel_id" && cfg["message"] != stored["message"]))
            && messaging::announce_channel(&st, id, target, u.id).await.is_none()
        {
            return Err(AppError::forbidden("Vous ne pouvez pas écrire dans le salon choisi"));
        }
    }
    sqlx::query(
        "INSERT INTO server_bots (server_id, bot, enabled, config) VALUES ($1,$2,$3,$4)
         ON CONFLICT (server_id, bot) DO UPDATE SET enabled = EXCLUDED.enabled, config = EXCLUDED.config",
    )
    .bind(id)
    .bind(&bot)
    .bind(r.enabled)
    .bind(&cfg)
    .execute(&st.db)
    .await?;
    if bot == "quarantine" {
        quarantine::saved(&st, id, r.enabled, &cfg).await?;
    }
    servers::audit(&st, id, u.id, "bot_update", "bot", None, json!({ "bot": bot, "enabled": r.enabled })).await;
    servers::broadcast_server(&st, id, event("SERVER_UPDATE", json!({ "server_id": id }))).await;
    Ok(Json(json!({ "enabled": r.enabled, "config": cfg })))
}

// ------------------------------------------------------------------ Niveaux (XP par serveur)

/// XP nécessaire pour passer du niveau `l` au suivant.
fn xp_step(l: i64) -> i64 {
    5 * l * l + 50 * l + 100
}

/// (niveau, XP au début de ce niveau, XP du niveau suivant) pour un total d'XP.
fn level_of(mut xp: i64) -> (i64, i64, i64) {
    let mut l = 0;
    let mut base = 0;
    while xp >= xp_step(l) {
        xp -= xp_step(l);
        base += xp_step(l);
        l += 1;
    }
    (l, base, base + xp_step(l))
}

/// Appelé après chaque message d'un membre dans un salon du serveur.
pub async fn on_message(st: &AppState, server_id: i64, channel_id: i64, user_id: i64) {
    let Some(cfg) = config(st, server_id, "xp").await else { return };
    let cooldown = cfg["cooldown"].as_i64().unwrap_or(60).clamp(0, 3600) as f64;
    let row: Option<(i64, i32)> = sqlx::query_as(
        "INSERT INTO member_xp (server_id, user_id, xp, level, last_at) VALUES ($1, $2, 15 + floor(random() * 11)::bigint, 0, now())
         ON CONFLICT (server_id, user_id) DO UPDATE SET xp = member_xp.xp + 15 + floor(random() * 11)::bigint, last_at = now()
           WHERE member_xp.last_at < now() - make_interval(secs => $3)
         RETURNING xp, level",
    )
    .bind(server_id)
    .bind(user_id)
    .bind(cooldown)
    .fetch_optional(&st.db)
    .await
    .ok()
    .flatten();
    let Some((xp, old)) = row else { return };
    let (level, _, _) = level_of(xp);
    if level <= old as i64 {
        return;
    }
    let _ = sqlx::query("UPDATE member_xp SET level = $3 WHERE server_id = $1 AND user_id = $2")
        .bind(server_id)
        .bind(user_id)
        .bind(level as i32)
        .execute(&st.db)
        .await;
    // Rôles de récompense : [{"level": 5, "role_id": 12}, …]
    let mut gave_role = false;
    for r in cfg["rewards"].as_array().cloned().unwrap_or_default() {
        let (Some(l), Some(role)) = (r["level"].as_i64(), r["role_id"].as_i64()) else { continue };
        if l <= level {
            let res = sqlx::query(
                "INSERT INTO member_roles (server_id, user_id, role_id)
                 SELECT $1, $2, id FROM roles WHERE id = $3 AND server_id = $1 AND NOT is_default AND permissions & $4 = 0
                 ON CONFLICT DO NOTHING",
            )
            .bind(server_id)
            .bind(user_id)
            .bind(role)
            .bind(ROLE_MENU_FORBIDDEN)
            .execute(&st.db)
            .await;
            gave_role |= res.is_ok_and(|r| r.rows_affected() > 0);
        }
    }
    if gave_role {
        servers::broadcast_server(st, server_id, event("SERVER_UPDATE", json!({ "server_id": server_id }))).await;
    }
    if cfg["announce"].as_bool() == Some(false) {
        return;
    }
    // Salon d'annonce choisi (s'il appartient bien au serveur), sinon le salon du message.
    let target = match cfg["channel_id"].as_i64() {
        Some(c) => sqlx::query_scalar("SELECT id FROM channels WHERE id = $1 AND server_id = $2 AND NOT is_ticket")
            .bind(c)
            .bind(server_id)
            .fetch_optional(&st.db)
            .await
            .ok()
            .flatten()
            .unwrap_or(channel_id),
        None => channel_id,
    };
    let _ = messaging::post_system_message(st, target, &format!("[[levelup:{user_id}:{level}]]"), vec![user_id]).await;
}

// ------------------------------------------------------------------ Rôle d'arrivée

/// Bot `autorole` : donne le rôle choisi à un membre qui arrive sur le serveur. Si le serveur a un
/// règlement, le rôle n'est donné qu'après son acceptation (appelé de nouveau par /accept-rules).
/// Renvoie true si le rôle vient d'être donné.
pub async fn on_join(st: &AppState, server_id: i64, user_id: i64) -> bool {
    let Some(cfg) = config(st, server_id, "autorole").await else { return false };
    let Some(rid) = cfg["role_id"].as_i64() else { return false };
    sqlx::query(
        "INSERT INTO member_roles (server_id, user_id, role_id)
         SELECT $1, $2, r.id FROM roles r
         JOIN servers s ON s.id = r.server_id
         JOIN server_members m ON m.server_id = s.id AND m.user_id = $2
         WHERE r.id = $3 AND r.server_id = $1 AND NOT r.is_default AND r.permissions & $4 = 0
           AND (btrim(s.rules) = '' OR m.accepted_rules OR s.owner_id = $2)
         ON CONFLICT DO NOTHING",
    )
    .bind(server_id)
    .bind(user_id)
    .bind(rid)
    .bind(ROLE_MENU_FORBIDDEN)
    .execute(&st.db)
    .await
    .is_ok_and(|r| r.rows_affected() > 0)
}

/// Donne le rôle d'arrivée aux membres actuels qui ne l'ont pas encore.
async fn autorole_apply(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_ROLES).await?;
    let cfg = config(&st, id, "autorole").await.ok_or_else(|| AppError::bad_request("Le bot Rôle d'arrivée n'est pas activé"))?;
    let rid = cfg["role_id"].as_i64().ok_or_else(|| AppError::bad_request("Choisissez d'abord le rôle d'arrivée"))?;
    let top = servers::top_role_position(&st, id, u.id).await?;
    let res = sqlx::query(
        "INSERT INTO member_roles (server_id, user_id, role_id)
         SELECT m.server_id, m.user_id, r.id FROM server_members m
         JOIN servers s ON s.id = m.server_id
         JOIN roles r ON r.id = $2 AND r.server_id = $1 AND NOT r.is_default AND r.position < $3 AND r.permissions & $4 = 0
         WHERE m.server_id = $1 AND (btrim(s.rules) = '' OR m.accepted_rules OR m.user_id = s.owner_id)
         ON CONFLICT DO NOTHING",
    )
    .bind(id)
    .bind(rid)
    .bind(top)
    .bind(ROLE_MENU_FORBIDDEN)
    .execute(&st.db)
    .await?;
    let n = res.rows_affected();
    servers::audit(&st, id, u.id, "autorole_apply", "role", Some(rid), json!({ "count": n })).await;
    servers::broadcast_server(&st, id, event("SERVER_UPDATE", json!({ "server_id": id }))).await;
    Ok(Json(json!({ "added": n })))
}

// ------------------------------------------------------------------ Grades (/rankup, /derank)

#[derive(Deserialize)]
struct RankReq {
    user_id: i64,
    /// true : /derank (descendre d'un grade).
    #[serde(default)]
    down: bool,
    /// Durée en secondes (0 = définitif). À l'échéance, le grade d'avant est rendu.
    #[serde(default)]
    seconds: i64,
    #[serde(default)]
    reason: String,
    /// Salon où annoncer le changement de grade.
    channel_id: Option<i64>,
}

/// Échelle de grades valide du serveur (du plus bas au plus haut) : (id, nom, position).
async fn ladder_of(st: &AppState, server_id: i64, cfg: &Value) -> ApiResult<Vec<(i64, String, i32)>> {
    let ids: Vec<i64> = cfg["ladder"].as_array().map(|a| a.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
    let rows: Vec<(i64, String, i32)> = sqlx::query_as("SELECT id, name, position FROM roles WHERE server_id = $1 AND NOT is_default AND id = ANY($2)")
        .bind(server_id)
        .bind(&ids)
        .fetch_all(&st.db)
        .await?;
    Ok(ids.iter().filter_map(|i| rows.iter().find(|r| r.0 == *i).cloned()).collect())
}

async fn rank_member(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<RankReq>) -> ApiResult<Json<Value>> {
    let cfg = config(&st, id, "grades").await.ok_or_else(|| AppError::bad_request("Le bot Grades n'est pas activé sur ce serveur"))?;
    servers::require_perm(&st, id, u.id, perm::MANAGE_ROLES).await?;
    if r.user_id == u.id {
        return Err(AppError::bad_request("Vous ne pouvez pas changer votre propre grade"));
    }
    let member: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2)")
        .bind(id)
        .bind(r.user_id)
        .fetch_one(&st.db)
        .await?;
    if !member {
        return Err(AppError::not_found("Ce membre n'est pas sur le serveur"));
    }
    let ladder = ladder_of(&st, id, &cfg).await?;
    if ladder.len() < 2 {
        return Err(AppError::bad_request("Configurez au moins deux grades dans Paramètres du serveur → Bots → Grades"));
    }
    let my_top = servers::top_role_position(&st, id, u.id).await?;
    if servers::top_role_position(&st, id, r.user_id).await? >= my_top {
        return Err(AppError::forbidden("Ce membre a un rôle supérieur ou égal au vôtre"));
    }
    let held: Vec<i64> = sqlx::query_scalar("SELECT role_id FROM member_roles WHERE server_id = $1 AND user_id = $2")
        .bind(id)
        .bind(r.user_id)
        .fetch_all(&st.db)
        .await?;
    let cur = ladder.iter().rposition(|g| held.contains(&g.0));
    let target: Option<usize> = if r.down {
        match cur {
            None => return Err(AppError::bad_request("Ce membre n'a aucun grade de l'échelle")),
            Some(0) => None,
            Some(i) => Some(i - 1),
        }
    } else {
        let next = cur.map_or(0, |i| i + 1);
        if next >= ladder.len() {
            return Err(AppError::bad_request("Ce membre a déjà le grade le plus haut de l'échelle"));
        }
        Some(next)
    };
    let new_role = target.map(|i| ladder[i].clone());
    if let Some(g) = &new_role {
        if g.2 >= my_top {
            return Err(AppError::forbidden("Vous ne pouvez pas donner un grade égal ou supérieur au vôtre"));
        }
    }
    let old_role = cur.map(|i| ladder[i].clone());
    let secs = if r.seconds > 0 { r.seconds.clamp(60, 365 * 86400) } else { 0 };
    let reason: String = r.reason.trim().chars().take(400).collect();
    let ladder_ids: Vec<i64> = ladder.iter().map(|g| g.0).collect();
    // Salon d'annonce : seulement un salon où l'auteur peut lui-même écrire (y compris pour la fin de durée).
    let announce = crate::messaging::announce_channel(&st, id, r.channel_id, u.id).await;

    let mut tx = st.db.begin().await?;
    sqlx::query("DELETE FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id = ANY($3)")
        .bind(id)
        .bind(r.user_id)
        .bind(&ladder_ids)
        .execute(&mut *tx)
        .await?;
    if let Some(g) = &new_role {
        sqlx::query("INSERT INTO member_roles (server_id, user_id, role_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING")
            .bind(id)
            .bind(r.user_id)
            .bind(g.0)
            .execute(&mut *tx)
            .await?;
    }
    // Un changement de grade remplace une éventuelle durée en cours.
    sqlx::query("DELETE FROM member_rank_temps WHERE server_id = $1 AND user_id = $2").bind(id).bind(r.user_id).execute(&mut *tx).await?;
    let expires = (secs > 0).then(|| chrono::Utc::now() + chrono::Duration::seconds(secs));
    if let Some(until) = expires {
        sqlx::query(
            "INSERT INTO member_rank_temps (server_id, user_id, role_id, previous_role_id, granted_by, channel_id, expires_at)
             VALUES ($1, $2, $3, $4, $5, (SELECT id FROM channels WHERE id = $6 AND server_id = $1), $7)",
        )
        .bind(id)
        .bind(r.user_id)
        .bind(new_role.as_ref().map(|g| g.0))
        .bind(old_role.as_ref().map(|g| g.0))
        .bind(u.id)
        .bind(announce)
        .bind(until)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    let action = if r.down { "member_derank" } else { "member_rankup" };
    servers::audit(
        &st,
        id,
        u.id,
        action,
        "user",
        Some(r.user_id),
        json!({
            "from": old_role.as_ref().map(|g| g.0), "from_name": old_role.as_ref().map(|g| g.1.clone()),
            "to": new_role.as_ref().map(|g| g.0), "to_name": new_role.as_ref().map(|g| g.1.clone()),
            "seconds": secs, "reason": reason,
        }),
    )
    .await;
    servers::broadcast_server(&st, id, event("MEMBER_UPDATE", json!({ "server_id": id, "user_id": r.user_id }))).await;
    if let Some(cid) = announce {
        {
            let mut text = format!(
                "[[rank:{}:{}:{}:{}:{}:{}]]",
                if r.down { "down" } else { "up" },
                r.user_id,
                u.id,
                old_role.as_ref().map_or(0, |g| g.0),
                new_role.as_ref().map_or(0, |g| g.0),
                secs
            );
            if !reason.is_empty() {
                text.push('\n');
                text.push_str(&reason);
            }
            let _ = messaging::post_system_message(&st, cid, &text, vec![r.user_id]).await;
        }
    }
    Ok(Json(json!({
        "from": old_role.map(|g| json!({"id": g.0, "name": g.1})),
        "to": new_role.map(|g| json!({"id": g.0, "name": g.1})),
        "expires_at": expires,
    })))
}

/// Grades temporaires arrivés à échéance : le grade donné est retiré et le grade d'avant rendu.
async fn expire_ranks(st: &AppState) {
    let due: Vec<(i64, i64, Option<i64>, Option<i64>, Option<i64>)> = sqlx::query_as(
        "DELETE FROM member_rank_temps WHERE (server_id, user_id) IN
           (SELECT server_id, user_id FROM member_rank_temps WHERE expires_at <= now() LIMIT 50)
         RETURNING server_id, user_id, role_id, previous_role_id, channel_id",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for (sid, uid, role, prev, ch) in due {
        let still_member: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2)")
            .bind(sid)
            .bind(uid)
            .fetch_one(&st.db)
            .await
            .unwrap_or(false);
        if !still_member {
            continue;
        }
        // Grade retiré ou changé entre-temps à la main : on ne restaure rien.
        let still_ranked = match role {
            Some(rid) => sqlx::query("DELETE FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id = $3")
                .bind(sid).bind(uid).bind(rid).execute(&st.db).await
                .map(|r| r.rows_affected() > 0)
                .unwrap_or(true),
            None => true,
        };
        if !still_ranked {
            continue;
        }
        if let Some(p) = prev {
            let _ = sqlx::query(
                "INSERT INTO member_roles (server_id, user_id, role_id) SELECT $1, $2, id FROM roles WHERE id = $3 AND server_id = $1 ON CONFLICT DO NOTHING",
            )
            .bind(sid).bind(uid).bind(p).execute(&st.db).await;
        }
        let names: Vec<(i64, String)> = sqlx::query_as("SELECT id, name FROM roles WHERE id = ANY($1)")
            .bind([role.unwrap_or(0), prev.unwrap_or(0)].to_vec())
            .fetch_all(&st.db)
            .await
            .unwrap_or_default();
        let name_of = |x: Option<i64>| x.and_then(|x| names.iter().find(|n| n.0 == x).map(|n| n.1.clone()));
        servers::audit(st, sid, 0, "member_rank_expire", "user", Some(uid),
            json!({ "from": role, "from_name": name_of(role), "to": prev, "to_name": name_of(prev) })).await;
        servers::broadcast_server(st, sid, event("MEMBER_UPDATE", json!({ "server_id": sid, "user_id": uid }))).await;
        if let Some(c) = ch {
            let _ = messaging::post_system_message(st, c, &format!("[[rank:expire:{uid}:0:{}:{}:0]]", role.unwrap_or(0), prev.unwrap_or(0)), vec![]).await;
        }
    }
}

/// Bot `boost` : remercie un membre qui vient de placer un boost sur le serveur, dans le salon choisi.
/// Un seul remerciement par membre et par 10 minutes : retirer et replacer un boost ne fait pas de spam.
pub async fn on_boost(st: &AppState, server_id: i64, user_id: i64, boosts: i32) {
    let Some(cfg) = config(st, server_id, "boost").await else { return };
    let Some(target) = cfg["channel_id"].as_i64() else { return };
    let row: Option<String> = sqlx::query_scalar(
        "SELECT s.name FROM channels c JOIN servers s ON s.id = c.server_id
         WHERE c.id = $1 AND c.server_id = $2 AND c.kind IN ('text', 'announcement') AND NOT c.is_ticket",
    )
    .bind(target)
    .bind(server_id)
    .fetch_optional(&st.db)
    .await
    .ok()
    .flatten();
    let Some(name) = row else { return };
    let recent: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM messages WHERE channel_id = $1 AND kind = 'system' AND author_id IS NULL
            AND $2 = ANY(mentions) AND content LIKE '%' || $3 || '%' AND created_at > now() - interval '10 minutes')",
    )
    .bind(target)
    .bind(user_id)
    .bind(format!("<@{user_id}>"))
    .fetch_one(&st.db)
    .await
    .unwrap_or(false);
    if recent {
        return;
    }
    let tpl = cfg["message"].as_str().map(str::trim).filter(|m| !m.is_empty()).unwrap_or(BOOST_THANKS_DEFAULT);
    // « 1 boosts » → « 1 boost ».
    let tpl = if boosts <= 1 { tpl.replace("{boosts} boosts", "{boosts} boost") } else { tpl.to_string() };
    // Les niveaux n'existent plus : un ancien message personnalisé reste lisible.
    let text = tpl
        .replace(" (niveau {level})", "")
        .replace("{level}", "")
        .replace("{user}", &format!("<@{user_id}>"))
        .replace("{server}", &name)
        .replace("{boosts}", &boosts.to_string());
    let _ = messaging::post_system_message(st, target, &crate::webhooks::neutralize_tokens(&text), vec![user_id]).await;
}

async fn leaderboard(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    let sql = format!(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('user', {MINI_USER_SQL}, 'xp', x.xp, 'level', x.level) ORDER BY x.xp DESC), '[]'::jsonb)
         FROM (SELECT * FROM member_xp WHERE server_id = $1 ORDER BY xp DESC LIMIT 50) x JOIN users u ON u.id = x.user_id"
    );
    Ok(Json(sqlx::query_scalar(&sql).bind(id).fetch_one(&st.db).await?))
}

async fn rank(State(st): State<AppState>, u: AuthUser, Path((id, uid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    let xp: i64 = sqlx::query_scalar("SELECT xp FROM member_xp WHERE server_id = $1 AND user_id = $2")
        .bind(id)
        .bind(uid)
        .fetch_optional(&st.db)
        .await?
        .unwrap_or(0);
    let (pos,): (i64,) = sqlx::query_as("SELECT count(*) + 1 FROM member_xp WHERE server_id = $1 AND xp > $2").bind(id).bind(xp).fetch_one(&st.db).await?;
    let (level, base, next) = level_of(xp);
    Ok(Json(json!({ "user_id": uid, "xp": xp, "level": level, "level_xp": base, "next_xp": next, "rank": pos })))
}

// ------------------------------------------------------------------ Tickets

/// Rôles choisis dans les paramètres du bot Tickets (« staff_roles ») : avec le créateur du
/// serveur, ce sont les seuls à voir les tickets des autres membres.
async fn ticket_roles(st: &AppState, server_id: i64) -> Vec<i64> {
    config_any(st, server_id, "tickets")
        .await
        .and_then(|c| c["staff_roles"].as_array().map(|a| a.iter().filter_map(Value::as_i64).collect()))
        .unwrap_or_default()
}

/// Peut voir et gérer tous les tickets du serveur : créateur du serveur ou membre d'un rôle choisi.
pub async fn ticket_staff(st: &AppState, server_id: i64, user_id: i64) -> ApiResult<bool> {
    let roles = ticket_roles(st, server_id).await;
    let ok: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM servers WHERE id = $1 AND owner_id = $2)
             OR (EXISTS(SELECT 1 FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id = ANY($3))
                 AND NOT EXISTS(SELECT 1 FROM member_quarantine WHERE server_id = $1 AND user_id = $2))",
    )
    .bind(server_id)
    .bind(user_id)
    .bind(&roles)
    .fetch_one(&st.db)
    .await?;
    Ok(ok)
}

/// Destinataires d'un salon de ticket : son auteur, le créateur du serveur et les rôles choisis.
pub async fn ticket_audience(st: &AppState, server_id: i64, owner: i64) -> ApiResult<Vec<i64>> {
    let roles = ticket_roles(st, server_id).await;
    let ids: Vec<i64> = sqlx::query_scalar(
        "SELECT m.user_id FROM server_members m WHERE m.server_id = $1
           AND (m.user_id = $2 OR m.user_id = (SELECT owner_id FROM servers WHERE id = $1)
                OR EXISTS(SELECT 1 FROM member_roles r WHERE r.server_id = $1 AND r.user_id = m.user_id AND r.role_id = ANY($3)))
           AND NOT EXISTS(SELECT 1 FROM member_quarantine q WHERE q.server_id = $1 AND q.user_id = m.user_id)",
    )
    .bind(server_id)
    .bind(owner)
    .bind(&roles)
    .fetch_all(&st.db)
    .await?;
    Ok(ids)
}

#[derive(Deserialize)]
struct OpenTicket {
    subject: Option<String>,
}

async fn open_ticket(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<OpenTicket>) -> ApiResult<Json<Value>> {
    servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    let cfg = config(&st, id, "tickets").await.ok_or_else(|| AppError::bad_request("Les tickets ne sont pas activés sur ce serveur"))?;
    // Un seul ticket ouvert par membre : on renvoie l'existant.
    let existing: Option<Value> = sqlx::query_scalar("SELECT to_jsonb(c) FROM channels c WHERE server_id = $1 AND ticket_owner = $2 AND ticket_report IS NULL LIMIT 1")
        .bind(id)
        .bind(u.id)
        .fetch_optional(&st.db)
        .await?;
    if let Some(c) = existing {
        return Ok(Json(c));
    }
    st.actions.check(&st.db, u.id, "ticket_open")?;
    servers::check_channel_room(&st, id).await?;
    let subject: String = r.subject.unwrap_or_default().trim().chars().take(200).collect();
    let name: String = format!("ticket-{}", u.username.to_lowercase()).chars().take(64).collect();
    let v: Value = sqlx::query_scalar(
        "INSERT INTO channels (server_id, category_id, kind, name, topic, position, ticket_owner, is_ticket)
         VALUES ($1, (SELECT id FROM categories WHERE id = $2 AND server_id = $1), 'text', $3, $4, 999, $5, TRUE) RETURNING to_jsonb(channels)",
    )
    .bind(id)
    .bind(cfg["category_id"].as_i64())
    .bind(&name)
    .bind(&subject)
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    let cid = v["id"].as_i64().unwrap_or(0);
    servers::broadcast_server(&st, id, event("SERVER_UPDATE", json!({ "server_id": id }))).await;
    let _ = messaging::post_system_message(&st, cid, &format!("[[ticket:open:{}]]", u.id), vec![u.id]).await;
    Ok(Json(v))
}

async fn close_ticket(State(st): State<AppState>, u: AuthUser, Path(cid): Path<i64>) -> ApiResult<Json<Value>> {
    let row: Option<(i64, Option<i64>, String)> = sqlx::query_as("SELECT server_id, CASE WHEN is_ticket THEN COALESCE(ticket_owner, -1) END, name FROM channels WHERE id = $1 AND server_id IS NOT NULL")
        .bind(cid)
        .fetch_optional(&st.db)
        .await?;
    let (sid, owner, name) = row.ok_or_else(|| AppError::not_found("Salon introuvable"))?;
    let owner = owner.ok_or_else(|| AppError::bad_request("Ce salon n'est pas un ticket"))?;
    // Il faut être membre actuel du serveur, même pour l'auteur du ticket.
    let p = servers::member_perms(&st, sid, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    let _ = p;
    if owner != u.id && !ticket_staff(&st, sid, u.id).await? {
        return Err(AppError::forbidden("Permission insuffisante"));
    }
    // Transcript : copie de toute la conversation avant suppression du salon.
    let (tid,): (i64,) = sqlx::query_as(&format!(
        "INSERT INTO ticket_transcripts (server_id, channel_name, owner_id, closed_by, report_id, opened_at, messages)
         SELECT $1, c.name, c.ticket_owner, $3, c.ticket_report, c.created_at,
           (SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'author', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = m.author_id),
                'kind', m.kind, 'created_at', m.created_at, 'edited_at', m.edited_at, 'encrypted', m.encrypted,
                'content', CASE WHEN m.encrypted THEN NULL ELSE m.content END,
                'attachments', CASE WHEN m.encrypted THEN '[]'::jsonb ELSE m.attachments END) ORDER BY m.id), '[]'::jsonb)
            FROM messages m WHERE m.channel_id = c.id)
         FROM channels c WHERE c.id = $2 RETURNING id"
    ))
    .bind(sid)
    .bind(cid)
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    sqlx::query("DELETE FROM channels WHERE id = $1").bind(cid).execute(&st.db).await?;
    servers::audit(&st, sid, u.id, "ticket_close", "channel", Some(cid), json!({ "name": name, "transcript": tid })).await;
    if let Some(target) = config(&st, sid, "tickets").await.and_then(|c| c["transcript_channel_id"].as_i64()) {
        let ok: Option<i64> = sqlx::query_scalar("SELECT id FROM channels WHERE id = $1 AND server_id = $2 AND NOT is_ticket")
            .bind(target)
            .bind(sid)
            .fetch_optional(&st.db)
            .await?;
        if let Some(target) = ok {
            let _ = messaging::post_system_message(&st, target, &format!("[[transcript:{tid}]]"), vec![]).await;
        }
    }
    servers::broadcast_server(&st, sid, event("SERVER_UPDATE", json!({ "server_id": sid }))).await;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Giveaways

#[derive(Deserialize)]
struct NewGiveaway {
    channel_id: i64,
    prize: String,
    winners: Option<i32>,
    duration_secs: i64,
}

async fn create_giveaway(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<NewGiveaway>) -> ApiResult<Json<Value>> {
    let p = servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    if p & (perm::MANAGE_EVENTS | perm::MANAGE_SERVER) == 0 {
        return Err(AppError::forbidden("Permission insuffisante (gérer les événements)"));
    }
    config(&st, id, "giveaway").await.ok_or_else(|| AppError::bad_request("Le bot de giveaway n'est pas activé sur ce serveur"))?;
    let prize: String = r.prize.trim().chars().take(200).collect();
    if prize.is_empty() {
        return Err(AppError::bad_request("Indiquez le lot à gagner"));
    }
    let winners = r.winners.unwrap_or(1).clamp(1, 50);
    let secs = r.duration_secs.clamp(30, 30 * 86400);
    let ok: Option<i64> = sqlx::query_scalar("SELECT id FROM channels WHERE id = $1 AND server_id = $2 AND kind IN ('text', 'announcement')")
        .bind(r.channel_id)
        .bind(id)
        .fetch_optional(&st.db)
        .await?;
    ok.ok_or_else(|| AppError::bad_request("Salon invalide"))?;
    if crate::messaging::announce_channel(&st, id, Some(r.channel_id), u.id).await.is_none() {
        return Err(AppError::forbidden("Vous ne pouvez pas écrire dans ce salon"));
    }
    let (gid,): (i64,) = sqlx::query_as(
        "INSERT INTO giveaways (server_id, channel_id, host_id, prize, winners, ends_at)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6)) RETURNING id",
    )
    .bind(id)
    .bind(r.channel_id)
    .bind(u.id)
    .bind(&prize)
    .bind(winners)
    .bind(secs as f64)
    .fetch_one(&st.db)
    .await?;
    let mid = messaging::post_system_message_id(&st, r.channel_id, &format!("[[giveaway:{gid}]]"), vec![]).await?;
    sqlx::query("UPDATE giveaways SET message_id = $2 WHERE id = $1").bind(gid).bind(mid).execute(&st.db).await?;
    servers::audit(&st, id, u.id, "giveaway_create", "giveaway", Some(gid), json!({ "prize": prize, "winners": winners })).await;
    Ok(Json(giveaway_json(&st, gid, u.id).await?))
}

async fn giveaway_json(st: &AppState, gid: i64, viewer: i64) -> ApiResult<Value> {
    let v: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id', g.id, 'server_id', g.server_id, 'channel_id', g.channel_id, 'host_id', g.host_id,
            'prize', g.prize, 'winners', g.winners, 'ends_at', g.ends_at, 'ended', g.ended, 'winner_ids', g.winner_ids,
            'entries', (SELECT count(*) FROM giveaway_entries WHERE giveaway_id = g.id),
            'entered', EXISTS(SELECT 1 FROM giveaway_entries WHERE giveaway_id = g.id AND user_id = $2))
         FROM giveaways g WHERE g.id = $1",
    )
    .bind(gid)
    .bind(viewer)
    .fetch_optional(&st.db)
    .await?;
    v.ok_or_else(|| AppError::not_found("Giveaway introuvable"))
}

/// Serveur du giveaway, après vérification que l'utilisateur en est membre (renvoie aussi ses permissions).
async fn giveaway_access(st: &AppState, gid: i64, uid: i64) -> ApiResult<(i64, i64, Option<i64>, bool)> {
    let row: Option<(i64, Option<i64>, bool, i64)> = sqlx::query_as("SELECT server_id, host_id, ended, channel_id FROM giveaways WHERE id = $1").bind(gid).fetch_optional(&st.db).await?;
    let (sid, host, ended, cid) = row.ok_or_else(|| AppError::not_found("Giveaway introuvable"))?;
    let p = servers::member_perms(st, sid, uid).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    // Le concours d'un salon privé reste réservé à ceux qui voient ce salon.
    messaging::channel_ctx(st, uid, cid).await?;
    Ok((sid, p, host, ended))
}

/// Annonce l'état d'un concours à ceux qui voient son salon (fil compris : droits du salon parent).
async fn giveaway_update(st: &AppState, sid: i64, gid: i64, data: Value) -> ApiResult<()> {
    let root: i64 = sqlx::query_scalar("SELECT COALESCE(c.parent_channel_id, c.id) FROM giveaways g JOIN channels c ON c.id = g.channel_id WHERE g.id = $1")
        .bind(gid)
        .fetch_one(&st.db)
        .await?;
    let ids = servers::channel_audience(st, sid, Some(root)).await?;
    st.hub.send_users(&ids, &event("GIVEAWAY_UPDATE", data));
    Ok(())
}

async fn get_giveaway(State(st): State<AppState>, u: AuthUser, Path(gid): Path<i64>) -> ApiResult<Json<Value>> {
    giveaway_access(&st, gid, u.id).await?;
    Ok(Json(giveaway_json(&st, gid, u.id).await?))
}

async fn enter_giveaway(State(st): State<AppState>, u: AuthUser, Path(gid): Path<i64>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "giveaway")?;
    let (sid, _, _, ended) = giveaway_access(&st, gid, u.id).await?;
    if ended {
        return Err(AppError::bad_request("Ce giveaway est terminé"));
    }
    // Bascule : participer / se retirer.
    let removed = sqlx::query("DELETE FROM giveaway_entries WHERE giveaway_id = $1 AND user_id = $2").bind(gid).bind(u.id).execute(&st.db).await?;
    if removed.rows_affected() == 0 {
        sqlx::query("INSERT INTO giveaway_entries (giveaway_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING").bind(gid).bind(u.id).execute(&st.db).await?;
    }
    let v = giveaway_json(&st, gid, u.id).await?;
    giveaway_update(&st, sid, gid, json!({ "id": gid, "entries": v["entries"] })).await?;
    Ok(Json(v))
}

async fn end_giveaway(State(st): State<AppState>, u: AuthUser, Path(gid): Path<i64>) -> ApiResult<Json<Value>> {
    let (_, p, host, ended) = giveaway_access(&st, gid, u.id).await?;
    if host != Some(u.id) && p & (perm::MANAGE_EVENTS | perm::MANAGE_SERVER) == 0 {
        return Err(AppError::forbidden("Permission insuffisante"));
    }
    if ended {
        return Err(AppError::bad_request("Ce giveaway est déjà terminé"));
    }
    draw(&st, gid, false).await?;
    Ok(Json(giveaway_json(&st, gid, u.id).await?))
}

async fn reroll_giveaway(State(st): State<AppState>, u: AuthUser, Path(gid): Path<i64>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "giveaway")?;
    let (_, p, host, ended) = giveaway_access(&st, gid, u.id).await?;
    if host != Some(u.id) && p & (perm::MANAGE_EVENTS | perm::MANAGE_SERVER) == 0 {
        return Err(AppError::forbidden("Permission insuffisante"));
    }
    if !ended {
        return Err(AppError::bad_request("Le giveaway n'est pas encore terminé"));
    }
    draw(&st, gid, true).await?;
    Ok(Json(giveaway_json(&st, gid, u.id).await?))
}

/// Tire les gagnants parmi les participants encore membres du serveur et l'annonce.
async fn draw(st: &AppState, gid: i64, reroll: bool) -> ApiResult<()> {
    let row: Option<(i64, i64, i32)> = if reroll {
        sqlx::query_as("SELECT server_id, channel_id, winners FROM giveaways WHERE id = $1 AND ended").bind(gid).fetch_optional(&st.db).await?
    } else {
        // Un seul tirage même si la tâche périodique et un « Terminer » arrivent en même temps.
        sqlx::query_as("UPDATE giveaways SET ended = TRUE WHERE id = $1 AND NOT ended RETURNING server_id, channel_id, winners")
            .bind(gid)
            .fetch_optional(&st.db)
            .await?
    };
    let Some((sid, cid, n)) = row else { return Ok(()) };
    // Relance : les gagnants précédents passent en dernier, pour qu'un autre participant soit tiré
    // quand il y en a assez ; sinon (un seul participant) le même peut regagner.
    let previous: Vec<i64> = if reroll {
        sqlx::query_scalar("SELECT COALESCE(winner_ids, '{}') FROM giveaways WHERE id = $1").bind(gid).fetch_one(&st.db).await?
    } else {
        Vec::new()
    };
    let winners: Vec<i64> = sqlx::query_scalar(
        "SELECT e.user_id FROM giveaway_entries e JOIN server_members m ON m.server_id = $2 AND m.user_id = e.user_id
         WHERE e.giveaway_id = $1 ORDER BY (e.user_id = ANY($4)), random() LIMIT $3",
    )
    .bind(gid)
    .bind(sid)
    .bind(n as i64)
    .bind(&previous)
    .fetch_all(&st.db)
    .await?;
    sqlx::query("UPDATE giveaways SET winner_ids = $2 WHERE id = $1").bind(gid).bind(&winners).execute(&st.db).await?;
    let list = winners.iter().map(|w| w.to_string()).collect::<Vec<_>>().join(",");
    messaging::post_system_message(st, cid, &format!("[[giveaway-end:{gid}:{list}]]"), winners.clone()).await?;
    giveaway_update(st, sid, gid, json!({ "id": gid, "ended": true, "winner_ids": winners })).await?;
    Ok(())
}

/// Tâche périodique : tire les giveaways arrivés à échéance.
pub async fn tick(st: &AppState) {
    expire_ranks(st).await;
    honor::tick(st).await;
    let due: Vec<i64> = sqlx::query_scalar("SELECT id FROM giveaways WHERE NOT ended AND ends_at <= now() LIMIT 20")
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
    for gid in due {
        if let Err(e) = draw(st, gid, false).await {
            tracing::warn!("tirage du giveaway {gid} : {e:?}");
        }
    }
}

// ------------------------------------------------------------------ Signalements : dossier et ticket

/// Après un signalement : fige le profil de la personne visée et ses 100 derniers messages
/// (sur le serveur d'origine, ou dans la conversation du message signalé), puis le range
/// dans la file du serveur si la personne l'a choisi.
#[allow(clippy::too_many_arguments)]
pub async fn attach_report(st: &AppState, report_id: i64, reporter: i64, target_type: &str, target_id: i64, server_id: Option<i64>, reason: &str, to_server: bool, velox: bool) {
    let res: ApiResult<()> = async {
        // Personne visée et salon d'origine (pour un message).
        let (target_user, msg_channel): (Option<i64>, Option<i64>) = match target_type {
            "user" => (Some(target_id), None),
            "message" => sqlx::query_as::<_, (Option<i64>, Option<i64>)>("SELECT author_id, channel_id FROM messages WHERE id = $1")
                .bind(target_id)
                .fetch_optional(&st.db)
                .await?
                .unwrap_or((None, None)),
            _ => (None, None),
        };
        let Some(tu) = target_user else { return Ok(()) };
        // Message signalé : le signaleur doit pouvoir lire ce salon, sinon pas de dossier ni de ticket
        // (sinon on pourrait figer, puis exporter, les messages d'une conversation inaccessible).
        if let Some(c) = msg_channel {
            if messaging::channel_ctx(st, reporter, c).await.is_err() {
                return Ok(());
            }
        }
        // Le serveur doit être celui du signaleur (pas d'accès à un serveur dont il n'est pas membre).
        let mut sid = match server_id {
            Some(s) if servers::member_perms(st, s, reporter).await?.is_some() => Some(s),
            _ => None,
        };
        if sid.is_none() {
            if let Some(c) = msg_channel {
                sid = sqlx::query_scalar("SELECT server_id FROM channels WHERE id = $1").bind(c).fetch_optional(&st.db).await?.flatten();
            }
        }
        let profile: Value = sqlx::query_scalar(
            "SELECT jsonb_build_object('id', u.id, 'username', u.username, 'display_name', u.display_name, 'avatar_url', u.avatar_url,
                'banner_url', u.banner_url, 'bio', u.bio, 'accent_color', u.accent_color, 'profile_style', u.profile_style,
                'custom_status', u.custom_status_text, 'created_at', u.created_at, 'level', u.level, 'messages_sent', u.messages_sent,
                'nickname', (SELECT nickname FROM server_members WHERE server_id = $2 AND user_id = u.id),
                'joined_at', (SELECT joined_at FROM server_members WHERE server_id = $2 AND user_id = u.id),
                'roles', (SELECT coalesce(jsonb_agg(r.name ORDER BY r.position DESC), '[]'::jsonb) FROM member_roles mr JOIN roles r ON r.id = mr.role_id
                          WHERE mr.server_id = $2 AND mr.user_id = u.id))
             FROM users u WHERE u.id = $1",
        )
        .bind(tu)
        .bind(sid)
        .fetch_one(&st.db)
        .await?;
        // 100 derniers messages : sur le serveur (hors tickets), sinon dans la conversation du message signalé.
        let messages: Value = sqlx::query_scalar(
            "SELECT coalesce(jsonb_agg(x ORDER BY x.id), '[]'::jsonb) FROM (
                SELECT m.id, m.channel_id, c.name AS channel_name, m.created_at, m.edited_at, m.encrypted,
                       CASE WHEN m.encrypted THEN NULL ELSE m.content END AS content,
                       CASE WHEN m.encrypted THEN '[]'::jsonb ELSE m.attachments END AS attachments
                FROM messages m JOIN channels c ON c.id = m.channel_id
                WHERE m.author_id = $1 AND m.kind <> 'system'
                  AND (($2::bigint IS NOT NULL AND c.server_id = $2
                        AND NOT EXISTS(SELECT 1 FROM channels t WHERE t.id IN (c.id, c.parent_channel_id) AND t.is_ticket))
                       OR ($2::bigint IS NULL AND m.channel_id = $3))
                ORDER BY m.id DESC LIMIT 100) x",
        )
        .bind(tu)
        .bind(sid)
        .bind(msg_channel)
        .fetch_one(&st.db)
        .await?;
        let snapshot = json!({ "profile": profile, "messages": messages, "taken_at": chrono::Utc::now() });
        sqlx::query("UPDATE reports SET server_id = $2, target_user_id = $3, snapshot = $4 WHERE id = $1")
            .bind(report_id)
            .bind(sid)
            .bind(tu)
            .bind(&snapshot)
            .execute(&st.db)
            .await?;
        // La personne a choisi l'équipe du serveur (ou cas grave venu d'un serveur) : rangé dans la file du serveur.
        if let (Some(sid), true) = (sid, to_server) {
            let kind = if target_type == "message" { "message" } else { "user" };
            crate::moderation::reports::attach(st, report_id, sid, kind, target_id, tu, msg_channel, reason, velox).await?;
        }
        Ok(())
    }
    .await;
    if let Err(e) = res {
        tracing::warn!("dossier du signalement {report_id} : {e:?}");
    }
}

/// Dossier d'un signalement : Owner de Zouplin, ou modération (gérer les messages) du serveur concerné.
async fn report_evidence(State(st): State<AppState>, u: AuthUser, Path(rid): Path<i64>) -> ApiResult<Json<Value>> {
    let row: Option<(Option<i64>, Value)> = sqlx::query_scalar::<_, Value>(
        "SELECT jsonb_build_object('id', r.id, 'reason', r.reason, 'details', r.details, 'status', r.status, 'created_at', r.created_at,
            'target_type', r.target_type, 'target_id', r.target_id, 'server_id', r.server_id, 'reporter_id', r.reporter_id,
            'snapshot', r.snapshot) FROM reports r WHERE r.id = $1",
    )
    .bind(rid)
    .fetch_optional(&st.db)
    .await?
    .map(|v| (v["server_id"].as_i64(), v));
    let (sid, mut v) = row.ok_or_else(|| AppError::not_found("Signalement introuvable"))?;
    let allowed = u.is_owner()
        || match sid {
            Some(s) => servers::member_perms(&st, s, u.id).await?.is_some_and(|p| p & perm::MANAGE_MESSAGES != 0),
            None => false,
        };
    if !allowed {
        return Err(AppError::forbidden("Réservé à la modération"));
    }
    // Le serveur ne sait jamais qui a signalé.
    if !u.is_owner() {
        v["reporter_id"] = Value::Null;
    }
    // Un modérateur ne voit que les messages des salons auxquels il a lui-même accès.
    if !u.is_owner() {
        if let Some(list) = v["snapshot"]["messages"].as_array().cloned() {
            let mut seen: std::collections::HashMap<i64, bool> = std::collections::HashMap::new();
            let mut kept = Vec::with_capacity(list.len());
            for m in list {
                let Some(cid) = m["channel_id"].as_i64() else { continue };
                let ok = match seen.get(&cid) {
                    Some(b) => *b,
                    None => {
                        // Salon supprimé depuis : la preuve reste visible ; sinon il faut y avoir accès.
                        let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channels WHERE id = $1)").bind(cid).fetch_one(&st.db).await?;
                        let b = !exists || crate::messaging::channel_ctx(&st, u.id, cid).await.is_ok();
                        seen.insert(cid, b);
                        b
                    }
                };
                if ok {
                    kept.push(m);
                }
            }
            v["snapshot"]["messages"] = Value::Array(kept);
        }
    }
    Ok(Json(v))
}

/// Transcript d'un ticket fermé : auteur du ticket, créateur du serveur ou rôles choisis pour les tickets.
async fn get_transcript(State(st): State<AppState>, u: AuthUser, Path(tid): Path<i64>) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar("SELECT to_jsonb(t) FROM ticket_transcripts t WHERE id = $1").bind(tid).fetch_optional(&st.db).await?;
    let v = v.ok_or_else(|| AppError::not_found("Transcript introuvable"))?;
    let sid = v["server_id"].as_i64().unwrap_or(0);
    // Auteur du ticket : seulement s'il est toujours membre du serveur.
    let p = servers::member_perms(&st, sid, u.id).await?;
    let is_author = v["owner_id"].as_i64() == Some(u.id) && p.is_some();
    if !is_author && !(p.is_some() && ticket_staff(&st, sid, u.id).await?) && !u.is_owner() {
        return Err(AppError::forbidden("Réservé à l'auteur du ticket, au créateur du serveur et aux rôles choisis pour les tickets"));
    }
    Ok(Json(v))
}

// ------------------------------------------------------------------ Fils automatiques

/// Config : {"channels": [id, …]}. Chaque message d'un de ces salons reçoit son propre fil,
/// nommé d'après le début du message (ou « Discussion de X »).
pub async fn auto_thread(st: &AppState, server_id: i64, channel_id: i64, user_id: i64, message_id: i64, text: &str) {
    let Some(cfg) = config(st, server_id, "autothread").await else { return };
    let listed = cfg["channels"].as_array().is_some_and(|a| a.iter().any(|c| c.as_i64() == Some(channel_id)));
    if !listed {
        return;
    }
    let Ok(ctx) = messaging::channel_ctx(st, user_id, channel_id).await else { return };
    if ctx.kind != "text" && ctx.kind != "announcement" {
        return;
    }
    // Retire mentions, emojis personnalisés et liens pour garder un titre lisible.
    let first = text.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with("[[")).unwrap_or("");
    let cleaned: String = first
        .split_whitespace()
        .filter(|w| !w.starts_with("<@") && !w.starts_with("<#") && !w.starts_with("<:") && !w.starts_with("http"))
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| !"*_~`|>#".contains(*c))
        .collect();
    let cleaned = cleaned.trim();
    let name: String = if cleaned.is_empty() {
        let who: Option<String> = sqlx::query_scalar("SELECT coalesce(display_name, username) FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_optional(&st.db)
            .await
            .ok()
            .flatten();
        format!("Discussion de {}", who.unwrap_or_else(|| "membre".into()))
    } else if cleaned.chars().count() > 60 {
        format!("{}…", cleaned.chars().take(60).collect::<String>().trim_end())
    } else {
        cleaned.to_string()
    };
    let _ = messaging::make_thread(st, &ctx, message_id, user_id, &name, None).await;
}

// ------------------------------------------------------------------ Rôles par réaction

/// Permissions qu'un menu de rôles ne peut jamais distribuer.
pub(crate) const ROLE_MENU_FORBIDDEN: i64 = perm::ADMINISTRATOR
    | perm::MANAGE_SERVER
    | perm::MANAGE_ROLES
    | perm::MANAGE_CHANNELS
    | perm::MANAGE_MESSAGES
    | perm::KICK_MEMBERS
    | perm::BAN_MEMBERS
    | perm::VIEW_AUDIT_LOG
    | perm::MANAGE_EVENTS
    | perm::MANAGE_EMOJIS
    | perm::MANAGE_NICKNAMES
    | perm::MENTION_EVERYONE;

#[derive(Deserialize)]
struct RoleMenuEntry {
    emoji: String,
    role_id: i64,
}

#[derive(Deserialize)]
struct NewRoleMenu {
    channel_id: i64,
    #[serde(default)]
    title: String,
    entries: Vec<RoleMenuEntry>,
}

/// Publie un menu de rôles : message `[[rolemenu]]` (titre puis une ligne « emoji id_rôle » par choix)
/// et l'enregistre dans la config du bot `roles` (activé au passage).
async fn create_role_menu(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<NewRoleMenu>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_ROLES).await?;
    if r.entries.is_empty() || r.entries.len() > 20 {
        return Err(AppError::bad_request("Entre 1 et 20 rôles par menu"));
    }
    let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channels WHERE id = $1 AND server_id = $2 AND kind IN ('text','announcement') AND NOT is_ticket)")
        .bind(r.channel_id)
        .bind(id)
        .fetch_one(&st.db)
        .await?;
    if !ok {
        return Err(AppError::bad_request("Salon invalide"));
    }
    if messaging::announce_channel(&st, id, Some(r.channel_id), u.id).await.is_none() {
        return Err(AppError::forbidden("Vous ne pouvez pas écrire dans ce salon"));
    }
    let top = servers::top_role_position(&st, id, u.id).await?;
    let mut seen = std::collections::HashSet::new();
    for e in &r.entries {
        if e.emoji.trim().is_empty() || e.emoji.chars().count() > 64 || e.emoji.contains(char::is_whitespace) {
            return Err(AppError::bad_request("Emoji invalide"));
        }
        if !seen.insert(e.emoji.clone()) {
            return Err(AppError::bad_request("Chaque emoji ne peut servir qu'une fois"));
        }
        let role: Option<(i64, bool, i32)> = sqlx::query_as("SELECT permissions, is_default, position FROM roles WHERE id = $1 AND server_id = $2")
            .bind(e.role_id)
            .bind(id)
            .fetch_optional(&st.db)
            .await?;
        match role {
            None => return Err(AppError::bad_request("Rôle introuvable")),
            Some((_, true, _)) => return Err(AppError::bad_request("Le rôle par défaut ne peut pas être distribué")),
            Some((p, _, _)) if p & ROLE_MENU_FORBIDDEN != 0 => {
                return Err(AppError::bad_request("Ce rôle a des permissions de modération : il ne peut pas être distribué par réaction"))
            }
            Some((_, _, pos)) if pos >= top => {
                return Err(AppError::forbidden("Vous ne pouvez distribuer que des rôles inférieurs au vôtre"))
            }
            _ => {}
        }
    }
    let title: String = r.title.trim().replace('\n', " ").chars().take(200).collect();
    let mut text = format!("[[rolemenu]]\n{}", if title.is_empty() { "Choisissez vos rôles" } else { &title });
    for e in &r.entries {
        text.push_str(&format!("\n{} {}", e.emoji, e.role_id));
    }
    let mid = messaging::post_system_message_id(&st, r.channel_id, &text, vec![]).await?;
    let mut cfg = config_any(&st, id, "roles").await.unwrap_or(json!({}));
    if !cfg.is_object() {
        cfg = json!({});
    }
    let menus = cfg["menus"].as_array().cloned().unwrap_or_default();
    let mut menus: Vec<Value> = menus.into_iter().rev().take(49).collect::<Vec<_>>().into_iter().rev().collect();
    menus.push(json!({
        "message_id": mid,
        "channel_id": r.channel_id,
        "entries": r.entries.iter().map(|e| json!({"emoji": e.emoji, "role_id": e.role_id})).collect::<Vec<_>>(),
    }));
    cfg["menus"] = Value::Array(menus);
    sqlx::query(
        "INSERT INTO server_bots (server_id, bot, enabled, config) VALUES ($1,'roles',true,$2)
         ON CONFLICT (server_id, bot) DO UPDATE SET enabled = true, config = EXCLUDED.config",
    )
    .bind(id)
    .bind(&cfg)
    .execute(&st.db)
    .await?;
    servers::audit(&st, id, u.id, "role_menu_create", "message", Some(mid), json!({ "channel_id": r.channel_id })).await;
    Ok(Json(json!({ "message_id": mid })))
}

/// Configuration d'un bot, activé ou non.
async fn config_any(st: &AppState, server_id: i64, bot: &str) -> Option<Value> {
    sqlx::query_scalar("SELECT config FROM server_bots WHERE server_id = $1 AND bot = $2")
        .bind(server_id)
        .bind(bot)
        .fetch_optional(&st.db)
        .await
        .ok()
        .flatten()
}

/// Réaction ajoutée ou retirée : donne ou reprend le rôle associé si le message est un menu de rôles.
pub async fn on_reaction(st: &AppState, server_id: i64, message_id: i64, user_id: i64, emoji: &str, added: bool) {
    honor::on_reaction(st, server_id, message_id, emoji).await;
    let Some(cfg) = config(st, server_id, "roles").await else { return };
    let Some(menu) = cfg["menus"].as_array().and_then(|m| m.iter().find(|x| x["message_id"].as_i64() == Some(message_id))) else { return };
    let Some(role) = menu["entries"].as_array().and_then(|es| es.iter().find(|e| e["emoji"].as_str() == Some(emoji))).and_then(|e| e["role_id"].as_i64()) else {
        return;
    };
    let res = if added {
        // Revérifié à chaque fois : un rôle devenu « modérateur » depuis la création du menu n'est plus distribué.
        sqlx::query(
            "INSERT INTO member_roles (server_id, user_id, role_id)
             SELECT $1, $2, id FROM roles WHERE id = $3 AND server_id = $1 AND NOT is_default AND permissions & $4 = 0
               AND EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2)
             ON CONFLICT DO NOTHING",
        )
        .bind(server_id)
        .bind(user_id)
        .bind(role)
        .bind(ROLE_MENU_FORBIDDEN)
        .execute(&st.db)
        .await
    } else {
        sqlx::query("DELETE FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id = $3")
            .bind(server_id)
            .bind(user_id)
            .bind(role)
            .execute(&st.db)
            .await
    };
    if res.is_ok_and(|r| r.rows_affected() > 0) {
        servers::broadcast_server(st, server_id, event("MEMBER_UPDATE", json!({ "server_id": server_id, "user_id": user_id }))).await;
    }
}
