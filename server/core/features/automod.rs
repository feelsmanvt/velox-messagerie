//! AutoMod : filtres automatiques des messages d'un serveur (mots interdits, liens, invitations,
//! mentions en masse, majuscules), avec une action : bloquer, bloquer et exclure temporairement,
//! ou bloquer et avertir. Réglages dans le bot « automod » (Paramètres du serveur → Bots).
//! L'équipe (Gérer les messages), le propriétaire, les rôles et salons exemptés ne sont pas filtrés.

use axum::{
    extract::{Path, State},
    routing::post,
    Json, Router,
};
use chrono::{Duration, Utc};
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging::ChannelCtx,
    notifications::event,
    servers::{self, perm},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new().route("/servers/{id}/automod/test", post(attempt))
}

static LINK: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)\b(?:https?://|www\.)([a-z0-9.-]+\.[a-z]{2,})").unwrap());
static INVITE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)(discord\.gg/|discord(?:app)?\.com/invite/|chat\.velox-panel\.org/invite/)").unwrap());
static MENTION: Lazy<Regex> = Lazy::new(|| Regex::new(r"<@&?\d+>|@everyone|@here").unwrap());

/// Nettoie la configuration envoyée par l'interface.
pub fn sanitize(cfg: &mut Value) -> ApiResult<()> {
    let list = |v: &Value, max: usize, len: usize| -> Vec<String> {
        v.as_array()
            .map(|a| a.iter().filter_map(|x| x.as_str()).map(|x| x.trim().to_lowercase()).filter(|x| !x.is_empty()).map(|x| x.chars().take(len).collect()).take(max).collect())
            .unwrap_or_default()
    };
    let ids = |v: &Value| -> Vec<i64> { v.as_array().map(|a| a.iter().filter_map(|x| x.as_i64()).take(50).collect()).unwrap_or_default() };
    let action = match cfg["action"].as_str() {
        Some(a @ ("delete" | "timeout" | "warn")) => a.to_string(),
        _ => "delete".into(),
    };
    *cfg = json!({
        "words": list(&cfg["words"], 200, 60),
        "block_links": cfg["block_links"].as_bool().unwrap_or(false),
        "allowed_domains": list(&cfg["allowed_domains"], 50, 80),
        "block_invites": cfg["block_invites"].as_bool().unwrap_or(false),
        "max_mentions": cfg["max_mentions"].as_i64().unwrap_or(0).clamp(0, 50),
        "caps": cfg["caps"].as_bool().unwrap_or(false),
        "action": action,
        "timeout_minutes": cfg["timeout_minutes"].as_i64().unwrap_or(10).clamp(1, 10080),
        "exempt_roles": ids(&cfg["exempt_roles"]),
        "exempt_channels": ids(&cfg["exempt_channels"]),
        "log_channel": cfg["log_channel"].as_i64(),
    });
    Ok(())
}

fn normalize(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| match c {
            'à' | 'â' | 'ä' | '@' | '4' => 'a',
            'é' | 'è' | 'ê' | 'ë' | '3' => 'e',
            'î' | 'ï' | '1' | '!' => 'i',
            'ô' | 'ö' | '0' => 'o',
            'ù' | 'û' | 'ü' => 'u',
            '$' | '5' => 's',
            'ç' => 'c',
            _ => c,
        })
        .collect()
}

/// Résultat d'une règle : `why` est rempli quand elle réagit.
struct Rule {
    code: &'static str,
    on: bool,
    why: Option<&'static str>,
    /// Ce qui a été trouvé, montré seulement dans l'essai.
    found: String,
}

/// Toutes les règles, dans l'ordre où elles s'appliquent.
fn rules(cfg: &Value, content: &str) -> Vec<Rule> {
    let mut out = vec![];
    let text = normalize(content);
    let words: Vec<&str> = cfg["words"].as_array().into_iter().flatten().filter_map(|x| x.as_str()).collect();
    let word = words.iter().find(|w| {
        let w = normalize(w);
        if w.contains(' ') || w.ends_with('*') || w.starts_with('*') {
            text.contains(w.trim_matches('*'))
        } else {
            text.split(|c: char| !c.is_alphanumeric()).any(|t| t == w)
        }
    });
    out.push(Rule { code: "words", on: !words.is_empty(), why: word.map(|_| "mot interdit"), found: word.map(|w| w.to_string()).unwrap_or_default() });

    let on = cfg["block_invites"].as_bool() == Some(true);
    let hit = INVITE.find(content).filter(|_| on);
    out.push(Rule { code: "invites", on, why: hit.map(|_| "invitation vers un autre serveur"), found: hit.map(|m| m.as_str().to_string()).unwrap_or_default() });

    let on = cfg["block_links"].as_bool() == Some(true);
    let allowed: Vec<&str> = cfg["allowed_domains"].as_array().into_iter().flatten().filter_map(|x| x.as_str()).map(|x| x.trim_start_matches("www.")).collect();
    let bad = LINK.captures_iter(content).map(|c| c[1].to_lowercase().trim_start_matches("www.").to_string()).find(|h| on && !allowed.iter().any(|d| h == d || h.ends_with(&format!(".{d}"))));
    out.push(Rule { code: "links", on, why: bad.as_ref().map(|_| "lien non autorisé"), found: bad.unwrap_or_default() });

    let max = cfg["max_mentions"].as_i64().unwrap_or(0);
    let n = MENTION.find_iter(content).count() as i64;
    out.push(Rule { code: "mentions", on: max > 0, why: (max > 0 && n > max).then_some("trop de mentions"), found: format!("{n}/{max}") });

    let on = cfg["caps"].as_bool() == Some(true);
    let letters: Vec<char> = content.chars().filter(|c| c.is_alphabetic()).collect();
    let share = letters.iter().filter(|c| c.is_uppercase()).count() * 100 / letters.len().max(1);
    out.push(Rule { code: "caps", on, why: (on && letters.len() >= 12 && share >= 75).then_some("trop de majuscules"), found: format!("{share} %") });
    out
}

/// Raison du blocage, s'il y en a une.
fn violation(cfg: &Value, content: &str) -> Option<String> {
    rules(cfg, content).into_iter().find_map(|r| r.why).map(str::to_string)
}

/// Texte venu d'ailleurs (chat Minecraft) : vrai si le filtre du serveur l'aurait bloqué dans ce salon.
pub async fn blocked(st: &AppState, sid: i64, channel: i64, content: &str) -> bool {
    let Some(cfg) = crate::bots::config(st, sid, "automod").await else { return false };
    let exempt = cfg["exempt_channels"].as_array().into_iter().flatten().any(|x| x.as_i64() == Some(channel));
    !exempt && violation(&cfg, content).is_some()
}

#[derive(Deserialize)]
struct Try {
    text: String,
    role_id: Option<i64>,
    channel_id: Option<i64>,
    /// Réglages pas encore enregistrés ; sinon ceux du serveur.
    config: Option<Value>,
}

/// Essaie une phrase : rien n'est envoyé, gardé ni sanctionné.
async fn attempt(State(st): State<AppState>, u: AuthUser, Path(sid): Path<i64>, Json(r): Json<Try>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, sid, u.id, perm::MANAGE_SERVER).await?;
    let text: String = r.text.chars().take(4000).collect();
    let cfg = match r.config {
        Some(mut c) => {
            sanitize(&mut c)?;
            c
        }
        None => sqlx::query_scalar("SELECT config FROM server_bots WHERE server_id = $1 AND bot = 'automod'").bind(sid).fetch_optional(&st.db).await?.unwrap_or_else(|| json!({})),
    };
    let has = |k: &str, id: i64| cfg[k].as_array().into_iter().flatten().any(|x| x.as_i64() == Some(id));
    let mut skipped = None;
    if let Some(rid) = r.role_id {
        let team: bool = sqlx::query_scalar("SELECT permissions & $3 <> 0 FROM roles WHERE id = $1 AND server_id = $2").bind(rid).bind(sid).bind(perm::MANAGE_MESSAGES | perm::ADMINISTRATOR).fetch_optional(&st.db).await?.ok_or_else(|| AppError::not_found("Rôle introuvable"))?;
        if team || has("exempt_roles", rid) {
            skipped = Some("role");
        }
    }
    if r.channel_id.is_some_and(|c| has("exempt_channels", c)) {
        skipped = Some("channel");
    }
    let list = rules(&cfg, &text);
    Ok(Json(json!({
        "blocked": skipped.is_none() && list.iter().any(|r| r.why.is_some()), "skipped": skipped, "action": cfg["action"].as_str().unwrap_or("delete"),
        "rules": list.iter().map(|r| json!({"code": r.code, "on": r.on, "hit": r.why.is_some(), "found": r.found})).collect::<Vec<_>>(),
    })))
}

/// Vérifie un message avant son envoi. Refuse (et sanctionne selon la règle) s'il enfreint l'AutoMod.
pub async fn check(st: &AppState, user: &AuthUser, ctx: &ChannelCtx, content: &str) -> ApiResult<()> {
    let Some(sid) = ctx.server_id else { return Ok(()) };
    if content.trim().is_empty() || ctx.can(perm::MANAGE_MESSAGES) || user.is_owner() {
        return Ok(());
    }
    let Some(cfg) = crate::bots::config(st, sid, "automod").await else { return Ok(()) };
    let exempt_ch: Vec<i64> = cfg["exempt_channels"].as_array().into_iter().flatten().filter_map(|x| x.as_i64()).collect();
    if exempt_ch.contains(&ctx.id) || exempt_ch.contains(&ctx.root_id) {
        return Ok(());
    }
    let Some(reason) = violation(&cfg, content) else { return Ok(()) };
    let exempt_roles: Vec<i64> = cfg["exempt_roles"].as_array().into_iter().flatten().filter_map(|x| x.as_i64()).collect();
    if !exempt_roles.is_empty() {
        let has: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM member_roles WHERE server_id = $1 AND user_id = $2 AND role_id = ANY($3))")
            .bind(sid)
            .bind(user.id)
            .bind(&exempt_roles)
            .fetch_one(&st.db)
            .await?;
        if has {
            return Ok(());
        }
    }
    let owner: bool = sqlx::query_scalar("SELECT owner_id = $2 FROM servers WHERE id = $1").bind(sid).bind(user.id).fetch_one(&st.db).await?;
    if owner {
        return Ok(());
    }
    let mut action = cfg["action"].as_str().unwrap_or("delete").to_string();
    // L'exclusion automatique ne touche jamais un membre de rang égal ou supérieur à la personne qui l'a réglée.
    if action == "timeout" {
        if let Some(rank) = cfg["set_by_rank"].as_i64() {
            if servers::top_role_position(st, sid, user.id).await? as i64 >= rank {
                action = "delete".into();
            }
        }
    }
    let excerpt: String = content.chars().take(300).collect();
    let mut details = json!({"reason": reason, "channel_id": ctx.id, "content": excerpt, "action": action});
    match action.as_str() {
        "timeout" => {
            let mins = cfg["timeout_minutes"].as_i64().unwrap_or(10).clamp(1, 10080);
            let until = Utc::now() + Duration::minutes(mins);
            sqlx::query("UPDATE server_members SET timeout_until = $3 WHERE server_id = $1 AND user_id = $2")
                .bind(sid)
                .bind(user.id)
                .bind(until)
                .execute(&st.db)
                .await?;
            st.hub.send_user(user.id, &event("MEMBER_TIMEOUT", json!({"server_id": sid, "until": until})));
            crate::voice::revalidate(st, Some(sid)).await;
            details["seconds"] = json!(mins * 60);
            super::cases::record(st, sid, user.id, None, "timeout", &format!("AutoMod : {reason}"), details.clone()).await;
        }
        "warn" => {
            super::cases::record(st, sid, user.id, None, "warn", &format!("AutoMod : {reason}"), details.clone()).await;
            let next = crate::moderation::sanctions::after_warn(st, sid, user.id).await;
            let name: String = sqlx::query_scalar("SELECT name FROM servers WHERE id = $1").bind(sid).fetch_one(&st.db).await?;
            crate::notifications::notify(st, user.id, "warn", json!({"server_id": sid, "server_name": name, "reason": format!("AutoMod : {reason}"), "next": next})).await;
        }
        _ => {
            super::cases::record(st, sid, user.id, None, "automod", &reason, details.clone()).await;
        }
    }
    // Une ligne au plus par membre et par minute dans le journal d'audit (tout reste dans le casier).
    static LOGGED: Lazy<dashmap::DashMap<(i64, i64), std::time::Instant>> = Lazy::new(dashmap::DashMap::new);
    let minute = std::time::Duration::from_secs(60);
    if LOGGED.len() > 5000 {
        LOGGED.retain(|_, t| t.elapsed() < minute);
    }
    let fresh = LOGGED.insert((sid, user.id), std::time::Instant::now()).is_none_or(|t| t.elapsed() >= minute);
    if fresh {
        servers::audit(st, sid, 0, "automod_block", "user", Some(user.id), details).await;
    }
    if let Some(log) = cfg["log_channel"].as_i64() {
        let ok: Option<i64> = sqlx::query_scalar("SELECT id FROM channels WHERE id = $1 AND server_id = $2").bind(log).bind(sid).fetch_optional(&st.db).await?;
        if ok.is_some() {
            let chan: String = sqlx::query_scalar("SELECT name FROM channels WHERE id = $1").bind(ctx.id).fetch_one(&st.db).await.unwrap_or_default();
            let text = format!("🛡️ **AutoMod** : message de <@{}> bloqué dans #{chan} ({reason}{}).\n> {}", user.id,
                match action.as_str() { "timeout" => ", exclusion temporaire", "warn" => ", avertissement", _ => "" },
                excerpt.replace('\n', " "));
            let _ = crate::messaging::post_system_message(st, log, &text, vec![]).await;
        }
    }
    Err(AppError::forbidden(format!("Message bloqué par l'AutoMod de ce serveur : {reason}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn regles_essayees_une_par_une() {
        let cfg = json!({"words": ["arnaque"], "block_links": true, "allowed_domains": ["velox.test"], "max_mentions": 1, "caps": true});
        let hits = |t: &str| rules(&cfg, t).into_iter().filter(|r| r.why.is_some()).map(|r| r.code).collect::<Vec<_>>();
        assert!(hits("Bonjour, voir https://aide.velox.test").is_empty());
        assert_eq!(hits("ARN4QUE https://mal.test @everyone <@1>"), vec!["words", "links", "mentions"]);
        assert_eq!(hits("TOUT EN MAJUSCULES"), vec!["caps"]);
    }
}
