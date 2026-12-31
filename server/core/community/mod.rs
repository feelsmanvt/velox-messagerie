//! Vie des serveurs : boosts, flammes de serveur (série de jours actifs, boucliers mensuels), effets
//! animés sur l'icône et la bannière, lien court personnalisé (chat.velox-panel.org/<identifiant>).
//!
//! Tout est ouvert à tous les serveurs. Chaque personne a un seul boost, gratuit : il fait monter un
//! serveur sur la page d'accueil, et rien d'autre.

use axum::{
    extract::{Path, State},
    routing::{get, patch, put},
    Json, Router,
};
use chrono::{Datelike, Duration, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::event,
    servers::{self, perm},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/servers/{id}/boost", get(server_boost))
        .route("/me/boosts", get(my_boosts))
        .route("/me/boosts/{id}", put(place_boost))
        .route("/servers/{id}/perks", patch(update_perks))
        .route("/servers/{id}/flame", get(get_flame))
}

// ------------------------------------------------------------------ Réglages communs

/// Boucliers de la flamme d'un serveur, rechargés chaque mois.
pub const FLAME_SHIELDS: i32 = 4;

/// Effets utilisables sur l'icône et la bannière d'un serveur.
pub const SERVER_EFFECTS: &[&str] = &["etincelles", "lueur", "particules", "aurore_boreale", "pluie_etoiles", "braises_plus", "neige", "holo", "orbite"];

pub const ROLE_ANIMS: &[&str] = &["pulse", "spin", "bounce", "shine", "float"];

/// Noms interdits pour un lien court : chemins du site et de l'API, termes trompeurs.
pub const RESERVED: &[&str] = &[
    "agenda", "api", "media", "uptime", "aide", "idees", "docs", "doc", "assets", "invite", "invites", "i", "admin", "administration", "login", "logout",
    "register", "signup", "signin", "connexion", "inscription", "settings", "parametres", "app", "static", "public",
    "download", "downloads", "telecharger", "cgu", "tos", "terms", "privacy", "confidentialite", "legal", "mentions-legales",
    "status", "health", "discover", "decouvrir", "explore", "owner", "root", "system", "systeme", "support", "help",
    "ws", "home", "accueil", "server", "servers", "serveurs", "channels", "users", "user", "webhooks", "webhook", "about", "blog",
    "official", "officiel", "staff", "moderation", "security", "securite", "verify", "verification", "reset", "oauth",
    "auth", "callback", "favicon", "manifest", "robots", "sitemap", "null", "undefined", "anthropic",
];

/// Lien court : 3 à 32 caractères parmi a-z, 0-9 et tiret (pas en bord), hors noms réservés.
pub fn check_vanity(v: &str) -> Result<String, &'static str> {
    let v = v.trim().to_lowercase();
    if v.len() < 3 || v.len() > 32 {
        return Err("Le lien court doit faire entre 3 et 32 caractères");
    }
    if !v.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') || v.starts_with('-') || v.ends_with('-') || v.contains("--") {
        return Err("Lettres minuscules, chiffres et tirets uniquement (pas de tiret au début, à la fin ni doublé)");
    }
    if RESERVED.contains(&v.as_str()) {
        return Err("Ce nom est réservé");
    }
    Ok(v)
}

// ------------------------------------------------------------------ Boosts

/// Recompte les boosts d'un serveur : un par membre au plus.
pub async fn recompute(st: &AppState, id: i64, actor: i64) -> ApiResult<i32> {
    let changed: Option<i32> = sqlx::query_scalar(
        "UPDATE servers s SET boosts = c.n FROM (SELECT count(*)::int AS n FROM user_boosts b
            JOIN server_members m ON m.server_id = b.server_id AND m.user_id = b.user_id WHERE b.server_id = $1) c
         WHERE s.id = $1 AND s.boosts <> c.n RETURNING s.boosts",
    )
    .bind(id).fetch_optional(&st.db).await?;
    let Some(boosts) = changed else {
        return Ok(sqlx::query_scalar("SELECT boosts FROM servers WHERE id = $1").bind(id).fetch_optional(&st.db).await?.unwrap_or(0));
    };
    servers::audit(st, id, actor, "server_boost", "server", Some(id), json!({"boosts": boosts})).await;
    servers::broadcast_server(st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    crate::webhooks::dispatch(st, id, "boost_update", json!({"boosts": boosts}));
    Ok(boosts)
}

/// Mon boost : créé à la première demande, un seul par compte.
async fn my_boost(st: &AppState, user_id: i64) -> ApiResult<Value> {
    sqlx::query("INSERT INTO user_boosts (user_id, source) SELECT id, 'free' FROM users WHERE id = $1 AND NOT is_bot ON CONFLICT (user_id) DO NOTHING")
        .bind(user_id).execute(&st.db).await?;
    Ok(sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'source', b.source, 'expires_at', NULL,
            'server_id', b.server_id, 'server_name', s.name, 'server_icon', s.icon_url, 'placed_at', b.placed_at)), '[]')
         FROM user_boosts b LEFT JOIN servers s ON s.id = b.server_id WHERE b.user_id = $1",
    )
    .bind(user_id).fetch_one(&st.db).await?)
}

/// Une liste d'un seul boost : la forme attendue par les applications PC déjà installées.
async fn my_boosts(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    Ok(Json(json!({ "boosts": my_boost(&st, u.id).await?, "purchase_available": false })))
}

/// Boosts d'un serveur et sa place sur la page d'accueil (vide s'il n'y est pas).
async fn server_boost(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    let boosts: i32 = sqlx::query_scalar("SELECT boosts FROM servers WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    let place: Option<i64> = sqlx::query_scalar(&format!("SELECT place FROM ({}) x WHERE server_id = $1", servers::pages::RANK_SQL)).bind(id).fetch_optional(&st.db).await?;
    Ok(Json(json!({ "boosts": boosts, "place": place })))
}

#[derive(Deserialize)]
struct PlaceReq {
    server_id: Option<i64>,
}

/// Pose son boost sur un serveur dont on est membre, le déplace, ou le retire avec `server_id: null`.
async fn place_boost(State(st): State<AppState>, u: AuthUser, Path(bid): Path<i64>, Json(r): Json<PlaceReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "boost_place")?;
    if let Some(sid) = r.server_id {
        let member: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2)")
            .bind(sid).bind(u.id).fetch_one(&st.db).await?;
        if !member {
            return Err(AppError::forbidden("Rejoignez ce serveur avant de le booster"));
        }
    }
    let mut tx = st.db.begin().await?;
    let current: Option<Option<i64>> = sqlx::query_scalar("SELECT server_id FROM user_boosts WHERE id = $1 AND user_id = $2 FOR UPDATE")
        .bind(bid).bind(u.id).fetch_optional(&mut *tx).await?;
    let current = current.ok_or_else(|| AppError::not_found("Boost introuvable"))?;
    if current != r.server_id {
        sqlx::query("UPDATE user_boosts SET server_id = $2, placed_at = CASE WHEN $2::bigint IS NULL THEN NULL ELSE now() END WHERE id = $1")
            .bind(bid).bind(r.server_id).execute(&mut *tx).await?;
        tx.commit().await?;
        if let Some(old) = current {
            recompute(&st, old, u.id).await?;
        }
        if let Some(sid) = r.server_id {
            let boosts = recompute(&st, sid, u.id).await?;
            crate::bots::on_boost(&st, sid, u.id, boosts).await;
        }
    }
    Ok(Json(json!({ "boosts": my_boost(&st, u.id).await? })))
}

/// Tâche de fond : le boost d'une personne partie du serveur redevient libre.
pub async fn free_boosts(st: &AppState) {
    let _ = sqlx::query(
        "UPDATE user_boosts b SET server_id = NULL, placed_at = NULL
         WHERE b.server_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM server_members m WHERE m.server_id = b.server_id AND m.user_id = b.user_id)",
    )
    .execute(&st.db).await;
    let drift: Vec<i64> = sqlx::query_scalar(
        "SELECT s.id FROM servers s LEFT JOIN (SELECT server_id, count(*)::int AS n FROM user_boosts GROUP BY server_id) c ON c.server_id = s.id
         WHERE s.boosts <> coalesce(c.n, 0)",
    )
    .fetch_all(&st.db).await.unwrap_or_default();
    for sid in drift {
        // Recalcul automatique : attribué au compte fondateur dans le journal d'audit.
        let _ = recompute(st, sid, crate::auth::OWNER_ID).await;
    }
}

#[derive(Deserialize)]
struct PerksReq {
    icon_effect: Option<String>,
    banner_effect: Option<String>,
    vanity: Option<String>,
}

/// Effets animés et lien court (« Gérer le serveur » requis).
async fn update_perks(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<PerksReq>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let clean_effect = |e: &Option<String>| -> ApiResult<Option<String>> {
        match e.as_deref().map(str::trim) {
            None => Ok(None),
            Some("") | Some("none") => Ok(Some(String::new())),
            Some(code) if SERVER_EFFECTS.contains(&code) => Ok(Some(code.to_string())),
            Some(_) => Err(AppError::bad_request("Effet de serveur inconnu")),
        }
    };
    let icon = clean_effect(&r.icon_effect)?;
    let banner = clean_effect(&r.banner_effect)?;
    let vanity = match r.vanity.as_deref().map(str::trim) {
        None => None,
        Some("") => Some(String::new()),
        Some(v) => Some(check_vanity(v).map_err(AppError::bad_request)?),
    };
    if let Some(v) = vanity.as_deref().filter(|v| !v.is_empty()) {
        // Un code d'invitation existant ne doit pas pouvoir être masqué.
        let taken: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM servers WHERE vanity = $1 AND id <> $2) OR EXISTS(SELECT 1 FROM invites WHERE lower(code) = $1)",
        )
        .bind(v).bind(id).fetch_one(&st.db).await?;
        if taken {
            return Err(AppError::conflict("Ce lien court est déjà pris"));
        }
    }
    sqlx::query(
        "UPDATE servers SET icon_effect = CASE WHEN $2::text IS NULL THEN icon_effect ELSE NULLIF($2, '') END,
            banner_effect = CASE WHEN $3::text IS NULL THEN banner_effect ELSE NULLIF($3, '') END,
            vanity = CASE WHEN $4::text IS NULL THEN vanity ELSE NULLIF($4, '') END
         WHERE id = $1",
    )
    .bind(id).bind(&icon).bind(&banner).bind(&vanity)
    .execute(&st.db).await?;
    servers::audit(&st, id, u.id, "server_perks", "server", Some(id), json!({"icon_effect": icon, "banner_effect": banner, "vanity": vanity})).await;
    servers::broadcast_server(&st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    Ok(Json(servers::server_payload(&st, id, u.id).await?))
}

/// Serveur désigné par un lien court.
pub async fn vanity_server(st: &AppState, code: &str) -> ApiResult<Option<i64>> {
    Ok(sqlx::query_scalar("SELECT id FROM servers WHERE vanity = lower($1)").bind(code).fetch_optional(&st.db).await?)
}

// ------------------------------------------------------------------ Flammes de serveur

/// Jour courant des flammes de serveur (heure de Paris, comme l'échéance des flammes privées).
pub fn today() -> NaiveDate {
    Utc::now().with_timezone(&chrono_tz::Europe::Paris).date_naive()
}

fn month_of(d: NaiveDate) -> String {
    format!("{:04}-{:02}", d.year(), d.month())
}

/// Membres différents qui doivent poster dans la journée pour l'entretenir, selon la taille.
pub fn flame_threshold(members: i64) -> i64 {
    match members {
        ..=5 => 2,
        6..=25 => 3,
        26..=100 => 5,
        101..=500 => 8,
        _ => 12,
    }
}

#[derive(sqlx::FromRow)]
struct FlameRow {
    count: i32,
    last_valid_day: Option<NaiveDate>,
    checked_day: Option<NaiveDate>,
    shields_left: i32,
    shields_month: String,
    shields_used: i32,
}

/// Recharge mensuelle des boucliers et examen des jours passés : un jour sans assez de
/// participants consomme un bouclier, ou éteint la série s'il n'en reste plus.
/// Renvoie (série éteinte, boucliers consommés).
async fn settle(st: &AppState, server_id: i64, today: NaiveDate) -> ApiResult<(bool, i32)> {
    let mut tx = st.db.begin().await?;
    let Some(mut f): Option<FlameRow> = sqlx::query_as(
        "SELECT count, last_valid_day, checked_day, shields_left, shields_month, shields_used FROM server_flames WHERE server_id = $1 FOR UPDATE",
    )
    .bind(server_id)
    .fetch_optional(&mut *tx)
    .await?
    else {
        return Ok((false, 0));
    };
    let month = month_of(today);
    if f.shields_month != month {
        f.shields_month = month;
        f.shields_left = FLAME_SHIELDS;
        f.shields_used = 0;
    }
    let yesterday = today - Duration::days(1);
    let mut d = f.checked_day.map(|c| c + Duration::days(1)).unwrap_or(yesterday);
    // Au-delà de 60 jours d'arrêt, la série est de toute façon éteinte.
    if (yesterday - d).num_days() > 60 {
        d = yesterday - Duration::days(60);
    }
    let (mut lost, mut used) = (false, 0);
    while d <= yesterday {
        if f.count > 0 && f.last_valid_day.map_or(true, |v| v < d) {
            if f.shields_left > 0 {
                f.shields_left -= 1;
                f.shields_used += 1;
                f.last_valid_day = Some(d);
                used += 1;
            } else {
                f.count = 0;
                lost = true;
            }
        }
        d += Duration::days(1);
    }
    sqlx::query(
        "UPDATE server_flames SET count = $2, last_valid_day = $3, checked_day = $4, shields_left = $5, shields_month = $6, shields_used = $7,
            updated_at = now() WHERE server_id = $1",
    )
    .bind(server_id).bind(f.count).bind(f.last_valid_day).bind(yesterday.max(f.checked_day.unwrap_or(yesterday)))
    .bind(f.shields_left).bind(&f.shields_month).bind(f.shields_used)
    .execute(&mut *tx).await?;
    tx.commit().await?;
    Ok((lost, used))
}

/// État de la flamme d'un serveur, pour l'affichage (null tant que personne n'y a écrit).
pub async fn flame_state(st: &AppState, server_id: i64) -> ApiResult<Value> {
    let row: Option<(i64, i32, i32, Option<NaiveDate>, i32)> = sqlx::query_as(
        "SELECT (SELECT count(*) FROM server_members WHERE server_id = s.id), f.count, f.best, f.last_valid_day, f.shields_left
         FROM servers s JOIN server_flames f ON f.server_id = s.id WHERE s.id = $1",
    )
    .bind(server_id)
    .fetch_optional(&st.db)
    .await?;
    let Some((members, count, best, last, shields)) = row else {
        return Ok(Value::Null);
    };
    let today = today();
    let posters: i64 = sqlx::query_scalar("SELECT count(*) FROM server_flame_posters WHERE server_id = $1 AND day = $2")
        .bind(server_id).bind(today).fetch_one(&st.db).await?;
    Ok(json!({
        "count": count, "best": best, "today": today, "lit_today": last == Some(today),
        "posters_today": posters, "threshold": flame_threshold(members),
        "shields_left": shields, "shields_per_month": FLAME_SHIELDS,
    }))
}

async fn get_flame(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    Ok(Json(flame_state(&st, id).await?))
}

/// Après chaque message d'un membre dans un serveur : compte le participant du jour,
/// et allume la journée quand le seuil est atteint.
pub async fn on_server_message(st: &AppState, server_id: i64, user_id: i64) {
    let res: ApiResult<()> = async {
        let today = today();
        let r = sqlx::query("INSERT INTO server_flame_posters (server_id, day, user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING")
            .bind(server_id).bind(today).bind(user_id).execute(&st.db).await?;
        if r.rows_affected() == 0 {
            return Ok(());
        }
        sqlx::query("INSERT INTO server_flames (server_id, checked_day, shields_left, shields_month) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING")
            .bind(server_id).bind(today - Duration::days(1)).bind(FLAME_SHIELDS).bind(month_of(today))
            .execute(&st.db).await?;
        settle(st, server_id, today).await?;
        let members: i64 = sqlx::query_scalar("SELECT count(*) FROM server_members WHERE server_id = $1").bind(server_id).fetch_one(&st.db).await?;
        let n: i64 = sqlx::query_scalar("SELECT count(*) FROM server_flame_posters WHERE server_id = $1 AND day = $2")
            .bind(server_id).bind(today).fetch_one(&st.db).await?;
        let lit: Option<i32> = if n >= flame_threshold(members) {
            sqlx::query_scalar(
                "UPDATE server_flames SET count = count + 1, best = GREATEST(best, count + 1), last_valid_day = $2, updated_at = now()
                 WHERE server_id = $1 AND (last_valid_day IS NULL OR last_valid_day < $2) RETURNING count",
            )
            .bind(server_id).bind(today).fetch_optional(&st.db).await?
        } else {
            None
        };
        let state = flame_state(st, server_id).await?;
        servers::broadcast_server(st, server_id, event("SERVER_FLAME", json!({"server_id": server_id, "flame": state}))).await;
        if let Some(count) = lit {
            crate::webhooks::dispatch(st, server_id, "server_flame", json!({"count": count, "day": today}));
        }
        Ok(())
    }
    .await;
    if let Err(e) = res {
        tracing::warn!(server_id, "flamme de serveur : {e:?}");
    }
}

/// Toutes les minutes : passage de jour des flammes de serveur, ménage des participants.
pub async fn tick(st: &AppState) {
    let list: Vec<i64> = sqlx::query_scalar(
        "SELECT server_id FROM server_flames WHERE checked_day IS NULL OR checked_day < $1 OR shields_month <> $2",
    )
    .bind(today() - Duration::days(1))
    .bind(month_of(today()))
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    let today = today();
    for sid in list {
        match settle(st, sid, today).await {
            Ok((lost, used)) if lost || used > 0 => {
                let state = flame_state(st, sid).await.unwrap_or(Value::Null);
                servers::broadcast_server(st, sid, event("SERVER_FLAME", json!({"server_id": sid, "flame": state}))).await;
            }
            Ok(_) => {}
            Err(e) => tracing::warn!(sid, "flamme de serveur : {e:?}"),
        }
    }
    let _ = sqlx::query("DELETE FROM server_flame_posters WHERE day < $1").bind(today - Duration::days(3)).execute(&st.db).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thresholds_grow_with_size() {
        assert_eq!(flame_threshold(2), 2);
        assert_eq!(flame_threshold(20), 3);
        assert_eq!(flame_threshold(80), 5);
        assert_eq!(flame_threshold(300), 8);
        assert_eq!(flame_threshold(5000), 12);
    }

    #[test]
    fn vanity_rules() {
        assert_eq!(check_vanity("Velox").unwrap(), "velox");
        assert!(check_vanity("ab").is_err());
        assert!(check_vanity("api").is_err());
        assert!(check_vanity("aide").is_err());
        assert!(check_vanity("-abc").is_err());
        assert!(check_vanity("a--b").is_err());
        assert!(check_vanity("mon serveur").is_err());
        assert!(check_vanity("élan").is_err());
        assert!(check_vanity("gaming-fr").is_ok());
    }

}
