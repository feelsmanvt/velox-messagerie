//! Annonces envoyées vers d'autres serveurs :
//! - salon d'annonces suivi : ses annonces sont publiées dans un salon choisi d'un autre serveur ;
//! - serveurs alliés : si les deux ont accepté, leurs annonces arrivent dans le canal des alliés de l'autre.
//!
//! Une copie n'a ni mention ni notification, suit les modifications de l'original et disparaît avec
//! lui (`messages.copy_of`). Elle n'est jamais envoyée plus loin : pas de boucle entre serveurs.

use axum::{
    extract::{Path, Query, State},
    routing::{delete, get, post, put},
    Json, Router,
};
use chrono::{DateTime, Utc};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{audit, broadcast_server, member_perms, pages, perm, require_channel_perm, require_perm};
use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::{self, ChannelCtx},
    notifications::{event, notify},
    state::AppState,
    webhooks,
};

const MAX_FOLLOWERS: i64 = 500;
const MAX_FOLLOWED: i64 = 30;
const MAX_ALLIES: i64 = 30;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/channels/{id}/follow", post(follow))
        .route("/channels/{id}/follows", get(channel_follows))
        .route("/follows/{fid}", delete(unfollow))
        .route("/servers/{id}/allies", get(allies).post(propose))
        .route("/servers/{id}/allies/search", get(search))
        .route("/servers/{id}/allies-channel", put(set_channel))
        .route("/servers/{id}/allies/{aid}", post(answer).delete(end))
}

static MENTIONS: Lazy<Regex> = Lazy::new(|| Regex::new(r"<@&?\d{1,18}>|<#\d{1,18}>|@(?:everyone|here)\b").unwrap());
static SPACES: Lazy<Regex> = Lazy::new(|| Regex::new(r" {2,}").unwrap());

/// Texte sans mention ni ping.
pub fn plain(text: &str) -> String {
    let mut t = text.to_string();
    // Répété : « @every<@1>one » ne reforme pas une mention une fois nettoyé.
    while MENTIONS.is_match(&t) {
        t = MENTIONS.replace_all(&t, "").into_owned();
    }
    SPACES.replace_all(&t, " ").trim().to_string()
}

// ------------------------------------------------------------------ Envoi des copies

/// Une annonce vient d'être publiée : copiée chez ceux qui suivent le salon, puis chez les alliés.
pub async fn forward(st: &AppState, sid: i64, cid: i64, mid: i64) {
    if let Err(e) = send_copies(st, sid, cid, mid).await {
        tracing::warn!(cid, "annonce suivie : {e:?}");
    }
}

async fn send_copies(st: &AppState, sid: i64, cid: i64, mid: i64) -> ApiResult<()> {
    let row: Option<(String, Value, String, bool, bool, String, Option<String>, Option<i64>)> = sqlx::query_as(
        "SELECT m.content, m.attachments, c.name, c.followable, channel_is_public(c.id), s.name, s.icon_url, s.allies_channel_id
           FROM messages m JOIN channels c ON c.id = m.channel_id JOIN servers s ON s.id = c.server_id
          WHERE m.id = $1 AND c.id = $2 AND c.kind = 'announcement' AND m.kind IN ('default', 'voice') AND m.expires_at IS NULL",
    )
    .bind(mid)
    .bind(cid)
    .fetch_optional(&st.db)
    .await?;
    let Some((content, files, channel, followable, public, server, icon, own_allies)) = row else { return Ok(()) };
    let text = plain(&content);
    let files = files.as_array().cloned().unwrap_or_default();
    if text.is_empty() && files.is_empty() {
        return Ok(());
    }
    let mut done = std::collections::HashSet::from([cid]);
    let hook = |name: String, source: &str| json!({"name": name, "avatar_url": icon, "source": source, "server_id": sid});
    // Alliés : seulement les annonces que tout le monde voit sur ce serveur, hors canal des alliés.
    if public && own_allies != Some(cid) {
        let list: Vec<(String, i64)> = sqlx::query_as(
            "SELECT s.name, c.id FROM server_alliances a JOIN servers s ON s.id = CASE WHEN a.from_id = $1 THEN a.to_id ELSE a.from_id END
               JOIN channels c ON c.id = s.allies_channel_id AND c.server_id = s.id AND NOT c.is_ticket
              WHERE a.status = 'accepted' AND $1 IN (a.from_id, a.to_id) ORDER BY s.name",
        )
        .bind(sid)
        .fetch_all(&st.db)
        .await?;
        for (_, target) in &list {
            if done.insert(*target) {
                let _ = messaging::post_copy(st, *target, mid, &text, files.clone(), hook(server.clone(), "ally")).await;
            }
        }
        if let (Some(own), false) = (own_allies, list.is_empty()) {
            let mut h = hook(server.clone(), "ally_own");
            h["also"] = json!(list.iter().map(|x| &x.0).collect::<Vec<_>>());
            let _ = messaging::post_copy(st, own, mid, &text, files.clone(), h).await;
        }
    }
    if followable {
        let list: Vec<i64> = sqlx::query_scalar("SELECT target_id FROM announcement_follows WHERE source_id = $1 ORDER BY id").bind(cid).fetch_all(&st.db).await?;
        for target in list {
            if done.insert(target) {
                let _ = messaging::post_copy(st, target, mid, &text, files.clone(), hook(format!("{server} · {channel}"), "follow")).await;
            }
        }
    }
    Ok(())
}

// ------------------------------------------------------------------ Suivre un salon

#[derive(Deserialize)]
struct FollowReq {
    /// Salon de son propre serveur où publier les annonces.
    channel_id: i64,
}

async fn follow(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<FollowReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "alliance")?;
    let ctx = messaging::channel_ctx(&st, u.id, id).await?;
    let sid = ctx.server_id.ok_or_else(|| AppError::bad_request("Seul un salon d'annonces peut être suivi"))?;
    let (ok, name): (bool, String) = sqlx::query_as("SELECT kind = 'announcement' AND followable, name FROM channels WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    if !ok {
        return Err(AppError::forbidden("Ce salon ne peut pas être suivi"));
    }
    let target: Option<i64> = sqlx::query_scalar("SELECT server_id FROM channels WHERE id = $1").bind(r.channel_id).fetch_optional(&st.db).await?.flatten();
    let target = target.ok_or_else(|| AppError::not_found("Salon introuvable"))?;
    if target == sid {
        return Err(AppError::bad_request("Choisissez un salon d'un autre serveur"));
    }
    require_channel_perm(&st, target, r.channel_id, u.id, perm::MANAGE_CHANNELS).await?;
    webhooks::check_channel(&st, target, r.channel_id, u.id).await?;
    let (followers, followed): (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM announcement_follows WHERE source_id = $1),
                (SELECT count(*) FROM announcement_follows f JOIN channels c ON c.id = f.target_id WHERE c.server_id = $2)",
    )
    .bind(id)
    .bind(target)
    .fetch_one(&st.db)
    .await?;
    if followers >= MAX_FOLLOWERS || followed >= MAX_FOLLOWED {
        return Err(AppError::bad_request("Limite atteinte : un serveur suit 30 salons au plus"));
    }
    let done = sqlx::query("INSERT INTO announcement_follows (source_id, target_id) VALUES ($1,$2) ON CONFLICT DO NOTHING").bind(id).bind(r.channel_id).execute(&st.db).await?;
    if done.rows_affected() == 0 {
        return Err(AppError::conflict("Ce salon est déjà suivi ici"));
    }
    audit(&st, target, u.id, "follow_add", "channel", Some(r.channel_id), json!({"name": name})).await;
    Ok(Json(json!({"ok": true})))
}

/// Serveurs qui suivent ce salon, et salons suivis ici.
async fn channel_follows(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let sid: Option<i64> = sqlx::query_scalar("SELECT server_id FROM channels WHERE id = $1").bind(id).fetch_optional(&st.db).await?.flatten();
    require_channel_perm(&st, sid.ok_or_else(|| AppError::not_found("Salon introuvable"))?, id, u.id, perm::MANAGE_CHANNELS).await?;
    let v: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'followers', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'server', s.name, 'icon_url', s.icon_url, 'created_at', f.created_at) ORDER BY f.id), '[]')
                            FROM announcement_follows f JOIN channels c ON c.id = f.target_id JOIN servers s ON s.id = c.server_id WHERE f.source_id = $1),
            'following', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'server', s.name, 'icon_url', s.icon_url, 'channel', c.name) ORDER BY f.id), '[]')
                            FROM announcement_follows f JOIN channels c ON c.id = f.source_id JOIN servers s ON s.id = c.server_id WHERE f.target_id = $1))",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

/// Fin du suivi, par l'un ou l'autre des deux serveurs.
async fn unfollow(State(st): State<AppState>, u: AuthUser, Path(fid): Path<i64>) -> ApiResult<Json<Value>> {
    let gone = || AppError::not_found("Ce suivi n'existe plus");
    let row: Option<(i64, i64, i64, i64, String)> = sqlx::query_as(
        "SELECT a.id, a.server_id, b.id, b.server_id, a.name FROM announcement_follows f JOIN channels a ON a.id = f.source_id JOIN channels b ON b.id = f.target_id WHERE f.id = $1",
    )
    .bind(fid)
    .fetch_optional(&st.db)
    .await?;
    let (source, from, target, to, name) = row.ok_or_else(gone)?;
    let side = if require_channel_perm(&st, to, target, u.id, perm::MANAGE_CHANNELS).await.is_ok() {
        (to, target)
    } else if require_channel_perm(&st, from, source, u.id, perm::MANAGE_CHANNELS).await.is_ok() {
        (from, source)
    } else {
        return Err(gone());
    };
    sqlx::query("DELETE FROM announcement_follows WHERE id = $1").bind(fid).execute(&st.db).await?;
    audit(&st, side.0, u.id, "follow_remove", "channel", Some(side.1), json!({"name": name})).await;
    Ok(Json(json!({"ok": true})))
}

// ------------------------------------------------------------------ Alliés

/// Alliés d'un serveur (tout membre) et demandes en cours (« Gérer le serveur »).
async fn allies(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let perms = member_perms(&st, id, u.id).await?.filter(|p| *p & perm::VIEW_CHANNELS != 0).ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    let manage = perms & perm::MANAGE_SERVER != 0;
    #[allow(clippy::type_complexity)]
    let rows: Vec<(i64, String, bool, String, Option<DateTime<Utc>>, i64, String, Option<String>, i64, Option<String>, bool)> = sqlx::query_as(
        "SELECT a.id, a.status, a.from_id = $1, a.message, a.decided_at, s.id, s.name, s.icon_url, (SELECT count(*) FROM server_members WHERE server_id = s.id),
                (SELECT slug FROM server_pages WHERE server_id = s.id AND enabled), s.is_public
           FROM server_alliances a JOIN servers s ON s.id = CASE WHEN a.from_id = $1 THEN a.to_id ELSE a.from_id END
          WHERE $1 IN (a.from_id, a.to_id) AND a.status <> 'refused' AND (a.status = 'accepted' OR $2) ORDER BY a.id",
    )
    .bind(id)
    .bind(manage)
    .fetch_all(&st.db)
    .await?;
    let (mut list, mut received, mut sent) = (vec![], vec![], vec![]);
    for (aid, status, mine, message, since, sid, name, icon, members, slug, public) in rows {
        let mut v = json!({"id": aid, "server_id": sid, "name": name, "icon_url": icon});
        if status == "accepted" {
            v["members"] = json!(members);
            v["since"] = json!(since);
            v["last"] = pages::last_announcement(&st, sid).await?;
            v["slug"] = json!(slug);
            v["public"] = json!(public);
            list.push(v);
        } else if mine {
            sent.push(v);
        } else {
            v["message"] = json!(message);
            received.push(v);
        }
    }
    let channel: Option<i64> = sqlx::query_scalar("SELECT allies_channel_id FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    Ok(Json(json!({"channel_id": channel, "allies": list, "received": received, "sent": sent})))
}

#[derive(Deserialize)]
struct SearchQ {
    q: String,
}

/// Serveurs à qui proposer une alliance : publics, avec une page, ou dont on est membre.
async fn search(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Query(q): Query<SearchQ>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    st.actions.check(&st.db, u.id, "global_search")?;
    let text: String = q.q.trim().chars().filter(|c| !c.is_control()).take(60).collect::<String>().replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
    // Adresse de page collée en entier.
    let slug = q.q.trim().rsplit('/').next().unwrap_or("").replace('\0', "").to_lowercase();
    if text.is_empty() {
        return Ok(Json(json!([])));
    }
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]') FROM (
            SELECT s.id, s.name, s.icon_url, (SELECT count(*) FROM server_members WHERE server_id = s.id) AS members
              FROM servers s LEFT JOIN server_pages p ON p.server_id = s.id AND p.enabled
             WHERE s.id <> $1 AND (s.name ILIKE '%' || $3 || '%' OR p.slug = $4)
               AND (s.is_public OR p.server_id IS NOT NULL OR EXISTS(SELECT 1 FROM server_members WHERE server_id = s.id AND user_id = $2))
               AND NOT EXISTS(SELECT 1 FROM server_alliances a WHERE a.status <> 'refused' AND $1 IN (a.from_id, a.to_id) AND s.id IN (a.from_id, a.to_id))
             ORDER BY 4 DESC LIMIT 8) x",
    )
    .bind(id)
    .bind(u.id)
    .bind(text)
    .bind(slug)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct ChannelReq {
    channel_id: Option<i64>,
}

async fn set_channel(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ChannelReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    if let Some(c) = r.channel_id {
        webhooks::check_channel(&st, id, c, u.id).await?;
    }
    sqlx::query("UPDATE servers SET allies_channel_id = $2 WHERE id = $1").bind(id).bind(r.channel_id).execute(&st.db).await?;
    audit(&st, id, u.id, "allies_channel", "channel", r.channel_id, json!({})).await;
    broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(json!({"ok": true})))
}

async fn count_allies(st: &AppState, id: i64) -> ApiResult<i64> {
    Ok(sqlx::query_scalar("SELECT count(*) FROM server_alliances WHERE status <> 'refused' AND $1 IN (from_id, to_id) AND (status = 'accepted' OR from_id = $1)").bind(id).fetch_one(&st.db).await?)
}

async fn owner_and_name(st: &AppState, id: i64) -> ApiResult<(i64, String)> {
    Ok(sqlx::query_as("SELECT owner_id, name FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?)
}

#[derive(Deserialize)]
struct ProposeReq {
    server_id: i64,
    #[serde(default)]
    message: String,
}

async fn propose(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ProposeReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "alliance")?;
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let message = r.message.trim();
    if message.chars().count() > 300 {
        return Err(AppError::bad_request("Message : 300 caractères maximum"));
    }
    // Comme dans la recherche : on ne contacte pas un serveur privé dont on ignore l'existence.
    if r.server_id == id || !(pages::open_to_all(&st, r.server_id).await? || member_perms(&st, r.server_id, u.id).await?.is_some()) {
        return Err(AppError::not_found("Serveur introuvable"));
    }
    if count_allies(&st, id).await? >= MAX_ALLIES {
        return Err(AppError::bad_request("30 alliés au plus par serveur"));
    }
    // Demande refusée depuis moins de 7 jours : on ne la renvoie pas. Une demande croisée se répond, elle ne se double pas.
    let done = sqlx::query(
        "INSERT INTO server_alliances (from_id, to_id, message) VALUES ($1,$2,$3)
         ON CONFLICT (least(from_id, to_id), greatest(from_id, to_id)) DO UPDATE SET from_id = $1, to_id = $2, message = $3, status = 'pending', created_at = now(), decided_at = NULL
          WHERE server_alliances.status = 'refused' AND (server_alliances.decided_at < now() - interval '7 days' OR server_alliances.to_id = $1)",
    )
    .bind(id)
    .bind(r.server_id)
    .bind(message)
    .execute(&st.db)
    .await?;
    if done.rows_affected() == 0 {
        return Err(AppError::conflict("Une demande existe déjà entre ces deux serveurs, ou elle a été refusée il y a moins de 7 jours"));
    }
    let (_, from) = owner_and_name(&st, id).await?;
    let (owner, to) = owner_and_name(&st, r.server_id).await?;
    audit(&st, id, u.id, "alliance_propose", "server", Some(r.server_id), json!({"name": to})).await;
    notify(&st, owner, "server_notice", json!({"server_name": to, "server_id": r.server_id, "tab": "allies", "text": format!("« {from} » vous propose une alliance. Répondez dans les paramètres du serveur.")})).await;
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
struct AnswerReq {
    accept: bool,
}

async fn answer(State(st): State<AppState>, u: AuthUser, Path((id, aid)): Path<(i64, i64)>, Json(r): Json<AnswerReq>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    if r.accept && count_allies(&st, id).await? >= MAX_ALLIES {
        return Err(AppError::bad_request("30 alliés au plus par serveur"));
    }
    // Seul le serveur qui a reçu la demande y répond.
    let from: Option<i64> = sqlx::query_scalar("UPDATE server_alliances SET status = $3, decided_at = now() WHERE id = $1 AND to_id = $2 AND status = 'pending' RETURNING from_id")
        .bind(aid)
        .bind(id)
        .bind(if r.accept { "accepted" } else { "refused" })
        .fetch_optional(&st.db)
        .await?;
    let from = from.ok_or_else(|| AppError::not_found("Cette demande n'existe plus"))?;
    let (owner, from_name) = owner_and_name(&st, from).await?;
    let (_, name) = owner_and_name(&st, id).await?;
    audit(&st, id, u.id, if r.accept { "alliance_accept" } else { "alliance_refuse" }, "server", Some(from), json!({"name": from_name})).await;
    let text = if r.accept { format!("« {name} » accepte votre alliance.") } else { format!("« {name} » n'accepte pas votre alliance.") };
    notify(&st, owner, "server_notice", json!({"server_name": from_name, "server_id": from, "tab": "allies", "text": text})).await;
    Ok(Json(json!({"ok": true})))
}

/// Fin d'une alliance (l'un ou l'autre), ou demande envoyée annulée.
async fn end(State(st): State<AppState>, u: AuthUser, Path((id, aid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let row: Option<(i64, String)> = sqlx::query_as(
        "DELETE FROM server_alliances WHERE id = $1 AND (from_id = $2 OR (to_id = $2 AND status = 'accepted')) AND status <> 'refused'
         RETURNING CASE WHEN from_id = $2 THEN to_id ELSE from_id END, status",
    )
    .bind(aid)
    .bind(id)
    .fetch_optional(&st.db)
    .await?;
    let (other, status) = row.ok_or_else(|| AppError::not_found("Cette alliance n'existe plus"))?;
    let (owner, other_name) = owner_and_name(&st, other).await?;
    audit(&st, id, u.id, "alliance_end", "server", Some(other), json!({"name": other_name})).await;
    if status == "accepted" {
        let (_, name) = owner_and_name(&st, id).await?;
        notify(&st, owner, "server_notice", json!({"server_name": other_name, "server_id": other, "tab": "allies", "text": format!("« {name} » a mis fin à votre alliance.")})).await;
    }
    Ok(Json(json!({"ok": true})))
}

/// Le message vient d'un salon d'annonces d'un serveur : ses copies sont à envoyer.
pub fn concerns(ctx: &ChannelCtx) -> bool {
    ctx.kind == "announcement" && ctx.server_id.is_some()
}

#[cfg(test)]
mod tests {
    use super::plain;
    #[test]
    fn mentions_removed() {
        assert_eq!(plain("@everyone Tournoi <@12> vendredi <@&3>"), "Tournoi vendredi");
        assert_eq!(plain("@every<@1>one salut"), "salut");
        assert_eq!(plain("a@hereford.fr"), "a@hereford.fr");
        assert_eq!(plain("Ligne 1\n\nLigne 2 <:feu:4>"), "Ligne 1\n\nLigne 2 <:feu:4>");
    }
}
