//! Serveurs communautaires : serveur officiel à adhésion automatique, découverte,
//! salons & catégories, rôles et permissions, invitations, bienvenue, bannissements,
//! journal d'audit infalsifiable (chaîne de hachage), événements, emojis & stickers.

pub mod agenda;
pub mod announce;
pub mod applications;
pub mod backups;
pub mod calm;
pub mod counters;
pub mod duels;
pub mod forms;
pub mod invite_stats;
pub mod pages;
pub mod reviews;
pub mod seasons;
pub mod timed_roles;
pub mod tournaments;

use axum::{
    extract::{Path, Query, State},
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::{event, notify},
    security::crypto,
    state::AppState,
    users::{self, MINI_USER_SQL},
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .merge(agenda::routes())
        .merge(announce::routes())
        .merge(calm::routes())
        .merge(duels::routes())
        .merge(forms::routes())
        .merge(tournaments::routes())
        .merge(applications::routes())
        .merge(backups::routes())
        .merge(invite_stats::routes())
        .merge(reviews::routes())
        .merge(seasons::routes())
        .merge(counters::routes())
        .merge(pages::routes())
        .merge(timed_roles::routes())
        .route("/servers", get(my_servers).post(create_server))
        .route("/discover", get(discover))
        .route("/servers/{id}", get(get_server).patch(update_server).delete(delete_server))
        .route("/servers/{id}/join", post(join_public))
        .route("/servers/{id}/leave", post(leave_server))
        .route("/servers/{id}/accept-rules", post(accept_rules))
        .route("/servers/{id}/members", get(list_members))
        .route("/servers/{id}/members/{uid}", patch(update_member).delete(kick_member))
        .route("/servers/{id}/bans", get(list_bans).post(ban_member))
        .route("/servers/{id}/bans/{uid}", delete(unban_member))
        .route("/servers/{id}/roles", post(create_role))
        .route("/servers/{id}/roles/{rid}", patch(update_role).delete(delete_role))
        .route("/servers/{id}/roles-order", axum::routing::put(reorder_roles))
        .route("/servers/{id}/channels-order", axum::routing::put(reorder_channels))
        .route("/servers/{id}/categories", post(create_category))
        .route("/servers/{id}/categories/{cid}", patch(update_category).delete(delete_category))
        .route("/servers/{id}/channels", post(create_channel))
        .route("/servers/{id}/channels/{cid}", patch(update_channel).delete(delete_channel))
        .route("/servers/{id}/channels/{cid}/permissions", put(set_overwrites))
        .route("/servers/{id}/invites", get(list_invites).post(create_invite))
        .route("/servers/{id}/invite-user", post(invite_user))
        .route("/invites/{code}", get(preview_invite).delete(delete_invite))
        .route("/invites/{code}/join", post(join_invite))
        .route("/servers/{id}/emojis", get(list_emojis).post(create_emoji))
        .route("/servers/{id}/emojis/{eid}", delete(delete_emoji))
        .route("/emojis/{eid}", get(get_emoji))
        .route("/emojis/{eid}/image", get(emoji_image))
        .route("/servers/{id}/audit-logs", get(audit_logs))
        .route("/servers/{id}/events", get(list_events).post(create_event))
        .route("/servers/{id}/events/{eid}", patch(update_event).delete(delete_event))
        .route("/servers/{id}/events/{eid}/interest", post(add_interest).delete(remove_interest))
}

// ------------------------------------------------------------------ Permissions

pub mod perm {
    pub const VIEW_CHANNELS: i64 = 1 << 0;
    pub const SEND_MESSAGES: i64 = 1 << 1;
    pub const MANAGE_MESSAGES: i64 = 1 << 2;
    pub const MANAGE_CHANNELS: i64 = 1 << 3;
    pub const MANAGE_ROLES: i64 = 1 << 4;
    pub const KICK_MEMBERS: i64 = 1 << 5;
    pub const BAN_MEMBERS: i64 = 1 << 6;
    pub const ADMINISTRATOR: i64 = 1 << 7;
    pub const MENTION_EVERYONE: i64 = 1 << 8;
    pub const ATTACH_FILES: i64 = 1 << 9;
    pub const CONNECT: i64 = 1 << 10;
    pub const SPEAK: i64 = 1 << 11;
    pub const VIDEO: i64 = 1 << 12;
    pub const MANAGE_SERVER: i64 = 1 << 13;
    pub const VIEW_AUDIT_LOG: i64 = 1 << 14;
    pub const MANAGE_EVENTS: i64 = 1 << 15;
    pub const MANAGE_EMOJIS: i64 = 1 << 16;
    pub const ADD_REACTIONS: i64 = 1 << 17;
    pub const CREATE_THREADS: i64 = 1 << 18;
    pub const PIN_MESSAGES: i64 = 1 << 19;
    pub const CREATE_INVITES: i64 = 1 << 20;
    pub const MANAGE_NICKNAMES: i64 = 1 << 21;
    /// Salons de notes : créer une note, modifier le contenu, commenter, supprimer, gérer
    /// (tags, déplacement, renommage, commentaires des autres).
    pub const CREATE_NOTES: i64 = 1 << 22;
    pub const EDIT_NOTES: i64 = 1 << 23;
    pub const COMMENT_NOTES: i64 = 1 << 24;
    pub const DELETE_NOTES: i64 = 1 << 25;
    pub const MANAGE_NOTES: i64 = 1 << 26;
    /// Salons de projet : créer des tâches (et modifier les siennes), modifier et déplacer toutes les
    /// tâches, gérer le projet (colonnes, suppression des tâches des autres).
    pub const CREATE_TASKS: i64 = 1 << 27;
    pub const EDIT_TASKS: i64 = 1 << 28;
    pub const MANAGE_PROJECTS: i64 = 1 << 29;
    pub const ALL: i64 = (1 << 30) - 1;
    pub const DEFAULT: i64 = VIEW_CHANNELS
        | SEND_MESSAGES
        | ATTACH_FILES
        | CONNECT
        | SPEAK
        | VIDEO
        | ADD_REACTIONS
        | CREATE_THREADS
        | CREATE_INVITES
        | COMMENT_NOTES;
    pub const MODERATOR: i64 = DEFAULT
        | MANAGE_MESSAGES
        | KICK_MEMBERS
        | BAN_MEMBERS
        | VIEW_AUDIT_LOG
        | PIN_MESSAGES
        | MANAGE_EVENTS
        | MANAGE_NICKNAMES
        | MENTION_EVERYONE;
}

/// Permissions effectives d'un membre (aucune tant que l'accueil obligatoire n'a pas de réponse). `None` si l'utilisateur n'est pas membre.
pub async fn member_perms(st: &AppState, server_id: i64, user_id: i64) -> ApiResult<Option<i64>> {
    let row: Option<(i64, i64, String)> = sqlx::query_as(
        "SELECT s.owner_id,
            COALESCE((SELECT bit_or(r.permissions) FROM roles r WHERE r.server_id = s.id AND r.is_default), 0)
          | COALESCE((SELECT bit_or(r.permissions) FROM member_roles mr JOIN roles r ON r.id = mr.role_id
                      WHERE mr.server_id = s.id AND mr.user_id = $2), 0),
            CASE WHEN EXISTS(SELECT 1 FROM member_quarantine q WHERE q.server_id = s.id AND q.user_id = $2) THEN 'quarantine' ELSE m.onboarding END
         FROM servers s JOIN server_members m ON m.server_id = s.id AND m.user_id = $2
         WHERE s.id = $1",
    )
    .bind(server_id)
    .bind(user_id)
    .fetch_optional(&st.db)
    .await?;
    Ok(row.map(|(owner, p, welcome)| {
        if owner != user_id && welcome == "quarantine" {
            // Quarantaine : aucun droit, sauf dans le salon choisi (fonction SQL `channel_perms`).
            0
        } else if owner == user_id || p & perm::ADMINISTRATOR != 0 {
            perm::ALL
        } else if welcome == "required" {
            0
        } else {
            p
        }
    }))
}

/// Le salon a-t-il des permissions à lui (dérogations, ou salon saisonnier fermé) ?
pub async fn has_overwrites(st: &AppState, channel_id: i64) -> ApiResult<bool> {
    Ok(sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channel_overwrites WHERE channel_id = $1) OR EXISTS(SELECT 1 FROM channels WHERE id = $1 AND season_closed) OR EXISTS(SELECT 1 FROM member_quarantine WHERE channel_id = $1)").bind(channel_id).fetch_one(&st.db).await?)
}

/// Permissions effectives d'un membre dans un salon (fonction SQL `channel_perms`).
pub async fn channel_perms(st: &AppState, server_id: i64, channel_id: i64, user_id: i64) -> ApiResult<i64> {
    Ok(sqlx::query_scalar("SELECT channel_perms($1, $2, $3)").bind(server_id).bind(channel_id).bind(user_id).fetch_one(&st.db).await?)
}

/// Membres qui voient un salon (tous si `channel` vaut None ou si le salon n'a pas de dérogation).
pub async fn channel_audience(st: &AppState, server_id: i64, channel: Option<i64>) -> ApiResult<Vec<i64>> {
    match channel {
        Some(cid) if has_overwrites(st, cid).await? => Ok(sqlx::query_scalar(
            "SELECT user_id FROM server_members WHERE server_id = $1 AND channel_perms($1, $2, user_id) & 1 <> 0",
        )
        .bind(server_id)
        .bind(cid)
        .fetch_all(&st.db)
        .await?),
        // Sans dérogation : les rôles de base décident (1 = voir les salons, 128 = administrateur).
        _ => Ok(sqlx::query_scalar(
            "SELECT m.user_id FROM server_members m JOIN servers s ON s.id = m.server_id
             WHERE m.server_id = $1
               AND (s.owner_id = m.user_id
                    OR (m.onboarding <> 'required' AND EXISTS(SELECT 1 FROM roles r WHERE r.server_id = $1 AND r.is_default AND r.permissions & 129 <> 0))
                    OR EXISTS(SELECT 1 FROM member_roles mr JOIN roles r ON r.id = mr.role_id
                              WHERE mr.server_id = $1 AND mr.user_id = m.user_id
                                AND r.permissions & (CASE WHEN m.onboarding = 'required' THEN 128 ELSE 129 END) <> 0))
               AND (s.owner_id = m.user_id OR NOT EXISTS(SELECT 1 FROM member_quarantine q WHERE q.server_id = $1 AND q.user_id = m.user_id))",
        )
        .bind(server_id)
        .fetch_all(&st.db)
        .await?),
    }
}

pub async fn require_perm(st: &AppState, server_id: i64, user_id: i64, needed: i64) -> ApiResult<i64> {
    let p = member_perms(st, server_id, user_id)
        .await?
        .ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    if p & needed != needed {
        return Err(AppError::forbidden("Permission insuffisante"));
    }
    Ok(p)
}

/// Comme `require_perm`, mais évalué dans un salon : dérogations comprises, et il faut voir le salon.
/// Renvoie les permissions effectives dans ce salon.
pub async fn require_channel_perm(st: &AppState, server_id: i64, channel_id: i64, user_id: i64, needed: i64) -> ApiResult<i64> {
    let p = require_perm(st, server_id, user_id, needed).await?;
    // Un fil hérite des dérogations de son salon parent (comme dans `channel_ctx`).
    let root: Option<i64> = sqlx::query_scalar("SELECT COALESCE(parent_channel_id, id) FROM channels WHERE id = $1 AND server_id = $2")
        .bind(channel_id)
        .bind(server_id)
        .fetch_optional(&st.db)
        .await?;
    let root = root.ok_or_else(|| AppError::not_found("Salon introuvable"))?;
    // Ticket : réservé à son auteur, au créateur du serveur et aux rôles choisis (comme dans `channel_ctx`).
    let ticket: Option<i64> = sqlx::query_scalar("SELECT CASE WHEN is_ticket THEN COALESCE(ticket_owner, -1) END FROM channels WHERE id = $1").bind(root).fetch_one(&st.db).await?;
    if ticket.is_some_and(|o| o != user_id) && !crate::bots::ticket_staff(st, server_id, user_id).await? {
        return Err(AppError::forbidden("Accès refusé à ce salon"));
    }
    if p == perm::ALL {
        return Ok(p);
    }
    let cp = channel_perms(st, server_id, root, user_id).await?;
    let want = needed | perm::VIEW_CHANNELS;
    if cp & want != want {
        return Err(AppError::forbidden("Permission insuffisante dans ce salon"));
    }
    Ok(cp)
}

/// Position du rôle le plus élevé d'un membre (le propriétaire est au-dessus de tout).
pub async fn top_role_position(st: &AppState, server_id: i64, user_id: i64) -> ApiResult<i32> {
    let (owner,): (i64,) = sqlx::query_as("SELECT owner_id FROM servers WHERE id = $1").bind(server_id).fetch_one(&st.db).await?;
    if owner == user_id {
        return Ok(i32::MAX);
    }
    let p: Option<i32> = sqlx::query_scalar(
        "SELECT max(r.position) FROM member_roles mr JOIN roles r ON r.id = mr.role_id WHERE mr.server_id = $1 AND mr.user_id = $2",
    )
    .bind(server_id)
    .bind(user_id)
    .fetch_one(&st.db)
    .await?;
    Ok(p.unwrap_or(0))
}

async fn member_ids(st: &AppState, server_id: i64) -> ApiResult<Vec<i64>> {
    Ok(sqlx::query_scalar("SELECT user_id FROM server_members WHERE server_id = $1").bind(server_id).fetch_all(&st.db).await?)
}

pub async fn broadcast_server(st: &AppState, server_id: i64, ev: Value) {
    if let Ok(ids) = member_ids(st, server_id).await {
        st.hub.send_users(&ids, &ev);
    }
    crate::features::botapi::forward_events(st, server_id, None, &ev);
    // Membres, rôles ou dérogations modifiés : on retire du vocal ceux qui n'y ont plus accès.
    if matches!(ev["t"].as_str(), Some("SERVER_UPDATE" | "MEMBER_LEAVE" | "MEMBER_UPDATE")) && st.voice.total_participants() > 0 {
        let st2 = st.clone();
        tokio::spawn(async move { crate::voice::revalidate(&st2, Some(server_id)).await });
    }
}

// ------------------------------------------------------------------ Journal d'audit (chaîne de hachage)

pub async fn audit(
    st: &AppState,
    server_id: i64,
    actor_id: i64,
    action: &str,
    target_type: &str,
    target_id: Option<i64>,
    details: Value,
) {
    let res: ApiResult<()> = async {
        let mut tx = st.db.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(4242, $1::int)").bind((server_id % i32::MAX as i64) as i32).execute(&mut *tx).await?;
        let prev: Option<String> =
            sqlx::query_scalar("SELECT hash FROM audit_logs WHERE server_id = $1 ORDER BY id DESC LIMIT 1")
                .bind(server_id)
                .fetch_optional(&mut *tx)
                .await?;
        let prev = prev.unwrap_or_else(|| "0".repeat(64));
        let now = Utc::now();
        let hash = audit_hash(&prev, server_id, actor_id, action, target_type, target_id, &details, &now);
        sqlx::query(
            "INSERT INTO audit_logs (server_id, actor_id, action, target_type, target_id, details, prev_hash, hash, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        )
        .bind(server_id)
        .bind(actor_id)
        .bind(action)
        .bind(target_type)
        .bind(target_id)
        .bind(&details)
        .bind(&prev)
        .bind(&hash)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }
    .await;
    if res.is_err() {
        tracing::error!(server_id, action, "échec d'écriture du journal d'audit");
    }
}

#[allow(clippy::too_many_arguments)]
fn audit_hash(prev: &str, server_id: i64, actor: i64, action: &str, tt: &str, tid: Option<i64>, details: &Value, at: &DateTime<Utc>) -> String {
    crypto::sha256_hex(format!(
        "{prev}|{server_id}|{actor}|{action}|{tt}|{}|{details}|{}",
        tid.map(|t| t.to_string()).unwrap_or_default(),
        at.timestamp_micros()
    ))
}

#[derive(sqlx::FromRow)]
struct AuditRow {
    id: i64,
    server_id: i64,
    actor_id: Option<i64>,
    action: String,
    target_type: String,
    target_id: Option<i64>,
    details: Value,
    prev_hash: String,
    hash: String,
    created_at: DateTime<Utc>,
}

async fn audit_logs(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::VIEW_AUDIT_LOG).await?;
    let rows: Vec<AuditRow> = sqlx::query_as("SELECT * FROM audit_logs WHERE server_id = $1 ORDER BY id ASC")
        .bind(id)
        .fetch_all(&st.db)
        .await?;
    // vérification intégrale de la chaîne
    let mut prev = "0".repeat(64);
    let mut intact = true;
    for r in &rows {
        let h = audit_hash(&prev, r.server_id, r.actor_id.unwrap_or(0), &r.action, &r.target_type, r.target_id, &r.details, &r.created_at);
        if r.prev_hash != prev || r.hash != h {
            intact = false;
        }
        prev = r.hash.clone();
    }
    // Personnes citées : auteurs, membres visés et membres mentionnés dans les détails.
    let mut actor_ids: Vec<i64> = rows.iter().filter_map(|r| r.actor_id).collect();
    for r in rows.iter().rev().take(500) {
        if r.target_type == "user" {
            actor_ids.extend(r.target_id);
        }
        for k in ["user_id", "author_id"] {
            actor_ids.extend(r.details[k].as_i64());
        }
    }
    actor_ids.sort_unstable();
    actor_ids.dedup();
    let actors = users::mini_users(&st, &actor_ids).await?;
    // Noms des rôles et salons (y compris supprimés : on garde alors le nom enregistré dans les détails).
    let roles: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_object_agg(id::text, jsonb_build_object('name', name, 'color', color, 'icon', icon, 'icon_url', icon_url)), '{}') FROM roles WHERE server_id = $1",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    let channels: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_object_agg(id::text, jsonb_build_object('name', name, 'kind', kind)), '{}') FROM channels WHERE server_id = $1",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    // Les blocages AutoMod ont leur propre quota : un membre qui en provoque des centaines ne
    // fait pas disparaître les actions de modération.
    let (mut auto_left, mut staff_left) = (150, 500);
    let entries: Vec<Value> = rows
        .iter()
        .rev()
        .filter(|r| {
            let left = if r.action == "automod_block" { &mut auto_left } else { &mut staff_left };
            *left -= 1;
            *left >= 0
        })
        .map(|r| {
            json!({
                "id": r.id, "action": r.action, "target_type": r.target_type, "target_id": r.target_id,
                "details": r.details, "created_at": r.created_at, "hash": r.hash,
                "actor": r.actor_id.and_then(|a| actors.get(&a.to_string()).cloned()),
            })
        })
        .collect();
    Ok(Json(json!({ "chain_intact": intact, "entries": entries, "users": actors, "roles": roles, "channels": channels })))
}

// ------------------------------------------------------------------ Serveur officiel

const OFFICIAL_RULES: &str = "1. Respectez tous les membres : aucun harcèlement, propos haineux ou discriminatoire.\n\
2. Pas de spam, de flood ni de publicité non sollicitée.\n\
3. Aucun contenu illégal, choquant ou NSFW.\n\
4. Ne partagez jamais d'informations personnelles (les vôtres ou celles des autres).\n\
5. Utilisez les salons adaptés à chaque sujet.\n\
6. Les décisions de l'équipe de modération sont à respecter.\n\
7. Signalez tout abus via le menu « Signaler ».";

pub async fn ensure_official_server(st: &AppState, owner_id: i64) -> ApiResult<i64> {
    if let Some(id) = sqlx::query_scalar::<_, i64>("SELECT id FROM servers WHERE is_official LIMIT 1").fetch_optional(&st.db).await? {
        if let Err(e) = upgrade_official_server(st, id, owner_id).await {
            tracing::warn!("mise à niveau du serveur officiel : {e:?}");
        }
        return Ok(id);
    }
    let mut tx = st.db.begin().await?;
    let (sid,): (i64,) = sqlx::query_as(
        "INSERT INTO servers (name, description, owner_id, is_official, is_public, tags, rules, welcome_message)
         VALUES ('Zouplin', 'Le serveur communautaire officiel de Zouplin — annonces, entraide et discussions.', $1, TRUE, TRUE,
                 ARRAY['officiel','communauté','entraide'], $2,
                 'Bienvenue {user} sur **{server}** ! 🎉 Présente-toi dans #présentations et lis les #règles.')
         RETURNING id",
    )
    .bind(owner_id)
    .bind(OFFICIAL_RULES)
    .fetch_one(&mut *tx)
    .await?;

    // rôles
    let roles: &[(&str, &str, i64, i32, bool, bool)] = &[
        ("@everyone", "", perm::DEFAULT, 0, false, true),
        ("Membre", "#9aa4b2", perm::DEFAULT, 1, false, false),
        ("VIP", "#f5c542", perm::DEFAULT | perm::MENTION_EVERYONE, 2, true, false),
        ("Développeur", "#2dd4bf", perm::DEFAULT | perm::PIN_MESSAGES | perm::MANAGE_EMOJIS, 3, true, false),
        ("Modérateur", "#60a5fa", perm::MODERATOR, 4, true, false),
        ("Administrateur", "#f43f5e", perm::ADMINISTRATOR, 5, true, false),
    ];
    for (name, color, p, pos, hoist, def) in roles {
        sqlx::query("INSERT INTO roles (server_id, name, color, permissions, position, hoist, is_default) VALUES ($1,$2,NULLIF($3,''),$4,$5,$6,$7)")
            .bind(sid).bind(name).bind(color).bind(p).bind(pos).bind(hoist).bind(def)
            .execute(&mut *tx).await?;
    }

    // catégories et salons
    let layout: &[(&str, &[(&str, &str, &str)])] = &[
        ("Bienvenue", &[
            ("bienvenue", "text", "Arrivées des nouveaux membres"),
            ("règles", "text", "À lire avant tout"),
            ("annonces", "announcement", "Nouveautés et annonces officielles de Zouplin"),
        ]),
        ("Communauté", &[
            ("général", "text", "Discussions libres"),
            ("présentations", "text", "Présentez-vous à la communauté"),
            ("médias", "text", "Photos, vidéos et créations"),
            ("flammes", "text", "Partagez vos records de flammes 🔥"),
        ]),
        ("Entraide", &[
            ("aide", "text", "Questions sur l'utilisation de Zouplin"),
            ("suggestions", "text", "Proposez vos idées"),
            ("bugs", "text", "Signalez les problèmes rencontrés"),
        ]),
        ("Vocal", &[
            ("Salon vocal", "voice", ""),
            ("Gaming", "voice", ""),
            ("Musique", "voice", ""),
        ]),
    ];
    let mut welcome_channel = None;
    let mut rules_channel = None;
    for (cpos, (cat, chans)) in layout.iter().enumerate() {
        let (cid,): (i64,) = sqlx::query_as("INSERT INTO categories (server_id, name, position) VALUES ($1,$2,$3) RETURNING id")
            .bind(sid).bind(cat).bind(cpos as i32).fetch_one(&mut *tx).await?;
        for (pos, (name, kind, topic)) in chans.iter().enumerate() {
            let (chid,): (i64,) = sqlx::query_as(
                "INSERT INTO channels (server_id, category_id, kind, name, topic, position) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
            )
            .bind(sid).bind(cid).bind(kind).bind(name).bind(topic).bind(pos as i32)
            .fetch_one(&mut *tx).await?;
            if *name == "bienvenue" { welcome_channel = Some(chid); }
            if *name == "règles" { rules_channel = Some(chid); }
        }
    }
    sqlx::query("UPDATE servers SET welcome_channel_id = $2 WHERE id = $1").bind(sid).bind(welcome_channel).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO server_members (server_id, user_id, accepted_rules) VALUES ($1,$2,TRUE)").bind(sid).bind(owner_id).execute(&mut *tx).await?;
    if let Some(rc) = rules_channel {
        sqlx::query("INSERT INTO messages (channel_id, author_id, kind, content, pinned) VALUES ($1,$2,'default',$3,TRUE)")
            .bind(rc).bind(owner_id)
            .bind(format!("# Règles du serveur Zouplin\n\n{OFFICIAL_RULES}"))
            .execute(&mut *tx).await?;
    }
    tx.commit().await?;
    audit(st, sid, owner_id, "server_create", "server", Some(sid), json!({"official": true})).await;
    tracing::info!(server_id = sid, "serveur officiel créé");
    if let Err(e) = upgrade_official_server(st, sid, owner_id).await {
        tracing::warn!("mise à niveau du serveur officiel : {e:?}");
    }
    Ok(sid)
}

/// Mise à niveau idempotente du serveur officiel : rôles avec icônes, emojis de salons,
/// espace publicité en mode lent, détente, emojis et autocollants Zouplin. Ne touche jamais
/// à ce qui a déjà été personnalisé (on ne remplit que les champs vides / éléments absents).
async fn upgrade_official_server(st: &AppState, sid: i64, owner_id: i64) -> ApiResult<()> {
    // Rôles : (nom, couleur, icône, permissions, position, affiché à part)
    let roles: &[(&str, &str, &str, i64, i32, bool)] = &[
        ("Membre", "#9aa4b2", "🌱", perm::DEFAULT, 1, false),
        ("Actif", "#34d399", "⚡", perm::DEFAULT | perm::CREATE_THREADS, 2, false),
        ("Créateur", "#fb7185", "🎬", perm::DEFAULT | perm::CREATE_THREADS, 3, true),
        ("Partenaire", "#a78bfa", "🤝", perm::DEFAULT | perm::CREATE_THREADS, 4, true),
        ("VIP", "#f5c542", "💎", perm::DEFAULT | perm::MENTION_EVERYONE, 5, true),
        ("Développeur", "#2dd4bf", "🛠️", perm::DEFAULT | perm::PIN_MESSAGES | perm::MANAGE_EMOJIS, 6, true),
        ("Modérateur", "#60a5fa", "🛡️", perm::MODERATOR, 7, true),
        ("Administrateur", "#f43f5e", "⚔️", perm::ADMINISTRATOR, 8, true),
        ("Fondateur", "#ffffff", "👑", perm::ADMINISTRATOR, 9, true),
    ];
    for (name, color, icon, p, pos, hoist) in roles {
        // Rôle existant : on ne remplit que l'icône et la couleur manquantes ; sa position (ordre choisi
        // dans les paramètres du serveur) n'est jamais modifiée au redémarrage.
        let r = sqlx::query("UPDATE roles SET icon = COALESCE(icon, $3), color = COALESCE(color, NULLIF($4, '')) WHERE server_id = $1 AND name = $2")
            .bind(sid).bind(name).bind(icon).bind(color).execute(&st.db).await?;
        if r.rows_affected() == 0 {
            sqlx::query("INSERT INTO roles (server_id, name, color, icon, permissions, position, hoist) VALUES ($1,$2,$3,$4,$5,$6,$7)")
                .bind(sid).bind(name).bind(color).bind(icon).bind(p).bind(pos).bind(hoist).execute(&st.db).await?;
        }
    }
    sqlx::query(
        "INSERT INTO member_roles (server_id, user_id, role_id)
         SELECT $1, $2, id FROM roles WHERE server_id = $1 AND name = 'Fondateur'
         AND EXISTS (SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2) ON CONFLICT DO NOTHING",
    )
    .bind(sid).bind(owner_id).execute(&st.db).await?;

    // Nouvelles catégories / salons : (catégorie, position, [(nom, type, sujet, mode lent)])
    let extra: &[(&str, i32, &[(&str, &str, &str, i32)])] = &[
        ("Publicité", 3, &[
            ("pub-serveurs", "text", "Faites la promotion de votre serveur Zouplin. Un message par heure, lien d'invitation obligatoire.", 3600),
            ("pub-réseaux", "text", "Partagez vos réseaux et créations. Un message par heure.", 3600),
            ("partenariats", "announcement", "Les partenaires officiels de Zouplin", 0),
        ]),
        ("Détente", 4, &[
            ("memes", "text", "Humour et memes (mode lent : 30 s)", 30),
            ("jeux", "text", "Parlez de vos jeux du moment", 0),
            ("musique", "text", "Partagez vos sons", 0),
            ("événements", "text", "Soirées, tournois et animations", 0),
        ]),
    ];
    for (cat, cpos, chans) in extra {
        let cid: i64 = match sqlx::query_scalar::<_, i64>("SELECT id FROM categories WHERE server_id = $1 AND name = $2").bind(sid).bind(cat).fetch_optional(&st.db).await? {
            Some(id) => id,
            None => sqlx::query_scalar("INSERT INTO categories (server_id, name, position) VALUES ($1,$2,$3) RETURNING id")
                .bind(sid).bind(cat).bind(cpos).fetch_one(&st.db).await?,
        };
        for (pos, (name, kind, topic, slow)) in chans.iter().enumerate() {
            sqlx::query(
                "INSERT INTO channels (server_id, category_id, kind, name, topic, position, slowmode)
                 SELECT $1,$2,$3,$4,$5,$6,$7 WHERE NOT EXISTS (SELECT 1 FROM channels WHERE server_id = $1 AND name = $4)",
            )
            .bind(sid).bind(cid).bind(kind).bind(name).bind(topic).bind(pos as i32).bind(slow)
            .execute(&st.db).await?;
        }
    }
    // la catégorie Vocal passe en dernier
    sqlx::query("UPDATE categories SET position = 9 WHERE server_id = $1 AND name = 'Vocal' AND position < 9").bind(sid).execute(&st.db).await?;
    // mode lent léger sur le général
    sqlx::query("UPDATE channels SET slowmode = 3 WHERE server_id = $1 AND name = 'général' AND slowmode = 0").bind(sid).execute(&st.db).await?;

    // Emojis de salons (uniquement là où il n'y en a pas)
    let emojis: &[(&str, &str)] = &[
        ("bienvenue", "👋"), ("règles", "📜"), ("annonces", "📢"), ("général", "💬"), ("présentations", "🙋"),
        ("médias", "📸"), ("flammes", "🔥"), ("aide", "🆘"), ("suggestions", "💡"), ("bugs", "🐛"),
        ("pub-serveurs", "📣"), ("pub-réseaux", "🌐"), ("partenariats", "🤝"), ("memes", "😂"), ("jeux", "🎮"),
        ("musique", "🎵"), ("événements", "🎉"), ("Salon vocal", "🔊"), ("Gaming", "🕹️"), ("Musique", "🎧"),
    ];
    for (name, e) in emojis {
        sqlx::query("UPDATE channels SET emoji = $3 WHERE server_id = $1 AND name = $2 AND emoji IS NULL")
            .bind(sid).bind(name).bind(e).execute(&st.db).await?;
    }

    // Emojis et autocollants Zouplin (fichiers fournis dans data/media/official). Les images restent un an
    // en cache : un nouveau dessin doit donc porter un nouveau nom de fichier (ici « _feutre »).
    let pack: &[(&str, &str, &str)] = &[
        ("zouplin", "emoji", "velox_feutre.png"), ("zouplin_feu", "emoji", "velox_feu_feutre.png"), ("gg", "emoji", "gg_feutre.png"),
        ("hype", "emoji", "hype_feutre.png"), ("merci", "emoji", "merci_feutre.png"), ("ok", "emoji", "ok_feutre.png"),
        ("bienvenue", "sticker", "st_bienvenue_feutre.png"), ("gg_wp", "sticker", "st_gg_feutre.png"), ("flamme", "sticker", "st_flamme_feutre.png"),
    ];
    for (name, kind, file) in pack {
        let path = st.cfg.media_dir.join("official").join(file);
        if !path.exists() {
            // copie depuis les ressources livrées avec le serveur (server/assets/official)
            let src = std::path::Path::new("assets/official").join(file);
            let _ = std::fs::create_dir_all(st.cfg.media_dir.join("official"));
            if std::fs::copy(&src, &path).is_err() {
                continue;
            }
        }
        sqlx::query(
            "INSERT INTO emojis (server_id, name, url, kind, creator_id)
             SELECT $1, $2, $3, $4, $5 WHERE NOT EXISTS (SELECT 1 FROM emojis WHERE server_id = $1 AND name = $2 AND kind = $4)",
        )
        .bind(sid).bind(name).bind(format!("/media/official/{file}")).bind(kind).bind(owner_id)
        .execute(&st.db).await?;
        // Remplace l'ancien dessin fourni par Zouplin (jamais une image choisie par l'équipe).
        let before: Vec<String> = ["", "_lievre"].iter().map(|v| format!("/media/official/{}", file.replace("_feutre", v))).collect();
        sqlx::query("UPDATE emojis SET url = $2 WHERE server_id = $1 AND kind = $3 AND url = ANY($4)")
            .bind(sid).bind(format!("/media/official/{file}")).bind(kind).bind(before)
            .execute(&st.db).await?;
    }
    crate::features::shop::refresh_pack_images(st).await;
    Ok(())
}

pub async fn join_official_server(st: &AppState, user_id: i64) -> ApiResult<()> {
    if let Some(sid) = sqlx::query_scalar::<_, i64>("SELECT id FROM servers WHERE is_official LIMIT 1").fetch_optional(&st.db).await? {
        add_member(st, sid, user_id).await?;
    }
    Ok(())
}

/// Ajoute un membre (si absent), attribue le rôle « Membre » du serveur officiel, et publie le message de bienvenue.
pub(crate) async fn add_member(st: &AppState, server_id: i64, user_id: i64) -> ApiResult<bool> {
    let banned: Option<String> = sqlx::query_scalar("SELECT reason FROM server_bans WHERE server_id = $1 AND user_id = $2")
        .bind(server_id).bind(user_id).fetch_optional(&st.db).await?;
    if banned.is_some() {
        return Err(AppError::forbidden("Vous êtes banni de ce serveur"));
    }
    calm::entry_guard(st, server_id, None).await?;
    let sql = format!("INSERT INTO server_members (server_id, user_id, onboarding) VALUES ($1, $2, {}) ON CONFLICT DO NOTHING", crate::features::onboarding::JOIN_STATE_SQL);
    let r = sqlx::query(&sql)
        .bind(server_id).bind(user_id).execute(&st.db).await?;
    if r.rows_affected() == 0 {
        return Ok(false);
    }
    users::check_server_achievements(st, user_id).await;
    // Exclusion temporaire encore valable au moment du départ : réappliquée.
    sqlx::query(
        "UPDATE server_members m SET timeout_until = t.until FROM server_timeouts t
         WHERE m.server_id = $1 AND m.user_id = $2 AND t.server_id = $1 AND t.user_id = $2 AND t.until > now()",
    )
    .bind(server_id).bind(user_id).execute(&st.db).await?;
    sqlx::query("DELETE FROM server_timeouts WHERE server_id = $1 AND user_id = $2").bind(server_id).bind(user_id).execute(&st.db).await?;
    // Rôle d'arrivée (bot `autorole`, configuré dans Paramètres du serveur → Bots).
    crate::bots::on_join(st, server_id, user_id).await;
    Box::pin(sync_plus_role(st, user_id)).await;

    // Le salon de bienvenue n'est utilisé que s'il appartient bien à ce serveur.
    let (name, welcome, wch): (String, String, Option<i64>) =
        sqlx::query_as(
            "SELECT s.name, s.welcome_message, c.id FROM servers s
             LEFT JOIN channels c ON c.id = s.welcome_channel_id AND c.server_id = s.id AND NOT c.is_ticket
             WHERE s.id = $1",
        )
            .bind(server_id).fetch_one(&st.db).await?;
    let user = users::public_user(st, user_id).await?;
    broadcast_server(st, server_id, event("MEMBER_JOIN", json!({"server_id": server_id, "user": user.clone()}))).await;
    crate::webhooks::dispatch(st, server_id, "member_join", json!({"user": user}));
    member_flow(st, server_id, user_id, "join", "").await;
    crate::bots::raid::on_join(st, server_id, user_id).await;
    crate::bots::quarantine::on_join(st, server_id, user_id).await;
    if let Some(ch) = wch {
        let text = welcome.replace("{user}", &format!("<@{user_id}>")).replace("{server}", &name);
        let _ = messaging::post_system_message(st, ch, &crate::webhooks::neutralize_tokens(&text), vec![user_id]).await;
    }
    Ok(true)
}

// ------------------------------------------------------------------ Consultation

async fn my_servers(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'icon_url', s.icon_url, 'is_official', s.is_official,
            'owner_id', s.owner_id, 'boost_level', s.boost_level, 'icon_effect', s.icon_effect) ORDER BY s.is_official DESC, m.joined_at)
         FROM server_members m JOIN servers s ON s.id = m.server_id WHERE m.user_id = $1",
    )
    .bind(u.id).fetch_one(&st.db).await?;
    Ok(Json(v.unwrap_or(json!([]))))
}

pub async fn server_payload(st: &AppState, server_id: i64, user_id: i64) -> ApiResult<Value> {
    let perms = member_perms(st, server_id, user_id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    let server: Value = sqlx::query_scalar(
        "SELECT to_jsonb(s) - 'backup_auto' - 'backup_auto_at' || jsonb_build_object('member_count', (SELECT count(*) FROM server_members WHERE server_id = s.id),
            'bots', (SELECT coalesce(jsonb_object_agg(bot, enabled), '{}'::jsonb) FROM server_bots WHERE server_id = s.id),
            'onboarding', EXISTS(SELECT 1 FROM server_onboarding o WHERE o.server_id = s.id AND o.enabled))
         FROM servers s WHERE id = $1",
    )
    .bind(server_id).fetch_one(&st.db).await?;
    let agg = |sql: &'static str| async move {
        sqlx::query_scalar::<_, Option<Value>>(sql).bind(server_id).fetch_one(&st.db).await.map(|v| v.unwrap_or(json!([])))
    };
    let categories = agg("SELECT jsonb_agg(c ORDER BY c.position, c.id) FROM categories c WHERE server_id = $1").await?;
    // Quarantaine : un seul salon, et de quoi l'expliquer à la personne.
    let quarantine: Option<Value> = sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object('channel_id', q.channel_id, 'reason', q.reason, 'since', q.created_at, 'actor', (SELECT {} FROM users u WHERE u.id = q.actor_id))
           FROM member_quarantine q JOIN servers s ON s.id = q.server_id WHERE q.server_id = $1 AND q.user_id = $2 AND s.owner_id <> $2",
        users::MINI_USER_SQL
    ))
    .bind(server_id).bind(user_id).fetch_optional(&st.db).await?;
    // Les noms des autres catégories restent cachés aussi.
    let categories = if quarantine.is_some() { json!([]) } else { categories };
    // Les salons de ticket ne sont listés que pour leur auteur, le créateur du serveur et les rôles choisis.
    let channels: Value = sqlx::query_scalar::<_, Option<Value>>("SELECT jsonb_agg(jsonb_build_object('id', c.id, 'server_id', c.server_id, 'category_id', c.category_id, 'kind', c.kind,
        'name', c.name, 'topic', c.topic, 'position', c.position, 'slowmode', c.slowmode, 'emoji', c.emoji, 'date_jump', c.date_jump, 'gallery', c.gallery, 'followable', c.followable, 'counter', c.counter, 'ticket_owner', CASE WHEN c.is_ticket THEN COALESCE(c.ticket_owner, -1) END,
        'forum_tags', c.forum_tags, 'temp_creator', c.temp_creator, 'temp_owner', c.temp_owner, 'voice_options', CASE WHEN c.kind = 'voice' THEN c.voice_options END,
        'restricted', EXISTS(SELECT 1 FROM channel_overwrites o WHERE o.channel_id = c.id),
        'season_closed', c.season_closed, 'season_opens', CASE WHEN c.season_closed THEN (SELECT x.opens_at FROM channel_seasons x WHERE x.channel_id = c.id AND x.opens_at > now()) END,
        'permissions', CASE WHEN $6 OR c.season_closed OR EXISTS(SELECT 1 FROM channel_overwrites o WHERE o.channel_id = c.id) THEN channel_perms(c.server_id, c.id, $2) ELSE $5 END,
        'overwrites', CASE WHEN $4 THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', o.kind, 'target_id', o.target_id, 'allow', o.allow, 'deny', o.deny)), '[]')
                                         FROM channel_overwrites o WHERE o.channel_id = c.id) END,
        'last_message_id', (SELECT max(id) FROM messages WHERE channel_id = c.id)) ORDER BY c.position, c.id)
        FROM channels c WHERE server_id = $1 AND kind <> 'thread'
          AND (kind <> 'counter' OR EXISTS(SELECT 1 FROM server_bots b WHERE b.server_id = $1 AND b.bot = 'counters' AND b.enabled)) AND (NOT c.is_ticket OR c.ticket_owner = $2 OR $3)
          AND ($5 = 1073741823 OR NOT EXISTS(SELECT 1 FROM server_members m WHERE m.server_id = $1 AND m.user_id = $2 AND m.onboarding = 'required'))
          AND ((NOT $6 AND NOT c.season_closed AND NOT EXISTS(SELECT 1 FROM channel_overwrites o WHERE o.channel_id = c.id)) OR channel_perms(c.server_id, c.id, $2) & 1 <> 0)")
        .bind(server_id).bind(user_id).bind(crate::bots::ticket_staff(st, server_id, user_id).await?).bind(perms & (perm::MANAGE_ROLES | perm::MANAGE_CHANNELS) != 0).bind(perms).bind(quarantine.is_some())
        .fetch_one(&st.db).await?.unwrap_or(json!([]));
    let roles = agg("SELECT jsonb_agg(r ORDER BY r.position DESC) FROM roles r WHERE server_id = $1").await?;
    let emojis = agg("SELECT jsonb_agg(e ORDER BY e.name) FROM emojis e WHERE server_id = $1").await?;
    let me: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object('nickname', nickname, 'accepted_rules', accepted_rules, 'joined_at', joined_at, 'onboarding', onboarding,
            'roles', (SELECT coalesce(jsonb_agg(role_id), '[]') FROM member_roles WHERE server_id = $1 AND user_id = $2))
         FROM server_members WHERE server_id = $1 AND user_id = $2",
    )
    .bind(server_id).bind(user_id).fetch_one(&st.db).await?;
    let read: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_object_agg(rs.channel_id::text, rs.last_read_id), '{}') FROM read_states rs
         JOIN channels c ON c.id = rs.channel_id WHERE rs.user_id = $2 AND c.server_id = $1",
    )
    .bind(server_id).bind(user_id).fetch_one(&st.db).await?;
    let flame = crate::community::flame_state(st, server_id).await?;
    Ok(json!({
        "server": server, "categories": categories, "channels": channels, "roles": roles,
        "emojis": emojis, "me": me, "permissions": perms, "read_states": read, "flame": flame,
        "applications": applications::summary(st, server_id, user_id).await?, "quarantine": quarantine,
        "calm": calm::view(st, server_id).await, "trophies": duels::trophies(st, server_id).await, "duel": duels::running(st, server_id).await,
    }))
}

async fn get_server(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    Ok(Json(server_payload(&st, id, u.id).await?))
}

#[derive(Deserialize)]
struct DiscoverQ {
    q: Option<String>,
    tag: Option<String>,
    /// « active » : communautés actives (serveurs boostés), classées par série de flamme.
    sort: Option<String>,
}

async fn discover(State(st): State<AppState>, u: AuthUser, Query(q): Query<DiscoverQ>) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar(&format!(
        "SELECT jsonb_agg(x ORDER BY CASE WHEN $4 THEN x.flame_count ELSE 0 END DESC, CASE WHEN $4 THEN x.flame_best ELSE 0 END DESC,
                                  x.is_official DESC, x.member_count DESC) FROM (
            SELECT s.id, s.name, s.description, s.icon_url, s.banner_url, s.tags, s.is_official,
                s.boost_level, s.icon_effect, s.banner_effect, s.vanity, {} AS rating,
                CASE WHEN s.boost_level > 0 THEN coalesce(f.count, 0) ELSE 0 END AS flame_count,
                CASE WHEN s.boost_level > 0 THEN coalesce(f.best, 0) ELSE 0 END AS flame_best,
                (SELECT count(*) FROM server_members WHERE server_id = s.id) AS member_count,
                EXISTS(SELECT 1 FROM server_members WHERE server_id = s.id AND user_id = $3) AS joined
            FROM servers s LEFT JOIN server_flames f ON f.server_id = s.id
            WHERE s.is_public AND NOT EXISTS(SELECT 1 FROM showcase_removals r WHERE r.server_id = s.id)
              AND ($1::text IS NULL OR s.name ILIKE '%' || $1 || '%' OR s.description ILIKE '%' || $1 || '%')
              AND ($2::text IS NULL OR $2 = ANY(s.tags))
              AND (NOT $4 OR (s.boost_level > 0 AND f.count > 0))
            ORDER BY CASE WHEN $4 THEN f.count ELSE 0 END DESC NULLS LAST, s.is_official DESC
            LIMIT 100) x",
        reviews::RATING_SQL
    ))
    .bind(q.q.filter(|s| !s.trim().is_empty()))
    .bind(q.tag.filter(|s| !s.trim().is_empty()))
    .bind(u.id)
    .bind(q.sort.as_deref() == Some("active"))
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v.unwrap_or(json!([]))))
}

// ------------------------------------------------------------------ Création / édition

#[derive(Deserialize)]
struct CreateServer {
    name: String,
    #[serde(default)]
    description: String,
    icon_url: Option<String>,
    #[serde(default)]
    is_public: bool,
    #[serde(default)]
    tags: Vec<String>,
    /// Modèle (gaming, etude, communaute).
    template: Option<String>,
}

async fn create_server(State(st): State<AppState>, u: AuthUser, Json(r): Json<CreateServer>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "server_create")?;
    if sqlx::query_scalar::<_, bool>("SELECT is_bot FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await? {
        return Err(AppError::forbidden("Un bot ne peut pas créer de serveur"));
    }
    crate::media::check_own(&r.icon_url, None)?;
    let name = r.name.trim();
    if name.is_empty() || name.chars().count() > 64 {
        return Err(AppError::bad_request("Nom de serveur invalide (1 à 64 caractères)"));
    }
    let (owned,): (i64,) = sqlx::query_as("SELECT count(*) FROM servers WHERE owner_id = $1").bind(u.id).fetch_one(&st.db).await?;
    if owned >= 100 && !u.is_owner() {
        return Err(AppError::bad_request("Limite de 100 serveurs créés atteinte"));
    }
    let tags: Vec<String> = r.tags.iter().map(|t| t.trim().to_lowercase()).filter(|t| !t.is_empty()).take(5).collect();
    let mut tx = st.db.begin().await?;
    let (sid,): (i64,) = sqlx::query_as(
        "INSERT INTO servers (name, description, icon_url, owner_id, is_public, tags) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    )
    .bind(name).bind(r.description.chars().take(500).collect::<String>()).bind(r.icon_url).bind(u.id).bind(r.is_public).bind(&tags)
    .fetch_one(&mut *tx).await?;
    sqlx::query("INSERT INTO roles (server_id, name, permissions, is_default) VALUES ($1,'@everyone',$2,TRUE)")
        .bind(sid).bind(perm::DEFAULT).execute(&mut *tx).await?;
    let (text_cat,): (i64,) = sqlx::query_as("INSERT INTO categories (server_id, name, position) VALUES ($1,'Salons textuels',0) RETURNING id")
        .bind(sid).fetch_one(&mut *tx).await?;
    let (voice_cat,): (i64,) = sqlx::query_as("INSERT INTO categories (server_id, name, position) VALUES ($1,'Salons vocaux',1) RETURNING id")
        .bind(sid).fetch_one(&mut *tx).await?;
    let (general,): (i64,) = sqlx::query_as("INSERT INTO channels (server_id, category_id, kind, name) VALUES ($1,$2,'text','général') RETURNING id")
        .bind(sid).bind(text_cat).fetch_one(&mut *tx).await?;
    sqlx::query("INSERT INTO channels (server_id, category_id, kind, name) VALUES ($1,$2,'voice','Général')")
        .bind(sid).bind(voice_cat).execute(&mut *tx).await?;
    sqlx::query("UPDATE servers SET welcome_channel_id = $2 WHERE id = $1").bind(sid).bind(general).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO server_members (server_id, user_id, accepted_rules) VALUES ($1,$2,TRUE)").bind(sid).bind(u.id).execute(&mut *tx).await?;
    tx.commit().await?;
    // Modèle : en cas d'échec, le serveur garde sa structure par défaut.
    if let Some(t) = r.template.as_deref().filter(|t| !t.is_empty()) {
        crate::features::templates::apply_template(&st, sid, t).await?;
    }
    audit(&st, sid, u.id, "server_create", "server", Some(sid), json!({"name": name, "template": r.template})).await;
    users::unlock_achievement(&st, u.id, "first_server").await;
    let payload = server_payload(&st, sid, u.id).await?;
    st.hub.send_user(u.id, &event("SERVER_CREATE", payload.clone()));
    Ok(Json(payload))
}

#[derive(Deserialize)]
struct UpdateServer {
    name: Option<String>,
    description: Option<String>,
    icon_url: Option<String>,
    banner_url: Option<String>,
    is_public: Option<bool>,
    tags: Option<Vec<String>>,
    welcome_message: Option<String>,
    welcome_channel_id: Option<i64>,
    rules: Option<String>,
}

/// Refuse un texte plus long que `max` caractères.
fn check_len(v: &Option<String>, max: usize, what: &str) -> ApiResult<()> {
    if v.as_ref().is_some_and(|s| s.chars().count() > max) {
        return Err(AppError::bad_request(format!("{what} : {max} caractères maximum")));
    }
    Ok(())
}

/// Nom (salon, catégorie, rôle) : 1 à `max` caractères, espaces retirés autour. Absent : inchangé.
fn check_name(v: Option<String>, max: usize) -> ApiResult<Option<String>> {
    let v = v.map(|s| s.trim().to_string());
    if v.as_ref().is_some_and(|s| s.is_empty() || s.chars().count() > max) {
        return Err(AppError::bad_request(format!("Nom invalide (1 à {max} caractères)")));
    }
    Ok(v)
}

/// La ligne visée (catégorie, salon) appartient à ce serveur.
async fn check_same_server(st: &AppState, server_id: i64, table: &'static str, id: Option<i64>) -> ApiResult<()> {
    let Some(id) = id else { return Ok(()) };
    let ok: bool = sqlx::query_scalar(&format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id = $1 AND server_id = $2)")).bind(id).bind(server_id).fetch_one(&st.db).await?;
    if !ok {
        return Err(AppError::bad_request("Catégorie ou salon introuvable sur ce serveur"));
    }
    Ok(())
}

/// Nombre maximal de lignes d'un serveur dans une table (rôles, catégories, événements).
async fn check_room(st: &AppState, server_id: i64, table: &'static str, max: i64, what: &str) -> ApiResult<()> {
    let n: i64 = sqlx::query_scalar(&format!("SELECT count(*) FROM {table} WHERE server_id = $1")).bind(server_id).fetch_one(&st.db).await?;
    if n >= max {
        return Err(AppError::bad_request(format!("Limite de {max} {what} atteinte sur ce serveur")));
    }
    Ok(())
}

async fn update_server(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<UpdateServer>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    if r.name.as_ref().is_some_and(|n| n.trim().is_empty() || n.chars().count() > 64) {
        return Err(AppError::bad_request("Nom invalide"));
    }
    check_len(&r.description, 1000, "Description")?;
    check_len(&r.welcome_message, 2000, "Message de bienvenue")?;
    check_len(&r.rules, 20_000, "Règlement")?;
    if r.tags.as_ref().is_some_and(|t| t.len() > 5 || t.iter().any(|x| x.chars().count() > 32)) {
        return Err(AppError::bad_request("5 tags de 32 caractères maximum"));
    }
    let (icon, banner): (Option<String>, Option<String>) = sqlx::query_as("SELECT icon_url, banner_url FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    crate::media::check_own(&r.icon_url, icon.as_deref())?;
    crate::media::check_own(&r.banner_url, banner.as_deref())?;
    if let Some(c) = r.welcome_channel_id {
        let ok: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM channels WHERE id = $1 AND server_id = $2 AND kind IN ('text','announcement') AND NOT is_ticket)",
        )
        .bind(c).bind(id).fetch_one(&st.db).await?;
        if !ok {
            return Err(AppError::bad_request("Salon de bienvenue invalide"));
        }
    }
    // Salon ou texte de bienvenue modifié : il faut pouvoir écrire soi-même dans ce salon.
    let (old_ch, old_msg): (Option<i64>, String) = sqlx::query_as("SELECT welcome_channel_id, welcome_message FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    let target = r.welcome_channel_id.or(old_ch);
    if target.is_some() && (target != old_ch || r.welcome_message.as_ref().is_some_and(|m| *m != old_msg)) && messaging::announce_channel(&st, id, target, u.id).await.is_none() {
        return Err(AppError::forbidden("Vous ne pouvez pas écrire dans le salon de bienvenue"));
    }
    let changes = json!({
        "name": r.name, "description": r.description, "is_public": r.is_public, "tags": r.tags,
        "welcome_message": r.welcome_message.is_some(), "rules": r.rules.is_some(),
    });
    sqlx::query(
        "UPDATE servers SET name = COALESCE($2, name), description = COALESCE($3, description),
            icon_url = CASE WHEN $4::text IS NULL THEN icon_url ELSE NULLIF($4,'') END,
            banner_url = CASE WHEN $5::text IS NULL THEN banner_url ELSE NULLIF($5,'') END,
            is_public = COALESCE($6, is_public), tags = COALESCE($7, tags),
            welcome_message = COALESCE($8, welcome_message), welcome_channel_id = COALESCE($9, welcome_channel_id),
            rules = COALESCE($10, rules)
         WHERE id = $1",
    )
    .bind(id).bind(r.name.map(|n| n.trim().to_string())).bind(r.description).bind(r.icon_url).bind(r.banner_url)
    .bind(r.is_public).bind(r.tags).bind(r.welcome_message).bind(r.welcome_channel_id).bind(r.rules)
    .execute(&st.db).await?;
    audit(&st, id, u.id, "server_update", "server", Some(id), changes).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(server_payload(&st, id, u.id).await?))
}

async fn delete_server(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (owner, official): (i64, bool) = sqlx::query_as("SELECT owner_id, is_official FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    if owner != u.id {
        return Err(AppError::forbidden("Seul le propriétaire peut supprimer le serveur"));
    }
    if official {
        return Err(AppError::forbidden("Le serveur officiel ne peut pas être supprimé"));
    }
    let ids = member_ids(&st, id).await?;
    audit(&st, id, u.id, "server_delete", "server", Some(id), json!({})).await;
    sqlx::query("DELETE FROM servers WHERE id = $1").bind(id).execute(&st.db).await?;
    st.hub.send_users(&ids, &event("SERVER_DELETE", json!({"server_id": id})));
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Adhésion

/// Un bot n'entre dans un serveur que par l'installation (« Ajouter à un serveur ») d'un membre autorisé.
async fn refuse_bot(st: &AppState, user_id: i64) -> ApiResult<()> {
    let is_bot: bool = sqlx::query_scalar("SELECT is_bot FROM users WHERE id = $1").bind(user_id).fetch_one(&st.db).await?;
    if is_bot {
        return Err(AppError::forbidden("Un bot doit être ajouté par un administrateur du serveur"));
    }
    Ok(())
}

async fn join_public(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "join")?;
    let public: Option<bool> = sqlx::query_scalar("SELECT is_public FROM servers WHERE id = $1").bind(id).fetch_optional(&st.db).await?;
    if public != Some(true) {
        return Err(AppError::forbidden("Ce serveur nécessite une invitation"));
    }
    Ok(Json(enter(&st, id, u.id, "découvrir").await?))
}

/// Entrée sans invitation (serveur public, page publique) : anti-raid et candidature respectés.
async fn enter(st: &AppState, id: i64, user_id: i64, source: &str) -> ApiResult<Value> {
    refuse_bot(st, user_id).await?;
    if member_perms(st, id, user_id).await?.is_none() {
        crate::bots::raid::ensure_open(st, id).await?;
        applications::gate(st, id, user_id).await?;
    }
    if add_member(st, id, user_id).await? {
        set_join_source(st, id, user_id, source).await;
        invite_stats::record(st, id, user_id, "public", "").await;
    }
    let payload = server_payload(st, id, user_id).await?;
    st.hub.send_user(user_id, &event("SERVER_CREATE", payload.clone()));
    Ok(payload)
}

/// Arrivée ou départ d'un membre, pour les statistiques du serveur.
pub async fn member_flow(st: &AppState, server_id: i64, user_id: i64, kind: &str, source: &str) {
    if source != "ban" {
        let kind = if kind == "leave" { "leave" } else { "join" };
        crate::bots::automations::fire(st, server_id, crate::bots::automations::Happened { kind, user_id, ..Default::default() });
    }
    let _ = sqlx::query("INSERT INTO member_flow (server_id, user_id, kind, source) VALUES ($1,$2,$3,$4)")
        .bind(server_id).bind(user_id).bind(kind).bind(source).execute(&st.db).await;
    if kind == "leave" {
        invite_stats::left(st, server_id, user_id).await;
    }
}

/// Source de la dernière arrivée d'un membre (code d'invitation, découvrir…).
pub async fn set_join_source(st: &AppState, server_id: i64, user_id: i64, source: &str) {
    let _ = sqlx::query(
        "UPDATE member_flow SET source = $3 WHERE id = (SELECT max(id) FROM member_flow WHERE server_id = $1 AND user_id = $2 AND kind = 'join')",
    )
    .bind(server_id).bind(user_id).bind(source.chars().take(40).collect::<String>()).execute(&st.db).await;
}

async fn leave_server(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let (owner,): (i64,) = sqlx::query_as("SELECT owner_id FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    if owner == u.id {
        return Err(AppError::bad_request("Le propriétaire ne peut pas quitter son serveur (supprimez-le ou transférez-le)"));
    }
    // Exclusion temporaire en cours : conservée pour être réappliquée si la personne revient.
    sqlx::query(
        "INSERT INTO server_timeouts (server_id, user_id, until)
         SELECT server_id, user_id, timeout_until FROM server_members
         WHERE server_id = $1 AND user_id = $2 AND timeout_until > now()
         ON CONFLICT (server_id, user_id) DO UPDATE SET until = EXCLUDED.until",
    )
    .bind(id).bind(u.id).execute(&st.db).await?;
    sqlx::query("DELETE FROM server_members WHERE server_id = $1 AND user_id = $2").bind(id).bind(u.id).execute(&st.db).await?;
    // Départ : plus de grade temporaire à restaurer ni de rappel d'événement.
    sqlx::query("DELETE FROM member_rank_temps WHERE server_id = $1 AND user_id = $2").bind(id).bind(u.id).execute(&st.db).await?;
    sqlx::query("DELETE FROM event_interests WHERE user_id = $2 AND event_id IN (SELECT id FROM events WHERE server_id = $1)").bind(id).bind(u.id).execute(&st.db).await?;
    st.hub.send_user(u.id, &event("SERVER_DELETE", json!({"server_id": id})));
    broadcast_server(&st, id, event("MEMBER_LEAVE", json!({"server_id": id, "user_id": u.id}))).await;
    crate::webhooks::dispatch(&st, id, "member_leave", json!({"user_id": u.id, "reason": "leave"}));
    member_flow(&st, id, u.id, "leave", "leave").await;
    Ok(Json(json!({ "ok": true })))
}

async fn accept_rules(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let r = sqlx::query("UPDATE server_members SET accepted_rules = TRUE WHERE server_id = $1 AND user_id = $2 AND NOT accepted_rules")
        .bind(id).bind(u.id).execute(&st.db).await?;
    if r.rows_affected() > 0 {
        // Rôle d'arrivée : sur un serveur avec règlement, il n'est donné qu'une fois le règlement accepté.
        if crate::bots::on_join(&st, id, u.id).await {
            broadcast_server(&st, id, event("MEMBER_UPDATE", json!({"server_id": id, "user_id": u.id}))).await;
        }
    }
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Membres

async fn list_members(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    let sql = format!(
        "SELECT m.user_id, {MINI_USER_SQL} || jsonb_build_object(
            'nickname', m.nickname, 'joined_at', m.joined_at,
            'server_avatar_url', m.avatar_url, 'server_banner_url', m.banner_url, 'server_bio', m.bio,
            'custom_status_text', u.custom_status_text, 'custom_status_emoji', u.custom_status_emoji,
            'activity', CASE WHEN u.activity_visible AND u.status <> 'invisible' THEN u.activity END,
            'roles', (SELECT coalesce(jsonb_agg(role_id), '[]') FROM member_roles WHERE server_id = m.server_id AND user_id = m.user_id))
         FROM server_members m JOIN users u ON u.id = m.user_id WHERE m.server_id = $1 ORDER BY lower(u.username) LIMIT 5000"
    );
    let rows: Vec<(i64, Value)> = sqlx::query_as(&sql).bind(id).fetch_all(&st.db).await?;
    let list: Vec<Value> = rows
        .into_iter()
        .map(|(uid, mut v)| {
            v["presence"] = json!(st.hub.presence_of(uid));
            v
        })
        .collect();
    Ok(Json(Value::Array(list)))
}

#[derive(Deserialize)]
struct UpdateMember {
    nickname: Option<String>,
    roles: Option<Vec<i64>>,
}

async fn update_member(State(st): State<AppState>, u: AuthUser, Path((id, uid)): Path<(i64, i64)>, Json(r): Json<UpdateMember>) -> ApiResult<Json<Value>> {
    let perms = member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Non membre"))?;
    if let Some(nick) = &r.nickname {
        if uid != u.id && perms & perm::MANAGE_NICKNAMES == 0 {
            return Err(AppError::forbidden("Permission insuffisante"));
        }
        if uid != u.id && top_role_position(&st, id, uid).await? >= top_role_position(&st, id, u.id).await? {
            return Err(AppError::forbidden("Ce membre a un rôle supérieur ou égal au vôtre"));
        }
        sqlx::query("UPDATE server_members SET nickname = NULLIF($3,'') WHERE server_id = $1 AND user_id = $2")
            .bind(id).bind(uid).bind(nick.chars().take(32).collect::<String>()).execute(&st.db).await?;
    }
    if let Some(roles) = &r.roles {
        if perms & perm::MANAGE_ROLES == 0 {
            return Err(AppError::forbidden("Permission insuffisante"));
        }
        let my_top = top_role_position(&st, id, u.id).await?;
        if uid != u.id && top_role_position(&st, id, uid).await? >= my_top {
            return Err(AppError::forbidden("Ce membre a un rôle supérieur ou égal au vôtre"));
        }
        let (bad,): (i64,) = sqlx::query_as("SELECT count(*) FROM roles WHERE id = ANY($2) AND (server_id <> $1 OR is_default OR position >= $3)")
            .bind(id).bind(roles).bind(my_top).fetch_one(&st.db).await?;
        if bad > 0 {
            return Err(AppError::forbidden("Vous ne pouvez pas attribuer ces rôles"));
        }
        let before: Vec<i64> = sqlx::query_scalar("SELECT role_id FROM member_roles WHERE server_id = $1 AND user_id = $2")
            .bind(id).bind(uid).fetch_all(&st.db).await?;
        let mut tx = st.db.begin().await?;
        // Un rôle conservé garde sa ligne : sa date de fin y est attachée.
        sqlx::query("DELETE FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id <> ALL($4) AND role_id IN (SELECT id FROM roles WHERE server_id = $1 AND position < $3)")
            .bind(id).bind(uid).bind(my_top).bind(roles).execute(&mut *tx).await?;
        for rid in roles {
            sqlx::query("INSERT INTO member_roles (server_id, user_id, role_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING")
                .bind(id).bind(uid).bind(rid).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        let after: Vec<i64> = sqlx::query_scalar("SELECT role_id FROM member_roles WHERE server_id = $1 AND user_id = $2")
            .bind(id).bind(uid).fetch_all(&st.db).await?;
        let added: Vec<i64> = after.iter().filter(|r| !before.contains(r)).copied().collect();
        let removed: Vec<i64> = before.iter().filter(|r| !after.contains(r)).copied().collect();
        if !added.is_empty() || !removed.is_empty() {
            audit(&st, id, u.id, "member_roles_update", "user", Some(uid), json!({"roles": roles, "added": added, "removed": removed})).await;
        }
    }
    broadcast_server(&st, id, event("MEMBER_UPDATE", json!({"server_id": id, "user_id": uid}))).await;
    Ok(Json(json!({ "ok": true })))
}

pub async fn kick_member(State(st): State<AppState>, u: AuthUser, Path((id, uid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::KICK_MEMBERS).await?;
    if top_role_position(&st, id, uid).await? >= top_role_position(&st, id, u.id).await? {
        return Err(AppError::forbidden("Impossible d'expulser ce membre"));
    }
    sqlx::query("DELETE FROM server_members WHERE server_id = $1 AND user_id = $2").bind(id).bind(uid).execute(&st.db).await?;
    // Départ : plus de grade temporaire à restaurer ni de rappel d'événement.
    sqlx::query("DELETE FROM member_rank_temps WHERE server_id = $1 AND user_id = $2").bind(id).bind(uid).execute(&st.db).await?;
    sqlx::query("DELETE FROM event_interests WHERE user_id = $2 AND event_id IN (SELECT id FROM events WHERE server_id = $1)").bind(id).bind(uid).execute(&st.db).await?;
    member_flow(&st, id, uid, "leave", "kick").await;
    crate::features::cases::record(&st, id, uid, Some(u.id), "kick", "", json!({})).await;
    audit(&st, id, u.id, "member_kick", "user", Some(uid), json!({})).await;
    st.hub.send_user(uid, &event("SERVER_DELETE", json!({"server_id": id})));
    broadcast_server(&st, id, event("MEMBER_LEAVE", json!({"server_id": id, "user_id": uid}))).await;
    crate::webhooks::dispatch(&st, id, "member_leave", json!({"user_id": uid, "reason": "kick"}));
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
pub struct BanReq {
    pub user_id: i64,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub delete_messages: bool,
}

pub async fn ban_member(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(mut r): Json<BanReq>) -> ApiResult<Json<Value>> {
    r.reason = r.reason.trim().chars().take(400).collect();
    require_perm(&st, id, u.id, perm::BAN_MEMBERS).await?;
    if r.user_id == u.id || top_role_position(&st, id, r.user_id).await? >= top_role_position(&st, id, u.id).await? {
        return Err(AppError::forbidden("Impossible de bannir ce membre"));
    }
    sqlx::query("INSERT INTO server_bans (server_id, user_id, reason, actor_id) VALUES ($1,$2,$3,$4) ON CONFLICT (server_id, user_id) DO UPDATE SET reason = EXCLUDED.reason")
        .bind(id).bind(r.user_id).bind(&r.reason).bind(u.id).execute(&st.db).await?;
    sqlx::query("DELETE FROM server_members WHERE server_id = $1 AND user_id = $2").bind(id).bind(r.user_id).execute(&st.db).await?;
    // Départ : plus de grade temporaire à restaurer ni de rappel d'événement.
    sqlx::query("DELETE FROM member_rank_temps WHERE server_id = $1 AND user_id = $2").bind(id).bind(r.user_id).execute(&st.db).await?;
    sqlx::query("DELETE FROM event_interests WHERE user_id = $2 AND event_id IN (SELECT id FROM events WHERE server_id = $1)").bind(id).bind(r.user_id).execute(&st.db).await?;
    member_flow(&st, id, r.user_id, "leave", "ban").await;
    crate::features::cases::record(&st, id, r.user_id, Some(u.id), "ban", &r.reason, json!({})).await;
    if r.delete_messages {
        sqlx::query("DELETE FROM messages WHERE author_id = $2 AND created_at > now() - interval '7 days' AND channel_id IN (SELECT id FROM channels WHERE server_id = $1)")
            .bind(id).bind(r.user_id).execute(&st.db).await?;
    }
    audit(&st, id, u.id, "member_ban", "user", Some(r.user_id), json!({"reason": r.reason, "delete_messages": r.delete_messages})).await;
    // La personne est prévenue, avec un bouton pour demander à revenir si le serveur l'accepte (bot Contestation).
    let name: String = sqlx::query_scalar("SELECT name FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    let appeal = crate::bots::config(&st, id, "appeals").await.is_some_and(|c| c["channel_id"].is_i64());
    crate::notifications::notify(&st, r.user_id, "banned", json!({"server_id": id, "server_name": name, "reason": r.reason, "appeal": appeal})).await;
    st.hub.send_user(r.user_id, &event("SERVER_DELETE", json!({"server_id": id})));
    broadcast_server(&st, id, event("MEMBER_LEAVE", json!({"server_id": id, "user_id": r.user_id}))).await;
    crate::webhooks::dispatch(&st, id, "member_leave", json!({"user_id": r.user_id, "reason": "ban"}));
    Ok(Json(json!({ "ok": true })))
}

async fn list_bans(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::BAN_MEMBERS).await?;
    let sql = format!("SELECT coalesce(jsonb_agg(jsonb_build_object('user', {MINI_USER_SQL}, 'reason', b.reason, 'created_at', b.created_at)), '[]') FROM server_bans b JOIN users u ON u.id = b.user_id WHERE b.server_id = $1");
    Ok(Json(sqlx::query_scalar(&sql).bind(id).fetch_one(&st.db).await?))
}

pub async fn unban_member(State(st): State<AppState>, u: AuthUser, Path((id, uid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::BAN_MEMBERS).await?;
    sqlx::query("DELETE FROM server_bans WHERE server_id = $1 AND user_id = $2").bind(id).bind(uid).execute(&st.db).await?;
    audit(&st, id, u.id, "member_unban", "user", Some(uid), json!({})).await;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Rôles

/// Couleur de rôle : vide (aucune) ou #rrggbb. Elle finit dans un attribut style côté client.
fn check_role_color(c: &Option<String>) -> ApiResult<()> {
    if let Some(c) = c {
        let ok = c.is_empty() || (c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit()));
        if !ok {
            return Err(AppError::bad_request("Couleur invalide (format #rrggbb)"));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct RoleReq {
    name: Option<String>,
    color: Option<String>,
    icon: Option<String>,
    /// Image envoyée sur Zouplin, affichée à la place de l'émoji (vide = retirer).
    icon_url: Option<String>,
    permissions: Option<i64>,
    position: Option<i32>,
    hoist: Option<bool>,
    /// Dégradé du nom : 2 ou 3 couleurs #rrggbb (liste vide = retirer). Boost niveau 2.
    gradient: Option<Vec<String>>,
    /// Animation de l'icône du rôle (vide = aucune). Boost niveau 2.
    icon_anim: Option<String>,
}

/// Image d'icône : un fichier image envoyé sur Zouplin (pas d'adresse externe, pas d'autre type de fichier).
fn check_role_image(u: &Option<String>) -> ApiResult<()> {
    crate::media::check_own(u, None)?;
    match u.as_deref().filter(|u| !u.is_empty()) {
        Some(u) if !["png", "jpg", "gif", "webp", "apng", "avif"].iter().any(|e| u.ends_with(&format!(".{e}"))) => {
            Err(AppError::bad_request("L'icône d'un rôle doit être une image"))
        }
        _ => Ok(()),
    }
}

/// Dégradé et animation d'icône : contrôlés, et réservés aux serveurs boostés (niveau 2).
/// Renvoie (dégradé, animation) au format SQL : None = inchangé, Some(vide) = retiré.
async fn role_style(st: &AppState, server_id: i64, r: &RoleReq) -> ApiResult<(Option<Vec<String>>, Option<String>)> {
    let wants = r.gradient.as_ref().is_some_and(|g| !g.is_empty()) || r.icon_anim.as_deref().is_some_and(|a| !a.is_empty());
    if wants && crate::community::server_level(st, server_id).await? < 2 {
        return Err(AppError::forbidden("Les dégradés et icônes animées demandent le niveau 2 de boost"));
    }
    if let Some(g) = &r.gradient {
        if !g.is_empty() && !(2..=3).contains(&g.len()) {
            return Err(AppError::bad_request("Un dégradé compte 2 ou 3 couleurs"));
        }
        for c in g {
            check_role_color(&Some(c.clone()))?;
            if c.is_empty() {
                return Err(AppError::bad_request("Couleur de dégradé vide"));
            }
        }
    }
    if let Some(a) = r.icon_anim.as_deref().filter(|a| !a.is_empty()) {
        if !crate::community::ROLE_ANIMS.contains(&a) {
            return Err(AppError::bad_request("Animation d'icône inconnue"));
        }
    }
    Ok((r.gradient.clone(), r.icon_anim.clone()))
}

async fn create_role(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<RoleReq>) -> ApiResult<Json<Value>> {
    let my = require_perm(&st, id, u.id, perm::MANAGE_ROLES).await?;
    check_role_color(&r.color)?;
    check_len(&r.icon, 16, "Icône du rôle")?;
    check_role_image(&r.icon_url)?;
    check_room(&st, id, "roles", 500, "rôles").await?;
    let (gradient, anim) = role_style(&st, id, &r).await?;
    let p = r.permissions.unwrap_or(perm::DEFAULT) & my & perm::ALL;
    let top = top_role_position(&st, id, u.id).await?;
    let (maxpos,): (Option<i32>,) = sqlx::query_as("SELECT max(position) FROM roles WHERE server_id = $1").bind(id).fetch_one(&st.db).await?;
    let pos = r.position.unwrap_or(1).clamp(1, (top - 1).max(1).min(maxpos.unwrap_or(0) + 1));
    let v: Value = sqlx::query_scalar(
        "INSERT INTO roles (server_id, name, color, icon, permissions, position, hoist, gradient, icon_anim, icon_url)
         VALUES ($1,$2,$3,$4,$5,$6,$7,NULLIF($8, '{}'::text[]),NULLIF($9, ''),NULLIF($10, '')) RETURNING to_jsonb(roles)",
    )
    .bind(id).bind(r.name.unwrap_or_else(|| "Nouveau rôle".into()).chars().take(32).collect::<String>())
    .bind(r.color).bind(r.icon).bind(p).bind(pos).bind(r.hoist.unwrap_or(false)).bind(gradient).bind(anim).bind(r.icon_url)
    .fetch_one(&st.db).await?;
    audit(&st, id, u.id, "role_create", "role", v["id"].as_i64(), v.clone()).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(v))
}

async fn update_role(State(st): State<AppState>, u: AuthUser, Path((id, rid)): Path<(i64, i64)>, Json(mut r): Json<RoleReq>) -> ApiResult<Json<Value>> {
    let my = require_perm(&st, id, u.id, perm::MANAGE_ROLES).await?;
    check_role_color(&r.color)?;
    check_len(&r.icon, 16, "Icône du rôle")?;
    check_role_image(&r.icon_url)?;
    r.name = check_name(r.name.take(), 32)?;
    let (gradient, anim) = role_style(&st, id, &r).await?;
    let top = top_role_position(&st, id, u.id).await?;
    let (pos, is_default): (i32, bool) = sqlx::query_as("SELECT position, is_default FROM roles WHERE id = $1 AND server_id = $2")
        .bind(rid).bind(id).fetch_one(&st.db).await?;
    if pos >= top && !is_default {
        return Err(AppError::forbidden("Vous ne pouvez pas modifier un rôle supérieur ou égal au vôtre"));
    }
    let v: Value = sqlx::query_scalar(
        "UPDATE roles SET name = CASE WHEN is_default THEN name ELSE COALESCE($3, name) END, color = COALESCE($4, color),
            icon = COALESCE($5, icon), permissions = COALESCE($6, permissions),
            position = CASE WHEN is_default THEN 0 ELSE COALESCE($7, position) END, hoist = COALESCE($8, hoist),
            gradient = CASE WHEN $9::text[] IS NULL THEN gradient ELSE NULLIF($9, '{}'::text[]) END,
            icon_anim = CASE WHEN $10::text IS NULL THEN icon_anim ELSE NULLIF($10, '') END,
            icon_url = CASE WHEN $11::text IS NULL THEN icon_url ELSE NULLIF($11, '') END
         WHERE id = $1 AND server_id = $2 RETURNING to_jsonb(roles)",
    )
    .bind(rid).bind(id).bind(r.name).bind(r.color).bind(r.icon)
    .bind(r.permissions.map(|p| p & my & perm::ALL))
    .bind(r.position.map(|p| p.clamp(1, (top - 1).max(1))))
    .bind(r.hoist)
    .bind(gradient)
    .bind(anim)
    .bind(r.icon_url)
    .fetch_one(&st.db).await?;
    audit(&st, id, u.id, "role_update", "role", Some(rid), v.clone()).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct RoleOrder {
    /// Rôles (hors rôle par défaut), du plus haut au plus bas.
    ids: Vec<i64>,
}

/// Réordonne les rôles d'un coup (glisser-déposer). Les rôles égaux ou supérieurs au mien ne bougent pas.
async fn reorder_roles(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<RoleOrder>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_ROLES).await?;
    let top = top_role_position(&st, id, u.id).await?;
    let current: Vec<(i64, i32)> = sqlx::query_as("SELECT id, position FROM roles WHERE server_id = $1 AND NOT is_default ORDER BY position DESC")
        .bind(id).fetch_all(&st.db).await?;
    let mut wanted = r.ids.clone();
    wanted.dedup();
    if wanted.len() != current.len() || !current.iter().all(|(rid, _)| wanted.contains(rid)) {
        return Err(AppError::bad_request("Liste de rôles incomplète"));
    }
    let n = wanted.len() as i32;
    let new_pos = |rid: i64| n - wanted.iter().position(|x| *x == rid).unwrap() as i32;
    for (rid, pos) in &current {
        if *pos >= top && new_pos(*rid) != *pos {
            return Err(AppError::forbidden("Vous ne pouvez pas déplacer un rôle supérieur ou égal au vôtre"));
        }
        if *pos < top && new_pos(*rid) >= top {
            return Err(AppError::forbidden("Un rôle ne peut pas passer au-dessus du vôtre"));
        }
    }
    let mut tx = st.db.begin().await?;
    for (rid, _) in &current {
        sqlx::query("UPDATE roles SET position = $3 WHERE id = $1 AND server_id = $2").bind(rid).bind(id).bind(new_pos(*rid)).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    audit(&st, id, u.id, "roles_reorder", "server", Some(id), json!({"ids": wanted})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct ChannelPlace {
    id: i64,
    category_id: Option<i64>,
}

#[derive(Deserialize)]
struct ChannelOrder {
    /// Catégories dans l'ordre d'affichage.
    categories: Vec<i64>,
    /// Salons dans l'ordre d'affichage, avec leur catégorie (null = sans catégorie).
    channels: Vec<ChannelPlace>,
}

/// Réordonne catégories et salons d'un coup, y compris le changement de catégorie.
async fn reorder_channels(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ChannelOrder>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_CHANNELS).await?;
    let cats: Vec<i64> = sqlx::query_scalar("SELECT id FROM categories WHERE server_id = $1").bind(id).fetch_all(&st.db).await?;
    if r.categories.iter().any(|c| !cats.contains(c)) || r.channels.iter().any(|c| c.category_id.is_some_and(|x| !cats.contains(&x))) {
        return Err(AppError::bad_request("Catégorie inconnue"));
    }
    let mut tx = st.db.begin().await?;
    for (i, c) in r.categories.iter().enumerate() {
        sqlx::query("UPDATE categories SET position = $3 WHERE id = $1 AND server_id = $2").bind(c).bind(id).bind(i as i32).execute(&mut *tx).await?;
    }
    for (i, c) in r.channels.iter().enumerate() {
        sqlx::query("UPDATE channels SET position = $3, category_id = $4 WHERE id = $1 AND server_id = $2")
            .bind(c.id).bind(id).bind(i as i32).bind(c.category_id).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    audit(&st, id, u.id, "channels_reorder", "server", Some(id), json!({})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({ "ok": true })))
}

async fn delete_role(State(st): State<AppState>, u: AuthUser, Path((id, rid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_ROLES).await?;
    let top = top_role_position(&st, id, u.id).await?;
    let r = sqlx::query("DELETE FROM roles WHERE id = $1 AND server_id = $2 AND NOT is_default AND position < $3")
        .bind(rid).bind(id).bind(top).execute(&st.db).await?;
    if r.rows_affected() == 0 {
        return Err(AppError::forbidden("Impossible de supprimer ce rôle"));
    }
    audit(&st, id, u.id, "role_delete", "role", Some(rid), json!({})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Catégories & salons

#[derive(Deserialize)]
struct CategoryReq {
    name: Option<String>,
    position: Option<i32>,
}

async fn create_category(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<CategoryReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_CHANNELS).await?;
    check_room(&st, id, "categories", 500, "catégories").await?;
    let v: Value = sqlx::query_scalar("INSERT INTO categories (server_id, name, position) VALUES ($1,$2,$3) RETURNING to_jsonb(categories)")
        .bind(id).bind(r.name.unwrap_or_else(|| "Nouvelle catégorie".into()).chars().take(64).collect::<String>()).bind(r.position.unwrap_or(99))
        .fetch_one(&st.db).await?;
    audit(&st, id, u.id, "category_create", "category", v["id"].as_i64(), v.clone()).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(v))
}

async fn update_category(State(st): State<AppState>, u: AuthUser, Path((id, cid)): Path<(i64, i64)>, Json(r): Json<CategoryReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_CHANNELS).await?;
    let v: Value = sqlx::query_scalar("UPDATE categories SET name = COALESCE($3, name), position = COALESCE($4, position) WHERE id = $1 AND server_id = $2 RETURNING to_jsonb(categories)")
        .bind(cid).bind(id).bind(check_name(r.name, 64)?).bind(r.position).fetch_one(&st.db).await?;
    audit(&st, id, u.id, "category_update", "category", Some(cid), v.clone()).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(v))
}

async fn delete_category(State(st): State<AppState>, u: AuthUser, Path((id, cid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_CHANNELS).await?;
    sqlx::query("DELETE FROM categories WHERE id = $1 AND server_id = $2").bind(cid).bind(id).execute(&st.db).await?;
    audit(&st, id, u.id, "category_delete", "category", Some(cid), json!({})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct ChannelReq {
    name: Option<String>,
    kind: Option<String>,
    topic: Option<String>,
    category_id: Option<i64>,
    position: Option<i32>,
    slowmode: Option<i32>,
    emoji: Option<String>,
    /// Salon vocal « Créer un salon » : rejoindre ce salon crée un salon temporaire.
    temp_creator: Option<bool>,
    /// Bouton « Aller à une date » dans l'en-tête du salon.
    date_jump: Option<bool>,
    /// Salon texte affiché en mosaïque de photos : chaque message contient une photo ou une vidéo.
    gallery: Option<bool>,
    /// Salon d'annonces que d'autres serveurs peuvent suivre.
    followable: Option<bool>,
}

/// Émoji d'un salon ou d'une étiquette : un émoji collé, ou `<:nom:id>` pour un émoji de CE serveur
/// (celui d'un autre serveur est refusé : ses membres ne le verraient plus s'il était supprimé là-bas).
pub(crate) async fn clean_emoji(st: &AppState, server_id: i64, e: &Option<String>) -> ApiResult<Option<String>> {
    let Some(id) = e.as_deref().and_then(custom_emoji_id) else { return clean_channel_emoji(e) };
    let name: Option<String> =
        sqlx::query_scalar("SELECT name FROM emojis WHERE id = $1 AND server_id = $2 AND kind = 'emoji'").bind(id).bind(server_id).fetch_optional(&st.db).await?;
    name.map(|n| Some(format!("<:{n}:{id}>"))).ok_or_else(|| AppError::bad_request("Cet émoji n'appartient pas à ce serveur"))
}

fn custom_emoji_id(e: &str) -> Option<i64> {
    let (name, id) = e.trim().strip_prefix("<:")?.strip_suffix('>')?.split_once(':')?;
    (!name.is_empty() && id.chars().all(|c| c.is_ascii_digit())).then(|| id.parse().ok())?
}

/// Émoji collé : un seul graphème court (ou vide pour l'enlever).
fn clean_channel_emoji(e: &Option<String>) -> ApiResult<Option<String>> {
    match e {
        None => Ok(None),
        Some(e) => {
            let e = e.trim();
            // Les touches (1️⃣, #️⃣…) contiennent un vrai chiffre, suivi du signe « touche ».
            let key = e.ends_with('\u{20E3}') && e.chars().count() <= 3;
            if e.chars().count() > 16 || (!key && e.chars().any(|c| c.is_ascii_alphanumeric() || c.is_whitespace() || matches!(c, '<' | '>' | '&' | '"'))) {
                return Err(AppError::bad_request("Emoji de salon invalide"));
            }
            Ok(Some(e.to_string()))
        }
    }
}

/// 1 000 salons et notes au maximum par serveur (hors fils).
pub(crate) async fn check_channel_room(st: &AppState, server_id: i64) -> ApiResult<()> {
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM channels WHERE server_id = $1 AND kind <> 'thread'").bind(server_id).fetch_one(&st.db).await?;
    if n >= 1000 {
        return Err(AppError::bad_request("Limite de 1 000 salons et notes atteinte sur ce serveur"));
    }
    Ok(())
}

async fn create_channel(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ChannelReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_CHANNELS).await?;
    check_channel_room(&st, id).await?;
    let kind = r.kind.unwrap_or_else(|| "text".into());
    if !matches!(kind.as_str(), "text" | "voice" | "announcement" | "stage" | "project" | "sheet" | "cards") {
        return Err(AppError::bad_request("Type de salon invalide"));
    }
    let name = r.name.unwrap_or_default();
    let name = if kind == "voice" || kind == "stage" { name.trim().to_string() } else { name.trim().to_lowercase().replace(' ', "-") };
    if name.is_empty() || name.chars().count() > 64 {
        return Err(AppError::bad_request("Nom de salon invalide"));
    }
    check_len(&r.topic, 1024, "Sujet du salon")?;
    check_same_server(&st, id, "categories", r.category_id).await?;
    let emoji = clean_emoji(&st, id, &r.emoji).await?.filter(|e| !e.is_empty());
    let v: Value = sqlx::query_scalar(
        "INSERT INTO channels (server_id, category_id, kind, name, topic, position, slowmode, emoji, temp_creator, date_jump, gallery, followable) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING to_jsonb(channels)",
    )
    .bind(id).bind(r.category_id).bind(&kind).bind(&name).bind(r.topic.unwrap_or_default()).bind(r.position.unwrap_or(99))
    .bind(r.slowmode.unwrap_or(0).clamp(0, 21600)).bind(emoji).bind(kind == "voice" && r.temp_creator == Some(true)).bind(r.date_jump == Some(true) && matches!(kind.as_str(), "text" | "announcement"))
    .bind(r.gallery == Some(true) && kind == "text").bind(r.followable == Some(true) && kind == "announcement")
    .fetch_one(&st.db).await?;
    audit(&st, id, u.id, "channel_create", "channel", v["id"].as_i64(), json!({"name": name, "kind": kind})).await;
    crate::webhooks::dispatch(&st, id, "channel_create", json!({"id": v["id"], "name": name, "kind": kind}));
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(v))
}

async fn update_channel(State(st): State<AppState>, u: AuthUser, Path((id, cid)): Path<(i64, i64)>, Json(r): Json<ChannelReq>) -> ApiResult<Json<Value>> {
    require_channel_perm(&st, id, cid, u.id, perm::MANAGE_CHANNELS).await?;
    let name = check_name(r.name, 64)?;
    check_len(&r.topic, 1024, "Sujet du salon")?;
    check_same_server(&st, id, "categories", r.category_id).await?;
    let v: Value = sqlx::query_scalar(
        "UPDATE channels SET name = CASE WHEN kind = 'counter' THEN name ELSE COALESCE($3, name) END, topic = COALESCE($4, topic), category_id = COALESCE($5, category_id),
            position = COALESCE($6, position), slowmode = COALESCE($7, slowmode),
            emoji = CASE WHEN $8::text IS NULL THEN emoji ELSE NULLIF($8, '') END,
            temp_creator = CASE WHEN kind = 'voice' AND temp_owner IS NULL THEN COALESCE($9, temp_creator) ELSE FALSE END,
            date_jump = COALESCE($10, date_jump) AND kind IN ('text', 'announcement'),
            gallery = COALESCE($11, gallery) AND kind = 'text',
            followable = COALESCE($12, followable) AND kind = 'announcement'
         WHERE id = $1 AND server_id = $2 RETURNING to_jsonb(channels)",
    )
    .bind(cid).bind(id).bind(name).bind(r.topic).bind(r.category_id).bind(r.position)
    .bind(r.slowmode.map(|s| s.clamp(0, 21600))).bind(clean_emoji(&st, id, &r.emoji).await?).bind(r.temp_creator).bind(r.date_jump)
    .bind(r.gallery).bind(r.followable)
    .fetch_one(&st.db).await?;
    audit(&st, id, u.id, "channel_update", "channel", Some(cid), json!({"name": v["name"], "topic": v["topic"], "slowmode": v["slowmode"]})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct Overwrite {
    kind: String,
    target_id: i64,
    #[serde(default)]
    allow: i64,
    #[serde(default)]
    deny: i64,
}

/// Remplace les dérogations de permissions d'un salon (« Gérer les rôles » requis).
/// On ne peut pas accorder une permission que l'on n'a pas soi-même (sauf administrateur).
async fn set_overwrites(State(st): State<AppState>, u: AuthUser, Path((id, cid)): Path<(i64, i64)>, Json(list): Json<Vec<Overwrite>>) -> ApiResult<Json<Value>> {
    let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM channels WHERE id = $1 AND server_id = $2 AND kind <> 'thread')")
        .bind(cid)
        .bind(id)
        .fetch_one(&st.db)
        .await?;
    if !ok {
        return Err(AppError::not_found("Salon introuvable"));
    }
    // Évalué dans ce salon : un membre à qui le salon est refusé ne peut pas réécrire ses dérogations,
    // et ne peut accorder que ce qu'il a lui-même dans ce salon.
    let mine = require_channel_perm(&st, id, cid, u.id, perm::MANAGE_ROLES).await?;
    if list.len() > 100 {
        return Err(AppError::bad_request("100 dérogations maximum"));
    }
    // Dérogations existantes : on ne peut toucher que celles des rôles et membres sous son propre rang.
    let old: Vec<(String, i64, i64, i64)> = sqlx::query_as("SELECT kind, target_id, allow, deny FROM channel_overwrites WHERE channel_id = $1")
        .bind(cid)
        .fetch_all(&st.db)
        .await?;
    let my_top = top_role_position(&st, id, u.id).await?;
    let clean = |o: &Overwrite| {
        let allow = o.allow & perm::ALL & !perm::ADMINISTRATOR;
        (allow, o.deny & perm::ALL & !perm::ADMINISTRATOR & !allow)
    };
    if mine != perm::ALL {
        // Lever un refus revient à accorder : il faut avoir soi-même la permission dans ce salon.
        for (k, t, _, d) in &old {
            let still = list.iter().find(|o| &o.kind == k && o.target_id == *t).map(clean).unwrap_or((0, 0)).1;
            if d & !still & !mine != 0 {
                return Err(AppError::forbidden("Vous ne pouvez pas lever le refus d'une permission que vous n'avez pas dans ce salon"));
            }
        }
        let mut touched: Vec<(String, i64)> = Vec::new();
        for (k, t, a, d) in &old {
            let next = list.iter().find(|o| &o.kind == k && o.target_id == *t).map(clean).unwrap_or((0, 0));
            if next != (*a, *d) {
                touched.push((k.clone(), *t));
            }
        }
        for o in &list {
            if clean(o) != (0, 0) && !old.iter().any(|(k, t, _, _)| *k == o.kind && *t == o.target_id) {
                touched.push((o.kind.clone(), o.target_id));
            }
        }
        for (k, t) in touched {
            let pos: i32 = match k.as_str() {
                "role" => sqlx::query_scalar("SELECT position FROM roles WHERE id = $1 AND server_id = $2")
                    .bind(t)
                    .bind(id)
                    .fetch_optional(&st.db)
                    .await?
                    .unwrap_or(0),
                _ if t == u.id => 0,
                _ => top_role_position(&st, id, t).await?,
            };
            if pos >= my_top {
                return Err(AppError::forbidden("Vous ne pouvez pas modifier les dérogations d'un rôle ou d'un membre égal ou supérieur au vôtre"));
            }
        }
    }
    let mut tx = st.db.begin().await?;
    sqlx::query("DELETE FROM channel_overwrites WHERE channel_id = $1").bind(cid).execute(&mut *tx).await?;
    for o in &list {
        let allow = o.allow & perm::ALL & !perm::ADMINISTRATOR;
        let deny = o.deny & perm::ALL & !perm::ADMINISTRATOR & !allow;
        if allow == 0 && deny == 0 {
            continue;
        }
        if mine != perm::ALL && allow & !mine != 0 {
            return Err(AppError::forbidden("Vous ne pouvez pas accorder une permission que vous n'avez pas"));
        }
        let valid: bool = match o.kind.as_str() {
            "role" => sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM roles WHERE id = $1 AND server_id = $2)").bind(o.target_id).bind(id).fetch_one(&mut *tx).await?,
            "user" => sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_members WHERE user_id = $1 AND server_id = $2)").bind(o.target_id).bind(id).fetch_one(&mut *tx).await?,
            _ => false,
        };
        if !valid {
            return Err(AppError::bad_request("Rôle ou membre introuvable"));
        }
        sqlx::query("INSERT INTO channel_overwrites (channel_id, kind, target_id, allow, deny) VALUES ($1,$2,$3,$4,$5)")
            .bind(cid)
            .bind(&o.kind)
            .bind(o.target_id)
            .bind(allow)
            .bind(deny)
            .execute(&mut *tx)
            .await?;
    }
    // Retirer un refus revient aussi à accorder : on ne peut pas sortir avec plus de droits qu'avant.
    if mine != perm::ALL {
        let after: i64 = sqlx::query_scalar("SELECT channel_perms($1, $2, $3)").bind(id).bind(cid).bind(u.id).fetch_one(&mut *tx).await?;
        if after & !mine != 0 {
            return Err(AppError::forbidden("Ces dérogations vous donneraient des permissions que vous n'avez pas dans ce salon"));
        }
    }
    tx.commit().await?;
    audit(&st, id, u.id, "channel_permissions", "channel", Some(cid), json!({ "count": list.len() })).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({ "ok": true })))
}

async fn delete_channel(State(st): State<AppState>, u: AuthUser, Path((id, cid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_channel_perm(&st, id, cid, u.id, perm::MANAGE_CHANNELS).await?;
    let name: Option<String> = sqlx::query_scalar("DELETE FROM channels WHERE id = $1 AND server_id = $2 RETURNING name")
        .bind(cid).bind(id).fetch_optional(&st.db).await?;
    audit(&st, id, u.id, "channel_delete", "channel", Some(cid), json!({"name": name})).await;
    if name.is_some() {
        crate::webhooks::dispatch(&st, id, "channel_delete", json!({"id": cid, "name": name}));
    }
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Invitations

#[derive(Deserialize)]
struct InviteReq {
    max_uses: Option<i32>,
    expires_hours: Option<i64>,
}

async fn create_invite(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<InviteReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "invite_create")?;
    require_perm(&st, id, u.id, perm::CREATE_INVITES).await?;
    let code = crypto::random_code(8);
    let v: Value = sqlx::query_scalar(
        "INSERT INTO invites (code, server_id, creator_id, max_uses, expires_at)
         VALUES ($1,$2,$3,$4, CASE WHEN $5::bigint IS NULL THEN NULL ELSE now() + make_interval(hours => $5::int) END)
         RETURNING to_jsonb(invites)",
    )
    .bind(&code).bind(id).bind(u.id).bind(r.max_uses.map(|n| n.clamp(1, 100_000))).bind(r.expires_hours.unwrap_or(24 * 7).clamp(1, 24 * 365))
    .fetch_one(&st.db).await?;
    audit(&st, id, u.id, "invite_create", "invite", None, json!({"code": code})).await;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct InviteUser {
    user_id: i64,
}

/// Invite directement un ami : il reçoit l'invitation dans sa boîte de réception.
async fn invite_user(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<InviteUser>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "invite_create")?;
    require_perm(&st, id, u.id, perm::CREATE_INVITES).await?;
    let (friend, member, banned, already): (bool, bool, bool, bool) = sqlx::query_as(
        "SELECT EXISTS(SELECT 1 FROM relationships WHERE user_id = $2 AND other_id = $3 AND status = 'friend')
                AND EXISTS(SELECT 1 FROM relationships WHERE user_id = $3 AND other_id = $2 AND status = 'friend'),
            EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $3),
            EXISTS(SELECT 1 FROM server_bans WHERE server_id = $1 AND user_id = $3),
            EXISTS(SELECT 1 FROM notifications n JOIN invites i ON i.code = n.data->>'code'
                   WHERE n.user_id = $3 AND n.kind = 'server_invite' AND i.server_id = $1 AND i.expires_at > now() AND i.uses < i.max_uses
                     AND (n.data->>'from')::bigint = $2)",
    )
    .bind(id)
    .bind(u.id)
    .bind(r.user_id)
    .fetch_one(&st.db)
    .await?;
    if !friend {
        return Err(AppError::forbidden("Vous ne pouvez inviter que vos amis"));
    }
    if member {
        return Err(AppError::conflict("Cette personne est déjà membre du serveur"));
    }
    if banned {
        return Err(AppError::forbidden("Cette personne ne peut pas rejoindre ce serveur"));
    }
    if already {
        return Err(AppError::conflict("Vous avez déjà invité cette personne"));
    }
    let code = crypto::random_code(8);
    let name: String = sqlx::query_scalar(
        "WITH i AS (INSERT INTO invites (code, server_id, creator_id, max_uses, expires_at) VALUES ($1,$2,$3,1, now() + interval '7 days'))
         SELECT name FROM servers WHERE id = $2",
    )
    .bind(&code)
    .bind(id)
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    audit(&st, id, u.id, "invite_create", "invite", None, json!({"code": code})).await;
    crate::notifications::notify(&st, r.user_id, "server_invite", json!({"from": u.id, "username": u.username, "code": code, "server_name": name})).await;
    Ok(Json(json!({ "ok": true })))
}

async fn list_invites(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let v: Option<Value> = sqlx::query_scalar("SELECT jsonb_agg(i ORDER BY i.created_at DESC) FROM invites i WHERE server_id = $1")
        .bind(id).fetch_one(&st.db).await?;
    Ok(Json(v.unwrap_or(json!([]))))
}

async fn preview_invite(State(st): State<AppState>, _u: AuthUser, Path(code): Path<String>) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('code', i.code, 'server', jsonb_build_object('id', s.id, 'name', s.name, 'description', s.description,
            'icon_url', s.icon_url, 'member_count', (SELECT count(*) FROM server_members WHERE server_id = s.id)))
         FROM invites i JOIN servers s ON s.id = i.server_id
         WHERE i.code = $1 AND (i.expires_at IS NULL OR i.expires_at > now()) AND (i.max_uses IS NULL OR i.uses < i.max_uses)",
    )
    .bind(&code).fetch_optional(&st.db).await?;
    if let Some(v) = v {
        return Ok(Json(v));
    }
    // Lien court d'un serveur boosté (chat.velox-panel.org/<identifiant>).
    let sid = crate::community::vanity_server(&st, &code).await?.ok_or_else(|| AppError::not_found("Invitation invalide ou expirée"))?;
    let v: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object('code', s.vanity, 'vanity', true, 'server', jsonb_build_object('id', s.id, 'name', s.name, 'description', s.description,
            'icon_url', s.icon_url, 'icon_effect', s.icon_effect, 'boost_level', s.boost_level,
            'member_count', (SELECT count(*) FROM server_members WHERE server_id = s.id)))
         FROM servers s WHERE s.id = $1",
    )
    .bind(sid).fetch_one(&st.db).await?;
    Ok(Json(v))
}

async fn join_invite(State(st): State<AppState>, u: AuthUser, Path(code): Path<String>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "join")?;
    refuse_bot(&st, u.id).await?;
    // Déjà membre ou banni : l'invitation n'est pas consommée (sinon on pourrait épuiser celles des autres).
    let known: Option<(i64, bool)> = sqlx::query_as(
        "SELECT i.server_id, EXISTS(SELECT 1 FROM server_bans b WHERE b.server_id = i.server_id AND b.user_id = $2) FROM invites i
         WHERE i.code = $1 AND (EXISTS(SELECT 1 FROM server_members m WHERE m.server_id = i.server_id AND m.user_id = $2)
            OR EXISTS(SELECT 1 FROM server_bans b WHERE b.server_id = i.server_id AND b.user_id = $2))",
    )
    .bind(&code).bind(u.id).fetch_optional(&st.db).await?;
    if let Some((sid, banned)) = known {
        if banned {
            return Err(AppError::forbidden("Vous êtes banni de ce serveur"));
        }
        return Ok(Json(server_payload(&st, sid, u.id).await?));
    }
    // Arrivées en pause (anti-raid) ou candidature demandée : refusé avant de compter l'utilisation de l'invitation.
    let target: Option<i64> = sqlx::query_scalar("SELECT server_id FROM invites WHERE code = $1 AND (expires_at IS NULL OR expires_at > now()) AND (max_uses IS NULL OR uses < max_uses)").bind(&code).fetch_optional(&st.db).await?;
    let target = match target {
        Some(t) => Some(t),
        None => crate::community::vanity_server(&st, &code).await?,
    };
    if let Some(t) = target {
        crate::bots::raid::ensure_open(&st, t).await?;
        applications::gate(&st, t, u.id).await?;
    }
    let sid: Option<i64> = sqlx::query_scalar(
        "UPDATE invites SET uses = uses + 1 WHERE code = $1 AND (expires_at IS NULL OR expires_at > now()) AND (max_uses IS NULL OR uses < max_uses) RETURNING server_id",
    )
    .bind(&code).fetch_optional(&st.db).await?;
    let source = if sid.is_some() { "invite" } else { "short" };
    let sid = match sid {
        Some(s) => s,
        None => crate::community::vanity_server(&st, &code).await?.ok_or_else(|| AppError::not_found("Invitation invalide ou expirée"))?,
    };
    if add_member(&st, sid, u.id).await? {
        set_join_source(&st, sid, u.id, &code).await;
        invite_stats::record(&st, sid, u.id, source, if source == "invite" { &code } else { "" }).await;
    }
    let payload = server_payload(&st, sid, u.id).await?;
    st.hub.send_user(u.id, &event("SERVER_CREATE", payload.clone()));
    Ok(Json(payload))
}

async fn delete_invite(State(st): State<AppState>, u: AuthUser, Path(code): Path<String>) -> ApiResult<Json<Value>> {
    let (sid,): (i64,) = sqlx::query_as("SELECT server_id FROM invites WHERE code = $1").bind(&code).fetch_one(&st.db).await?;
    require_perm(&st, sid, u.id, perm::MANAGE_SERVER).await?;
    sqlx::query("DELETE FROM invites WHERE code = $1").bind(&code).execute(&st.db).await?;
    audit(&st, sid, u.id, "invite_delete", "invite", None, json!({"code": code})).await;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Emojis & autocollants

async fn list_emojis(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Non membre"))?;
    let v: Option<Value> = sqlx::query_scalar("SELECT jsonb_agg(e ORDER BY e.name) FROM emojis e WHERE server_id = $1").bind(id).fetch_one(&st.db).await?;
    Ok(Json(v.unwrap_or(json!([]))))
}

#[derive(Deserialize)]
struct EmojiReq {
    name: String,
    url: String,
    #[serde(default = "default_emoji_kind")]
    kind: String,
}
fn default_emoji_kind() -> String {
    "emoji".into()
}

async fn create_emoji(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<EmojiReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_EMOJIS).await?;
    let name: String = r.name.trim().trim_matches(':').chars().filter(|c| c.is_alphanumeric() || *c == '_').take(32).collect();
    if name.len() < 2 || !crate::media::is_own(&r.url) || !matches!(r.kind.as_str(), "emoji" | "sticker") {
        return Err(AppError::bad_request("Emoji invalide (nom ≥ 2 caractères, image envoyée sur Zouplin)"));
    }
    let (count,): (i64,) = sqlx::query_as("SELECT count(*) FROM emojis WHERE server_id = $1 AND kind = $2").bind(id).bind(&r.kind).fetch_one(&st.db).await?;
    let max = crate::features::soundboard::slots(&st, id, &r.kind).await?;
    if count >= max {
        return Err(AppError::bad_request(format!(
            "Limite de {max} atteinte : boostez le serveur pour en ajouter plus (emplacements supplémentaires possibles au-delà du niveau 3)"
        )));
    }
    let v: Value = sqlx::query_scalar("INSERT INTO emojis (server_id, name, url, kind, creator_id) VALUES ($1,$2,$3,$4,$5) RETURNING to_jsonb(emojis)")
        .bind(id).bind(&name).bind(&r.url).bind(&r.kind).bind(u.id).fetch_one(&st.db).await?;
    audit(&st, id, u.id, "emoji_create", "emoji", v["id"].as_i64(), json!({"name": name, "kind": r.kind})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(v))
}

async fn delete_emoji(State(st): State<AppState>, u: AuthUser, Path((id, eid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_EMOJIS).await?;
    let gone = sqlx::query("DELETE FROM emojis WHERE id = $1 AND server_id = $2").bind(eid).bind(id).execute(&st.db).await?;
    if gone.rows_affected() > 0 {
        // Salons et étiquettes qui l'utilisaient : ils n'ont plus d'émoji.
        let end = format!("%:{eid}>");
        sqlx::query("UPDATE channels SET emoji = NULL WHERE server_id = $1 AND emoji LIKE '<:%' AND emoji LIKE $2").bind(id).bind(&end).execute(&st.db).await?;
        sqlx::query(
            "UPDATE channels c SET forum_tags = (SELECT jsonb_agg(CASE WHEN t.v->>'emoji' LIKE $2 THEN t.v || '{\"emoji\": null}'::jsonb ELSE t.v END ORDER BY t.o)
                FROM jsonb_array_elements(c.forum_tags) WITH ORDINALITY t(v, o))
             WHERE c.server_id = $1 AND EXISTS (SELECT 1 FROM jsonb_array_elements(c.forum_tags) x WHERE x->>'emoji' LIKE $2)",
        )
        .bind(id)
        .bind(&end)
        .execute(&st.db)
        .await?;
    }
    audit(&st, id, u.id, "emoji_delete", "emoji", Some(eid), json!({})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({ "ok": true })))
}

async fn get_emoji(State(st): State<AppState>, _u: AuthUser, Path(eid): Path<i64>) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar("SELECT jsonb_build_object('id', id, 'name', name, 'url', url, 'kind', kind) FROM emojis WHERE id = $1 AND server_id IS NOT NULL").bind(eid).fetch_optional(&st.db).await?;
    Ok(Json(v.ok_or_else(|| AppError::not_found("Emoji introuvable"))?))
}

/// Image d'un emoji personnalisé par son identifiant, sans être membre du serveur d'origine :
/// une réaction ou un message peut contenir l'emoji d'un autre serveur.
async fn emoji_image(State(st): State<AppState>, Path(eid): Path<i64>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let url: Option<String> = sqlx::query_scalar("SELECT url FROM emojis WHERE id = $1 AND server_id IS NOT NULL").bind(eid).fetch_optional(&st.db).await.ok().flatten();
    match url {
        Some(u) if u.starts_with("/media/") => axum::response::Redirect::permanent(&u).into_response(),
        _ => axum::http::StatusCode::NOT_FOUND.into_response(),
    }
}

// ------------------------------------------------------------------ Événements communautaires

async fn list_events(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Non membre"))?;
    let v: Option<Value> = sqlx::query_scalar(
        "SELECT jsonb_agg(to_jsonb(e) || jsonb_build_object(
            'interested_count', (SELECT count(*) FROM event_interests WHERE event_id = e.id),
            'interested', EXISTS(SELECT 1 FROM event_interests WHERE event_id = e.id AND user_id = $2)) ORDER BY e.starts_at)
         FROM events e WHERE server_id = $1 AND coalesce(e.ends_at, e.starts_at + interval '3 hours') > now() - interval '1 day'",
    )
    .bind(id).bind(u.id).fetch_one(&st.db).await?;
    Ok(Json(v.unwrap_or(json!([]))))
}

#[derive(Deserialize)]
struct EventReq {
    title: Option<String>,
    description: Option<String>,
    location: Option<String>,
    channel_id: Option<i64>,
    starts_at: Option<DateTime<Utc>>,
    ends_at: Option<DateTime<Utc>>,
}

async fn check_event(st: &AppState, id: i64, title: &Option<String>, description: &Option<String>, location: &Option<String>, channel: Option<i64>) -> ApiResult<()> {
    check_len(title, 200, "Titre")?;
    check_len(description, 4000, "Description")?;
    check_len(location, 300, "Lieu")?;
    check_same_server(st, id, "channels", channel).await
}

async fn create_event(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<EventReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_EVENTS).await?;
    let title = r.title.unwrap_or_default();
    let starts = r.starts_at.ok_or_else(|| AppError::bad_request("Date de début requise"))?;
    if title.trim().is_empty() || starts < Utc::now() - chrono::Duration::minutes(5) {
        return Err(AppError::bad_request("Titre requis et date dans le futur"));
    }
    check_event(&st, id, &Some(title.clone()), &r.description, &r.location, r.channel_id).await?;
    check_room(&st, id, "(SELECT server_id FROM events WHERE starts_at > now()) e", 200, "événements à venir").await?;
    let v: Value = sqlx::query_scalar(
        "INSERT INTO events (server_id, creator_id, title, description, location, channel_id, starts_at, ends_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING to_jsonb(events)",
    )
    .bind(id).bind(u.id).bind(title.trim()).bind(r.description.unwrap_or_default()).bind(r.location.unwrap_or_default())
    .bind(r.channel_id).bind(starts).bind(r.ends_at)
    .fetch_one(&st.db).await?;
    sqlx::query("INSERT INTO event_interests (event_id, user_id) VALUES ($1,$2)").bind(v["id"].as_i64()).bind(u.id).execute(&st.db).await?;
    audit(&st, id, u.id, "event_create", "event", v["id"].as_i64(), json!({"title": title})).await;
    broadcast_server(&st, id, event("EVENT_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(v))
}

async fn update_event(State(st): State<AppState>, u: AuthUser, Path((id, eid)): Path<(i64, i64)>, Json(r): Json<EventReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_EVENTS).await?;
    check_event(&st, id, &r.title, &r.description, &r.location, r.channel_id).await?;
    let v: Value = sqlx::query_scalar(
        "UPDATE events SET title = COALESCE($3, title), description = COALESCE($4, description), location = COALESCE($5, location),
            channel_id = COALESCE($6, channel_id), starts_at = COALESCE($7, starts_at), ends_at = COALESCE($8, ends_at),
            reminded = CASE WHEN $7::timestamptz IS NULL THEN reminded ELSE FALSE END
         WHERE id = $1 AND server_id = $2 RETURNING to_jsonb(events)",
    )
    .bind(eid).bind(id).bind(r.title).bind(r.description).bind(r.location).bind(r.channel_id).bind(r.starts_at).bind(r.ends_at)
    .fetch_one(&st.db).await?;
    audit(&st, id, u.id, "event_update", "event", Some(eid), json!({"title": v["title"]})).await;
    broadcast_server(&st, id, event("EVENT_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(v))
}

async fn delete_event(State(st): State<AppState>, u: AuthUser, Path((id, eid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_EVENTS).await?;
    sqlx::query("DELETE FROM events WHERE id = $1 AND server_id = $2").bind(eid).bind(id).execute(&st.db).await?;
    audit(&st, id, u.id, "event_delete", "event", Some(eid), json!({})).await;
    broadcast_server(&st, id, event("EVENT_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({ "ok": true })))
}

async fn add_interest(State(st): State<AppState>, u: AuthUser, Path((id, eid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Non membre"))?;
    sqlx::query("INSERT INTO event_interests (event_id, user_id) SELECT $1, $3 FROM events WHERE id = $1 AND server_id = $2 ON CONFLICT DO NOTHING")
        .bind(eid).bind(id).bind(u.id).execute(&st.db).await?;
    Ok(Json(json!({ "interested": true })))
}

async fn remove_interest(State(st): State<AppState>, u: AuthUser, Path((_id, eid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM event_interests WHERE event_id = $1 AND user_id = $2").bind(eid).bind(u.id).execute(&st.db).await?;
    Ok(Json(json!({ "interested": false })))
}

/// Tâche de fond : rappels automatiques 15 minutes avant un événement.
pub async fn event_reminders(st: &AppState) {
    let due: Result<Vec<(i64, i64, String, DateTime<Utc>)>, _> = sqlx::query_as(
        "UPDATE events SET reminded = TRUE WHERE NOT reminded AND starts_at <= now() + interval '15 minutes' AND starts_at > now() - interval '5 minutes'
         RETURNING id, server_id, title, starts_at",
    )
    .fetch_all(&st.db)
    .await;
    for (eid, sid, title, starts) in due.unwrap_or_default() {
        // Seulement les intéressés encore membres du serveur.
        let users: Vec<i64> = sqlx::query_scalar(
            "SELECT i.user_id FROM event_interests i JOIN server_members m ON m.server_id = $2 AND m.user_id = i.user_id WHERE i.event_id = $1",
        )
        .bind(eid).bind(sid).fetch_all(&st.db).await.unwrap_or_default();
        let several = users.len() >= 2;
        for uid in users {
            if several {
                crate::social::quests::hit(st, uid, "event", &eid.to_string()).await;
            }
            notify(&st, uid, "event_reminder", json!({"event_id": eid, "server_id": sid, "title": title, "starts_at": starts})).await;
        }
    }
}

// ------------------------------------------------------------------ Rôle Zouplin+ du serveur officiel

/// Rôle « Zouplin+ » du serveur officiel : créé au besoin (violet, affiché à part dans la liste).
async fn official_plus_role(st: &AppState) -> Option<(i64, i64)> {
    let sid: i64 = sqlx::query_scalar("SELECT id FROM servers WHERE is_official LIMIT 1").fetch_optional(&st.db).await.ok()??;
    if let Ok(Some(rid)) = sqlx::query_scalar::<_, i64>("SELECT id FROM roles WHERE server_id = $1 AND name = 'Zouplin+' LIMIT 1")
        .bind(sid)
        .fetch_optional(&st.db)
        .await
    {
        return Some((sid, rid));
    }
    // Juste au-dessus de « Membre » : ne donne aucune permission, seulement la couleur et le groupe.
    let rid: i64 = sqlx::query_scalar(
        "INSERT INTO roles (server_id, name, color, permissions, position, hoist)
         VALUES ($1, 'Zouplin+', '#c084fc', 0,
                 coalesce((SELECT position + 1 FROM roles WHERE server_id = $1 AND name = 'Membre' LIMIT 1), 1), TRUE)
         RETURNING id",
    )
    .bind(sid)
    .fetch_one(&st.db)
    .await
    .ok()?;
    broadcast_server(st, sid, event("SERVER_UPDATE", json!({"server_id": sid}))).await;
    Some((sid, rid))
}

/// Donne ou retire le rôle Zouplin+ selon l'abonnement (offert, retiré ou expiré).
pub async fn sync_plus_role(st: &AppState, user_id: i64) {
    let plus: bool = sqlx::query_scalar("SELECT coalesce(plus_until > now(), false) FROM users WHERE id = $1")
        .bind(user_id)
        .fetch_optional(&st.db)
        .await
        .ok()
        .flatten()
        .unwrap_or(false);
    let Some((sid, rid)) = official_plus_role(st).await else { return };
    let changed = if plus {
        sqlx::query(
            "INSERT INTO member_roles (server_id, user_id, role_id)
             SELECT $1, $2, $3 WHERE EXISTS (SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2)
             ON CONFLICT DO NOTHING",
        )
        .bind(sid).bind(user_id).bind(rid).execute(&st.db).await
    } else {
        sqlx::query("DELETE FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id = $3")
            .bind(sid).bind(user_id).bind(rid).execute(&st.db).await
    };
    if matches!(changed, Ok(ref r) if r.rows_affected() > 0) {
        broadcast_server(st, sid, event("MEMBER_UPDATE", json!({"server_id": sid, "user_id": user_id}))).await;
    }
}

/// Toutes les minutes : retire le rôle aux abonnements arrivés à échéance.
pub async fn expire_plus_roles(st: &AppState) {
    let ids: Vec<i64> = sqlx::query_scalar(
        "SELECT mr.user_id FROM member_roles mr JOIN roles r ON r.id = mr.role_id JOIN servers s ON s.id = r.server_id
         JOIN users u ON u.id = mr.user_id
         WHERE s.is_official AND r.name = 'Zouplin+' AND NOT coalesce(u.plus_until > now(), false)",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for id in ids {
        sync_plus_role(st, id).await;
        crate::users::broadcast_user_update(st, id).await;
    }
}
