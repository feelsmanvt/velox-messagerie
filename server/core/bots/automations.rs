//! Automatisations : « quand ceci arrive, si…, alors faire cela ». Toutes les actions existent, y compris
//! bannir, mais une automatisation agit au nom de la personne qui l'a enregistrée : chaque action passe
//! par les mêmes fonctions et les mêmes contrôles que si cette personne la faisait à la main.
//!
//! Les messages envoyés n'ont pas d'auteur : ils ne déclenchent jamais une autre automatisation.
//! Ce fichier contient aussi le bot `replies` (réponses automatiques).

use std::time::{Duration, Instant};

use axum::{
    extract::{Path, State},
    routing::{get, post, put},
    Json, Router,
};
use dashmap::DashMap;
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    servers::{self, perm},
    state::AppState,
    users::MINI_USER_SQL,
};

const MAX: i64 = 20;
/// Exécutions par minute et par serveur : une arrivée massive ne noie pas le serveur.
const PER_MINUTE: u32 = 60;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/automations", get(list).post(create))
        .route("/servers/{id}/automations/test", post(test))
        .route("/servers/{id}/automations/{aid}", put(update).patch(toggle).delete(remove))
}

// ------------------------------------------------------------------ Règles

#[derive(Serialize, Deserialize, Clone)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Trigger {
    Join,
    Leave,
    /// `what` : any, link, image, words (contient un de ces mots) ou exact.
    Message {
        what: String,
        #[serde(default)]
        words: Vec<String>,
        #[serde(default)]
        channels: Vec<i64>,
    },
    Reaction {
        #[serde(default)]
        emoji: String,
        #[serde(default)]
        channels: Vec<i64>,
    },
    VoiceJoin {
        #[serde(default)]
        channels: Vec<i64>,
    },
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Cond {
    JoinedWithin { days: i32 },
    AccountWithin { hours: i32 },
    HasRole { role_id: i64 },
    NotRole { role_id: i64 },
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Action {
    /// Sans salon : là où c'est arrivé.
    Message { channel_id: Option<i64>, text: String },
    Notify { text: String },
    Delete,
    React { emoji: String },
    Thread { name: String },
    Pin,
    RoleAdd { role_id: i64 },
    RoleRemove { role_id: i64 },
    Warn { reason: String },
    Timeout { seconds: i64, reason: String },
    Quarantine { reason: String },
    Kick,
    Ban { reason: String, delete_messages: bool },
}

impl Action {
    fn label(&self) -> &'static str {
        match self {
            Action::Message { .. } => "envoyer un message",
            Action::Notify { .. } => "prévenir l'équipe",
            Action::Delete => "supprimer le message",
            Action::React { .. } => "ajouter une réaction",
            Action::Thread { .. } => "ouvrir une discussion",
            Action::Pin => "épingler le message",
            Action::RoleAdd { .. } => "donner un rôle",
            Action::RoleRemove { .. } => "retirer un rôle",
            Action::Warn { .. } => "avertir",
            Action::Timeout { .. } => "exclure temporairement",
            Action::Quarantine { .. } => "mettre en quarantaine",
            Action::Kick => "expulser",
            Action::Ban { .. } => "bannir",
        }
    }

    /// Permission de base, vérifiée dès l'enregistrement pour prévenir tout de suite.
    fn needs(&self) -> i64 {
        match self {
            Action::Message { .. } | Action::Notify { .. } | Action::React { .. } | Action::Thread { .. } => 0,
            Action::Delete => perm::MANAGE_MESSAGES,
            Action::Pin => perm::PIN_MESSAGES,
            Action::RoleAdd { .. } | Action::RoleRemove { .. } => perm::MANAGE_ROLES,
            Action::Ban { .. } => perm::BAN_MEMBERS,
            _ => perm::KICK_MEMBERS,
        }
    }

    fn on_message(&self) -> bool {
        matches!(self, Action::Delete | Action::React { .. } | Action::Thread { .. } | Action::Pin)
    }

    fn on_member(&self) -> bool {
        matches!(self, Action::RoleAdd { .. } | Action::RoleRemove { .. } | Action::Warn { .. } | Action::Timeout { .. } | Action::Quarantine { .. } | Action::Kick)
    }
}

#[derive(Deserialize)]
struct Draft {
    name: String,
    trigger: Trigger,
    #[serde(default)]
    conditions: Vec<Cond>,
    actions: Vec<Action>,
    #[serde(default = "yes")]
    enabled: bool,
    /// Modèle de la galerie dont elle vient.
    #[serde(default)]
    template: Option<i64>,
}

fn yes() -> bool {
    true
}

fn cut(s: &mut String, max: usize) {
    *s = s.trim().chars().filter(|c| !c.is_control() || *c == '\n').take(max).collect();
}

async fn check(st: &AppState, sid: i64, u: &AuthUser, r: &mut Draft) -> ApiResult<()> {
    let perms = servers::require_perm(st, sid, u.id, perm::MANAGE_SERVER).await?;
    let bad = |m: &str| Err(AppError::bad_request(m));
    cut(&mut r.name, 60);
    if r.name.is_empty() {
        return bad("Donnez un nom à cette automatisation");
    }
    if r.actions.is_empty() || r.actions.len() > 10 || r.conditions.len() > 5 {
        return bad("De 1 à 10 actions, et 5 conditions au maximum");
    }
    let (mut channels, mut roles) = (Vec::new(), Vec::new());
    let message = matches!(r.trigger, Trigger::Message { .. } | Trigger::Reaction { .. });
    match &mut r.trigger {
        Trigger::Message { what, words, channels: c } => {
            for w in words.iter_mut() {
                cut(w, 100);
            }
            words.retain(|w| !w.is_empty());
            if !matches!(what.as_str(), "any" | "link" | "image" | "words" | "exact") || words.len() > 30 || (matches!(what.as_str(), "words" | "exact") && words.is_empty()) {
                return bad("Écrivez les mots à repérer (30 au maximum)");
            }
            channels.extend(c.iter().copied());
        }
        Trigger::Reaction { emoji, channels: c } => {
            cut(emoji, 80);
            channels.extend(c.iter().copied());
        }
        Trigger::VoiceJoin { channels: c } => channels.extend(c.iter().copied()),
        Trigger::Join | Trigger::Leave => {}
    }
    for c in &r.conditions {
        match c {
            Cond::JoinedWithin { days: n } if !(1..=3650).contains(n) => return bad("Nombre de jours : 1 à 3 650"),
            Cond::AccountWithin { hours: n } if !(1..=87600).contains(n) => return bad("Nombre d'heures : 1 à 87 600"),
            Cond::HasRole { role_id } | Cond::NotRole { role_id } => roles.push(*role_id),
            _ => {}
        }
    }
    let leave = matches!(r.trigger, Trigger::Leave);
    for a in &mut r.actions {
        if (a.on_message() && !message) || (a.on_member() && leave) {
            return Err(AppError::bad_request(format!("Impossible de « {} » pour ce déclencheur", a.label())));
        }
        if a.needs() != 0 && perms & (a.needs() | perm::ADMINISTRATOR) == 0 {
            return Err(AppError::forbidden(format!("Vous n'avez pas le droit de « {} » : l'automatisation ne l'aurait pas non plus", a.label())));
        }
        match a {
            Action::Message { channel_id, text } => {
                cut(text, 1500);
                if text.is_empty() {
                    return bad("Écrivez le message à envoyer");
                }
                match channel_id {
                    Some(c) => channels.push(*c),
                    None if !message => return bad("Choisissez le salon du message"),
                    None => {}
                }
            }
            Action::Notify { text } => {
                cut(text, 300);
                if text.is_empty() {
                    return bad("Écrivez l'alerte pour l'équipe");
                }
            }
            Action::Thread { name } => cut(name, 80),
            Action::React { emoji } => {
                cut(emoji, 80);
                if emoji.is_empty() {
                    return bad("Choisissez un emoji");
                }
            }
            Action::RoleAdd { role_id } | Action::RoleRemove { role_id } => roles.push(*role_id),
            Action::Warn { reason } | Action::Quarantine { reason } | Action::Ban { reason, .. } => cut(reason, 300),
            Action::Timeout { seconds, reason } => {
                cut(reason, 300);
                *seconds = (*seconds).clamp(60, 28 * 24 * 3600);
            }
            _ => {}
        }
    }
    channels.sort_unstable();
    channels.dedup();
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM channels WHERE server_id = $1 AND id = ANY($2)").bind(sid).bind(&channels).fetch_one(&st.db).await?;
    if n as usize != channels.len() {
        return bad("Un salon choisi n'existe plus");
    }
    roles.sort_unstable();
    roles.dedup();
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM roles WHERE server_id = $1 AND id = ANY($2)").bind(sid).bind(&roles).fetch_one(&st.db).await?;
    if n as usize != roles.len() {
        return bad("Un rôle choisi n'existe plus");
    }
    // Une action impossible pour cette personne est signalée tout de suite (rôle trop haut).
    let top = servers::top_role_position(st, sid, u.id).await?;
    for a in &r.actions {
        if let Action::RoleAdd { role_id } | Action::RoleRemove { role_id } = a {
            let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM roles WHERE id = $1 AND NOT is_default AND position < $2)").bind(role_id).bind(top).fetch_one(&st.db).await?;
            if !ok {
                return Err(AppError::forbidden("Vous ne pouvez pas donner ou retirer ce rôle"));
            }
        }
    }
    Ok(())
}

// ------------------------------------------------------------------ Réglages

async fn list(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let v: Value = sqlx::query_scalar(&format!(
        "SELECT jsonb_build_object('max', {MAX},
            'list', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'enabled', a.enabled, 'trigger', a.trigger, 'conditions', a.conditions, 'actions', a.actions,
                        'runs', CASE WHEN a.month = date_trunc('month', now())::date THEN a.month_runs ELSE 0 END,
                        'creator', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = a.creator_id)) ORDER BY a.id), '[]') FROM automations a WHERE a.server_id = $1),
            'runs', (SELECT coalesce(jsonb_agg(x.j), '[]') FROM (SELECT jsonb_build_object('id', r.id, 'name', a.name, 'error', r.error, 'at', r.created_at, 'user', (SELECT {MINI_USER_SQL} FROM users u WHERE u.id = r.user_id)) AS j
                        FROM automation_runs r JOIN automations a ON a.id = r.automation_id WHERE a.server_id = $1 ORDER BY r.id DESC LIMIT 20) x))"
    ))
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

async fn create(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(mut r): Json<Draft>) -> ApiResult<Json<Value>> {
    check(&st, id, &u, &mut r).await?;
    st.actions.check(&st.db, u.id, "automation_edit")?;
    let mut tx = st.db.begin().await?;
    sqlx::query("SELECT 1 FROM servers WHERE id = $1 FOR UPDATE").bind(id).execute(&mut *tx).await?;
    let aid: i64 = sqlx::query_scalar(
        "INSERT INTO automations (server_id, creator_id, name, enabled, trigger, conditions, actions) SELECT $1,$2,$3,$4,$5,$6,$7 WHERE (SELECT count(*) FROM automations WHERE server_id = $1) < $8 RETURNING id",
    )
    .bind(id)
    .bind(u.id)
    .bind(&r.name)
    .bind(r.enabled)
    .bind(json!(r.trigger))
    .bind(json!(r.conditions))
    .bind(json!(r.actions))
    .bind(MAX)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::bad_request("20 automatisations au maximum par serveur"))?;
    tx.commit().await?;
    if let Some(t) = r.template {
        super::gallery::installed(&st, id, t).await;
    }
    servers::audit(&st, id, u.id, "automation_create", "automation", Some(aid), json!({ "name": r.name })).await;
    Ok(Json(json!({ "id": aid })))
}

/// L'automatisation modifiée agit ensuite avec les droits de la personne qui l'enregistre.
async fn update(State(st): State<AppState>, u: AuthUser, Path((id, aid)): Path<(i64, i64)>, Json(mut r): Json<Draft>) -> ApiResult<Json<Value>> {
    check(&st, id, &u, &mut r).await?;
    st.actions.check(&st.db, u.id, "automation_edit")?;
    let n = sqlx::query("UPDATE automations SET creator_id = $3, name = $4, enabled = $5, trigger = $6, conditions = $7, actions = $8 WHERE id = $1 AND server_id = $2")
        .bind(aid)
        .bind(id)
        .bind(u.id)
        .bind(&r.name)
        .bind(r.enabled)
        .bind(json!(r.trigger))
        .bind(json!(r.conditions))
        .bind(json!(r.actions))
        .execute(&st.db)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(AppError::not_found("Automatisation introuvable"));
    }
    servers::audit(&st, id, u.id, "automation_update", "automation", Some(aid), json!({ "name": r.name })).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct Toggle {
    enabled: bool,
}

async fn toggle(State(st): State<AppState>, u: AuthUser, Path((id, aid)): Path<(i64, i64)>, Json(r): Json<Toggle>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let name: String = sqlx::query_scalar("UPDATE automations SET enabled = $3 WHERE id = $1 AND server_id = $2 RETURNING name")
        .bind(aid)
        .bind(id)
        .bind(r.enabled)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Automatisation introuvable"))?;
    servers::audit(&st, id, u.id, "automation_update", "automation", Some(aid), json!({ "name": name, "enabled": r.enabled })).await;
    Ok(Json(json!({ "ok": true })))
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path((id, aid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let name: String = sqlx::query_scalar("DELETE FROM automations WHERE id = $1 AND server_id = $2 RETURNING name").bind(aid).bind(id).fetch_optional(&st.db).await?.ok_or_else(|| AppError::not_found("Automatisation introuvable"))?;
    servers::audit(&st, id, u.id, "automation_delete", "automation", Some(aid), json!({ "name": name })).await;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct TestReq {
    draft: Draft,
    #[serde(default)]
    text: String,
    #[serde(default)]
    image: bool,
    /// Membre sur qui essayer ; par défaut, soi-même.
    user_id: Option<i64>,
}

/// « Essayer sans agir » : ce qui se passerait, sans rien faire.
async fn test(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(mut r): Json<TestReq>) -> ApiResult<Json<Value>> {
    check(&st, id, &u, &mut r.draft).await?;
    let uid = r.user_id.unwrap_or(u.id);
    let member: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2)").bind(id).bind(uid).fetch_one(&st.db).await?;
    if !member {
        return Err(AppError::not_found("Membre introuvable"));
    }
    let text = match &r.draft.trigger {
        Trigger::Message { what, words, .. } => text_matches(what, words, &r.text, r.image),
        _ => true,
    };
    let conds = conditions(&st, id, uid, &r.draft.conditions).await?;
    let mut steps = Vec::new();
    for a in &r.draft.actions {
        let why = allowed(&st, id, &u, uid, a).await.err();
        steps.push(json!({ "action": a, "ok": why.is_none(), "why": why }));
    }
    Ok(Json(json!({ "trigger": text, "conditions": conds, "steps": steps })))
}

// ------------------------------------------------------------------ Exécution

/// Ce qui vient d'arriver sur le serveur.
#[derive(Clone, Default)]
pub struct Happened {
    pub kind: &'static str,
    pub user_id: i64,
    pub channel_id: Option<i64>,
    /// Salon principal quand cela arrive dans une discussion.
    pub root_id: Option<i64>,
    pub message_id: Option<i64>,
    pub text: String,
    pub image: bool,
}

static LINK: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\b(?:https?://|www\.)\S|\b[a-z0-9-]+\.(?:com|net|org|fr|gg|io|me|co|xyz|app|dev|ru|cn|tk|info|link|shop|site|online|top)\b").unwrap());

/// Mots entiers, sans tenir compte des majuscules.
fn has_words(text: &str, words: &[String]) -> bool {
    let norm = |s: &str| format!(" {} ", s.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" "));
    let t = norm(text);
    words.iter().any(|w| {
        let n = norm(w);
        // Un « mot » fait seulement de signes (« ?! ») est cherché tel quel.
        if n.trim().is_empty() { text.contains(w.as_str()) } else { t.contains(&n) }
    })
}

fn text_matches(what: &str, words: &[String], text: &str, image: bool) -> bool {
    match what {
        "any" => true,
        "image" => image,
        "link" => LINK.is_match(text),
        "exact" => words.iter().any(|w| w.trim().to_lowercase() == text.trim().to_lowercase()),
        _ => has_words(text, words),
    }
}

fn fires(t: &Trigger, h: &Happened) -> bool {
    let here = |l: &[i64]| l.is_empty() || h.channel_id.is_some_and(|c| l.contains(&c)) || h.root_id.is_some_and(|c| l.contains(&c));
    match t {
        Trigger::Join => h.kind == "join",
        Trigger::Leave => h.kind == "leave",
        Trigger::Message { what, words, channels } => h.kind == "message" && here(channels) && text_matches(what, words, &h.text, h.image),
        Trigger::Reaction { emoji, channels } => h.kind == "reaction" && here(channels) && (emoji.is_empty() || *emoji == h.text),
        Trigger::VoiceJoin { channels } => h.kind == "voice" && here(channels),
    }
}

async fn conditions(st: &AppState, sid: i64, uid: i64, list: &[Cond]) -> ApiResult<bool> {
    for c in list {
        let (q, n) = match c {
            Cond::JoinedWithin { days } => ("SELECT joined_at > now() - make_interval(days => $3::int) FROM server_members WHERE server_id = $1 AND user_id = $2", *days as i64),
            Cond::AccountWithin { hours } => ("SELECT created_at > now() - make_interval(hours => $3::int) AND $1 > 0 FROM users WHERE id = $2", *hours as i64),
            Cond::HasRole { role_id } => ("SELECT EXISTS(SELECT 1 FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id = $3)", *role_id),
            Cond::NotRole { role_id } => ("SELECT NOT EXISTS(SELECT 1 FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id = $3)", *role_id),
        };
        if !sqlx::query_scalar::<_, bool>(q).bind(sid).bind(uid).bind(n).fetch_optional(&st.db).await?.unwrap_or(false) {
            return Ok(false);
        }
    }
    Ok(true)
}

/// La personne qui a créé l'automatisation pourrait-elle faire cela elle-même ?
async fn allowed(st: &AppState, sid: i64, by: &AuthUser, target: i64, a: &Action) -> Result<(), String> {
    let e = |x: AppError| x.message;
    let perms = servers::member_perms(st, sid, by.id).await.map_err(e)?.unwrap_or(0);
    if a.needs() != 0 && perms & (a.needs() | perm::ADMINISTRATOR) == 0 {
        return Err("la personne qui a créé l'automatisation n'a plus ce droit".into());
    }
    if a.on_member() || matches!(a, Action::Ban { .. }) {
        let owner: bool = sqlx::query_scalar("SELECT owner_id = $2 FROM servers WHERE id = $1").bind(sid).bind(target).fetch_one(&st.db).await.map_err(|x| e(x.into()))?;
        let role = matches!(a, Action::RoleAdd { .. } | Action::RoleRemove { .. });
        if (owner || servers::top_role_position(st, sid, target).await.map_err(e)? >= servers::top_role_position(st, sid, by.id).await.map_err(e)?) && !(role && target == by.id) {
            return Err("ce membre a un rôle trop haut".into());
        }
    }
    Ok(())
}

async fn act(st: &AppState, sid: i64, name: &str, by: &AuthUser, h: &Happened, a: &Action) -> Result<(), String> {
    let uid = h.user_id;
    allowed(st, sid, by, uid, a).await?;
    let (state, me) = (State(st.clone()), by.clone());
    let msg = || Ok::<_, String>((h.channel_id.ok_or("message introuvable")?, h.message_id.ok_or("message introuvable")?));
    let r: ApiResult<()> = match a {
        Action::Message { channel_id, text } => {
            let cid = channel_id.or(h.channel_id).ok_or("salon introuvable")?;
            let ctx = messaging::channel_ctx(st, by.id, cid).await.map_err(|x| x.message)?;
            if ctx.server_id != Some(sid) || !ctx.can(perm::SEND_MESSAGES) {
                return Err("impossible d'écrire dans ce salon".into());
            }
            let server: String = sqlx::query_scalar("SELECT name FROM servers WHERE id = $1").bind(sid).fetch_one(&st.db).await.map_err(|x| AppError::from(x).message)?;
            let text = text.replace("{user}", &format!("<@{uid}>")).replace("{server}", &server);
            messaging::post_webhook_message(st, cid, &text, json!({ "id": 0, "name": name, "avatar_url": null, "source": "automation" })).await.map(|_| ())
        }
        Action::Notify { text } => {
            let who: Option<String> = sqlx::query_scalar("SELECT coalesce(display_name, username) FROM users WHERE id = $1").bind(uid).fetch_optional(&st.db).await.ok().flatten();
            crate::moderation::reports::alert_team(st, sid, &format!("{} ({name})", text.replace("{user}", who.as_deref().unwrap_or("Un membre"))), "automations", &[]).await.map(|_| ())
        }
        Action::Delete => {
            let (c, m) = msg()?;
            messaging::delete_message(state, me, Path((c, m))).await.map(|_| ())
        }
        Action::React { emoji } => {
            let (c, m) = msg()?;
            messaging::add_reaction(state, me, Path((c, m, emoji.clone()))).await.map(|_| ())
        }
        Action::Pin => {
            let (c, m) = msg()?;
            messaging::pin(state, me, Path((c, m))).await.map(|_| ())
        }
        Action::Thread { name: title } => {
            let (c, m) = msg()?;
            let ctx = messaging::channel_ctx(st, by.id, c).await.map_err(|x| x.message)?;
            if ctx.kind == "thread" || !ctx.can(perm::SEND_MESSAGES) {
                return Err("pas de discussion possible ici".into());
            }
            let title = if title.is_empty() { h.text.lines().next().unwrap_or("").chars().take(60).collect() } else { title.clone() };
            messaging::make_thread(st, &ctx, m, uid, if title.trim().is_empty() { "Discussion" } else { &title }, None).await.map(|_| ())
        }
        Action::RoleAdd { role_id } => servers::timed_roles::give_now(st, &me, sid, uid, *role_id).await,
        Action::RoleRemove { role_id } => servers::timed_roles::take(state, me, Path((sid, uid, *role_id))).await.map(|_| ()),
        Action::Warn { reason } => crate::features::cases::warn(st, by, sid, uid, reason, None).await.map(|_| ()),
        Action::Timeout { seconds, reason } => crate::moderation::sanction(st, by, sid, uid, "timeout", *seconds, reason, false).await,
        Action::Kick => crate::moderation::sanction(st, by, sid, uid, "kick", 0, "", false).await,
        Action::Ban { reason, delete_messages } => crate::moderation::sanction(st, by, sid, uid, "ban", 0, reason, *delete_messages).await,
        Action::Quarantine { reason } => match super::quarantine::check_rank(st, sid, by.id, uid).await {
            Ok(()) => super::quarantine::isolate(st, sid, uid, Some(by.id), reason).await.map(|_| ()),
            Err(x) => Err(x),
        },
    };
    r.map_err(|x| x.message)
}

static RATE: Lazy<DashMap<i64, (Instant, u32)>> = Lazy::new(DashMap::new);

fn room(sid: i64) -> bool {
    let mut e = RATE.entry(sid).or_insert((Instant::now(), 0));
    if e.0.elapsed() > Duration::from_secs(60) {
        *e = (Instant::now(), 0);
    }
    e.1 += 1;
    e.1 <= PER_MINUTE
}

/// À appeler quand quelque chose arrive. Rend la main tout de suite.
pub fn fire(st: &AppState, sid: i64, h: Happened) {
    let st = st.clone();
    tokio::spawn(async move {
        if let Err(e) = run(&st, sid, &h).await {
            tracing::warn!("automatisations du serveur {sid} : {}", e.message);
        }
    });
}

async fn run(st: &AppState, sid: i64, h: &Happened) -> ApiResult<()> {
    let list: Vec<(i64, i64, String, Value, Value, Value)> =
        sqlx::query_as("SELECT id, creator_id, name, trigger, conditions, actions FROM automations WHERE server_id = $1 AND enabled ORDER BY id").bind(sid).fetch_all(&st.db).await?;
    if list.is_empty() {
        return Ok(());
    }
    let bot: bool = sqlx::query_scalar("SELECT is_bot FROM users WHERE id = $1").bind(h.user_id).fetch_optional(&st.db).await?.unwrap_or(true);
    if bot {
        return Ok(());
    }
    for (aid, creator, name, t, c, a) in list {
        let (Ok(t), Ok(c), Ok(a)) = (serde_json::from_value::<Trigger>(t), serde_json::from_value::<Vec<Cond>>(c), serde_json::from_value::<Vec<Action>>(a)) else { continue };
        if !fires(&t, h) || !conditions(st, sid, h.user_id, &c).await? {
            continue;
        }
        // La personne ne gère plus le serveur : son automatisation s'arrête. Une autre peut la reprendre.
        if servers::member_perms(st, sid, creator).await?.unwrap_or(0) & (perm::MANAGE_SERVER | perm::ADMINISTRATOR) == 0 {
            sqlx::query("UPDATE automations SET enabled = FALSE WHERE id = $1").bind(aid).execute(&st.db).await?;
            log(st, aid, None, Some("Arrêtée : la personne qui l'a créée ne gère plus ce serveur".into())).await?;
            continue;
        }
        // Ce que cette personne ne voit pas ne déclenche rien en son nom.
        if let Some(ch) = h.channel_id {
            if messaging::channel_ctx(st, creator, ch).await.is_err() {
                continue;
            }
        }
        if !room(sid) {
            return Ok(());
        }
        let username: String = sqlx::query_scalar("SELECT username FROM users WHERE id = $1").bind(creator).fetch_one(&st.db).await?;
        let by = AuthUser { id: creator, username, session_id: uuid::Uuid::nil() };
        let mut errors = Vec::new();
        for x in &a {
            if let Err(e) = act(st, sid, &name, &by, h, x).await {
                errors.push(format!("{} : {e}", x.label()));
            }
        }
        log(st, aid, Some(h.user_id), (!errors.is_empty()).then(|| errors.join(" · ").chars().take(400).collect())).await?;
    }
    Ok(())
}

async fn log(st: &AppState, aid: i64, uid: Option<i64>, error: Option<String>) -> ApiResult<()> {
    sqlx::query("UPDATE automations SET month_runs = CASE WHEN month = date_trunc('month', now())::date THEN month_runs + 1 ELSE 1 END, month = date_trunc('month', now())::date WHERE id = $1").bind(aid).execute(&st.db).await?;
    sqlx::query("INSERT INTO automation_runs (automation_id, user_id, error) VALUES ($1,$2,$3)").bind(aid).bind(uid).bind(error).execute(&st.db).await?;
    sqlx::query("DELETE FROM automation_runs WHERE automation_id = $1 AND id NOT IN (SELECT id FROM automation_runs WHERE automation_id = $1 ORDER BY id DESC LIMIT 20)").bind(aid).execute(&st.db).await?;
    Ok(())
}

// ------------------------------------------------------------------ Bot « Réponses automatiques »

pub fn sanitize_replies(cfg: &mut Value) -> ApiResult<()> {
    let mut out = Vec::new();
    for r in cfg["replies"].as_array().cloned().unwrap_or_default() {
        let get = |k: &str, max| {
            let mut s = r[k].as_str().unwrap_or("").to_string();
            cut(&mut s, max);
            s
        };
        let (when, reply) = (get("when", 100), get("reply", 1000));
        if when.is_empty() || reply.is_empty() {
            return Err(AppError::bad_request("Chaque réponse a besoin des mots à repérer et d'un texte"));
        }
        out.push(json!({ "when": when, "reply": reply, "exact": r["exact"] == true }));
    }
    if out.len() > 30 {
        return Err(AppError::bad_request("30 réponses au maximum"));
    }
    let channels: Vec<i64> = cfg["channels"].as_array().map(|a| a.iter().filter_map(Value::as_i64).take(50).collect()).unwrap_or_default();
    *cfg = json!({ "replies": out, "channels": channels, "cooldown": cfg["cooldown"].as_i64().unwrap_or(30).clamp(5, 3600) });
    Ok(())
}

static LAST: Lazy<DashMap<(i64, String), Instant>> = Lazy::new(DashMap::new);

pub async fn reply(st: &AppState, sid: i64, cid: i64, root: i64, text: &str) {
    if text.trim().is_empty() {
        return;
    }
    let Some(cfg) = super::config(st, sid, "replies").await else { return };
    let only = cfg["channels"].as_array().cloned().unwrap_or_default();
    if !only.is_empty() && !only.iter().any(|c| c.as_i64() == Some(root)) {
        return;
    }
    let wait = Duration::from_secs(cfg["cooldown"].as_u64().unwrap_or(30));
    for r in cfg["replies"].as_array().into_iter().flatten() {
        let when = [r["when"].as_str().unwrap_or("").to_string()];
        if !text_matches(if r["exact"] == true { "exact" } else { "words" }, &when, text, false) {
            continue;
        }
        {
            let mut e = LAST.entry((cid, when[0].clone())).or_insert_with(|| Instant::now() - wait);
            if e.elapsed() < wait {
                return;
            }
            *e = Instant::now();
        }
        let _ = messaging::post_webhook_message(st, cid, r["reply"].as_str().unwrap_or(""), json!({ "id": 0, "name": "Réponses automatiques", "avatar_url": null, "source": "replies" })).await;
        return;
    }
}

/// Oublie les délais passés (chaque minute).
pub fn sweep() {
    LAST.retain(|_, t| t.elapsed() < Duration::from_secs(3600));
    RATE.retain(|_, r| r.0.elapsed() < Duration::from_secs(120));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mots() {
        let w = |s: &str| vec![s.to_string()];
        assert!(text_matches("words", &w("comment rejoindre"), "Bonjour, COMMENT rejoindre ?", false));
        assert!(!text_matches("words", &w("con"), "la connexion", false));
        assert!(text_matches("exact", &w("horaires"), " Horaires ", false) && !text_matches("exact", &w("horaires"), "les horaires", false));
        assert!(text_matches("link", &[], "va sur exemple.com", false) && text_matches("link", &[], "https://a.b", false) && !text_matches("link", &[], "bonjour.merci", false));
        assert!(text_matches("image", &[], "", true) && !text_matches("image", &[], "x", false));
        assert!(text_matches("words", &w("?!"), "quoi ?!", false));
    }
    #[test]
    fn salons() {
        let t = Trigger::Message { what: "any".into(), words: vec![], channels: vec![4] };
        let h = |c, r| Happened { kind: "message", channel_id: Some(c), root_id: r, ..Default::default() };
        assert!(fires(&t, &h(4, None)) && fires(&t, &h(9, Some(4))) && !fires(&t, &h(5, None)));
    }
}
