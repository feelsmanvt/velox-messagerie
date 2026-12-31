//! Boosts de serveur et ce qu'ils débloquent : flammes de serveur (série de jours actifs,
//! boucliers mensuels), effets animés sur l'icône et la bannière, rôles en dégradé ou à
//! icône animée, lien court personnalisé (chat.velox-panel.org/<identifiant>).
//!
//! Pas encore de paiement : l'Owner de la plateforme (ID 1) fixe un niveau ou offre des boosts d'un mois ;
//! Zouplin+ inclut 2 boosts ; chaque membre place ses boosts sur le serveur de son choix et le niveau
//! suit le nombre total de boosts (2, 7, 14).

use axum::{
    extract::{Path, State},
    routing::{delete, get, patch, put},
    Json, Router,
};
use chrono::{Datelike, Duration, NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    notifications::event,
    servers::{self, perm},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/boost-tiers", get(tiers))
        .route("/servers/{id}/boost", put(set_boost))
        .route("/me/boosts", get(my_boosts))
        .route("/me/boosts/{id}", put(place_boost))
        .route("/admin/boosts", get(list_gifts).post(gift_boosts))
        .route("/admin/boosts/{id}", delete(revoke_gift))
        .route("/servers/{id}/perks", patch(update_perks))
        .route("/servers/{id}/flame", get(get_flame))
}

// ------------------------------------------------------------------ Niveaux

/// (niveau, boosts, nom, boucliers par mois)
pub const TIERS: &[(i32, i32, &str, i32)] = &[(1, 2, "Étincelle", 1), (2, 7, "Brasier", 2), (3, 14, "Supernova", 4)];

/// Effets de profil utilisables sur l'icône dès le niveau 1 (et sur la bannière dès le niveau 2).
pub const BASIC_EFFECTS: &[&str] = &["etincelles", "lueur", "particules", "aurore_boreale"];
/// Effets premium (ceux de Zouplin+) : niveau 3.
pub const PREMIUM_EFFECTS: &[&str] = &["pluie_etoiles", "braises_plus", "neige", "holo", "orbite"];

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

pub fn shields_for(level: i32) -> i32 {
    TIERS.iter().find(|t| t.0 == level).map(|t| t.3).unwrap_or(0)
}

fn boosts_for(level: i32) -> i32 {
    TIERS.iter().find(|t| t.0 == level).map(|t| t.1).unwrap_or(0)
}

/// Effet autorisé à ce niveau ? `banner` : la bannière demande le niveau 2.
pub fn effect_allowed(code: &str, level: i32, banner: bool) -> bool {
    let min = if BASIC_EFFECTS.contains(&code) {
        1
    } else if PREMIUM_EFFECTS.contains(&code) {
        3
    } else {
        return false;
    };
    level >= min.max(if banner { 2 } else { 1 })
}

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

async fn tiers(_u: AuthUser) -> Json<Value> {
    Json(json!({
        "tiers": TIERS.iter().map(|(l, b, n, s)| json!({"level": l, "boosts": b, "name": n, "shields": s})).collect::<Vec<_>>(),
        "basic_effects": BASIC_EFFECTS, "premium_effects": PREMIUM_EFFECTS, "role_anims": ROLE_ANIMS,
    }))
}

pub async fn server_level(st: &AppState, server_id: i64) -> ApiResult<i32> {
    let l: Option<i32> = sqlx::query_scalar("SELECT boost_level FROM servers WHERE id = $1").bind(server_id).fetch_optional(&st.db).await?;
    l.ok_or_else(|| AppError::not_found("Serveur introuvable"))
}

#[derive(Deserialize)]
struct BoostReq {
    level: i32,
}

/// Prix affiché d'un boost (paiement pas encore en place) : 2 € par boost et par mois.
pub const BOOST_PRICE_EUR: i32 = 2;
/// Boosts inclus avec Zouplin+.
pub const PLUS_BOOSTS: i32 = 2;
/// Nombre de boosts qu'un même compte peut placer sur un même serveur.
const MAX_BOOSTS_PER_SERVER: i64 = 14;

/// Niveau atteint avec `boosts` boosts (2 → 1, 7 → 2, 14 → 3).
pub fn level_for(boosts: i32) -> i32 {
    TIERS.iter().rev().find(|t| boosts >= t.1).map(|t| t.0).unwrap_or(0)
}

/// Donne (ou retire, niveau 0) un niveau de boost. Réservé à l'Owner de la plateforme :
/// lui seul fixe un niveau directement ; les boosts des membres s'y ajoutent.
async fn set_boost(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<BoostReq>) -> ApiResult<Json<Value>> {
    if !u.is_owner() {
        return Err(AppError::forbidden("Seul l'Owner de Zouplin peut fixer directement un niveau de boost"));
    }
    if !(0..=3).contains(&r.level) {
        return Err(AppError::bad_request("Niveau de boost invalide (0 à 3)"));
    }
    server_level(&st, id).await?;
    sqlx::query("UPDATE servers SET granted_level = $2 WHERE id = $1").bind(id).bind(r.level).execute(&st.db).await?;
    let (level, boosts) = recompute(&st, id, u.id).await?;
    Ok(Json(json!({ "ok": true, "level": level, "boosts": boosts, "granted_level": r.level })))
}

/// Recalcule le nombre de boosts d'un serveur (niveau donné par l'Owner + boosts actifs des membres),
/// son niveau, et applique ce que le changement de niveau débloque ou retire.
pub async fn recompute(st: &AppState, id: i64, actor: i64) -> ApiResult<(i32, i32)> {
    let (granted, before, before_boosts): (i32, i32, i32) =
        sqlx::query_as("SELECT granted_level, boost_level, boosts FROM servers WHERE id = $1").bind(id).fetch_optional(&st.db).await?
            .ok_or_else(|| AppError::not_found("Serveur introuvable"))?;
    let placed: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM user_boosts b JOIN server_members m ON m.server_id = b.server_id AND m.user_id = b.user_id
         WHERE b.server_id = $1 AND (b.expires_at IS NULL OR b.expires_at > now())",
    )
    .bind(id).fetch_one(&st.db).await?;
    let boosts = boosts_for(granted) + placed as i32;
    let level = level_for(boosts).max(granted);
    if level == before && boosts == before_boosts {
        return Ok((level, boosts));
    }
    let mut tx = st.db.begin().await?;
    sqlx::query("UPDATE servers SET boost_level = $2, boosts = $3 WHERE id = $1").bind(id).bind(level).bind(boosts).execute(&mut *tx).await?;
    // Ce que le nouveau niveau ne couvre plus est retiré.
    if level < 1 {
        sqlx::query("UPDATE servers SET icon_effect = NULL, vanity = NULL WHERE id = $1").bind(id).execute(&mut *tx).await?;
    }
    if level < 2 {
        sqlx::query("UPDATE servers SET banner_effect = NULL WHERE id = $1").bind(id).execute(&mut *tx).await?;
        sqlx::query("UPDATE roles SET gradient = NULL, icon_anim = NULL WHERE server_id = $1").bind(id).execute(&mut *tx).await?;
    }
    if level < 3 {
        sqlx::query("UPDATE servers SET icon_effect = CASE WHEN icon_effect = ANY($2) THEN NULL ELSE icon_effect END,
                     banner_effect = CASE WHEN banner_effect = ANY($2) THEN NULL ELSE banner_effect END WHERE id = $1")
            .bind(id).bind(PREMIUM_EFFECTS).execute(&mut *tx).await?;
    }
    if level > 0 && level != before {
        // Flamme du serveur : créée au premier boost, sans pénalité pour les jours d'avant.
        let today = today();
        sqlx::query(
            "INSERT INTO server_flames (server_id, checked_day, shields_left, shields_month) VALUES ($1, $2, $3, $4)
             ON CONFLICT (server_id) DO UPDATE SET
               checked_day = CASE WHEN server_flames.checked_day IS NULL OR $5 = 0 THEN $2 ELSE server_flames.checked_day END,
               shields_left = GREATEST(server_flames.shields_left, CASE WHEN server_flames.shields_month = $4 THEN $3 - server_flames.shields_used ELSE $3 END)",
        )
        .bind(id).bind(today - Duration::days(1)).bind(shields_for(level)).bind(month_of(today)).bind(before)
        .execute(&mut *tx).await?;
    }
    tx.commit().await?;
    servers::audit(st, id, actor, "server_boost", "server", Some(id), json!({"from": before, "to": level, "boosts": boosts})).await;
    if level != before {
        let ch: Option<i64> = sqlx::query_scalar(
            "SELECT c.id FROM servers s JOIN channels c ON c.id = s.welcome_channel_id AND c.server_id = s.id WHERE s.id = $1",
        )
        .bind(id).fetch_optional(&st.db).await?;
        if let Some(ch) = ch {
            let text = if level > before {
                format!("Ce serveur passe au **niveau {level}** de boost ({boosts} boosts) !")
            } else if level == 0 {
                "Ce serveur n'est plus boosté.".to_string()
            } else {
                format!("Ce serveur redescend au **niveau {level}** de boost.")
            };
            let _ = messaging::post_system_message(st, ch, &text, vec![]).await;
        }
    }
    servers::broadcast_server(st, id, event("SERVER_UPDATE", json!({"server_id": id}))).await;
    crate::webhooks::dispatch(st, id, "boost_update", json!({"level": level, "boosts": boosts}));
    Ok((level, boosts))
}

// ------------------------------------------------------------------ Boosts des utilisateurs

/// Boosts Zouplin+ : `PLUS_BOOSTS` boosts inclus tant que l'abonnement court (créés ou prolongés au besoin).
pub async fn sync_plus_boost(st: &AppState, user_id: i64) -> ApiResult<()> {
    let until: Option<chrono::DateTime<Utc>> =
        sqlx::query_scalar("SELECT plus_until FROM users WHERE id = $1 AND plus_until > now()").bind(user_id).fetch_optional(&st.db).await?.flatten();
    match until {
        Some(until) => {
            sqlx::query(
                "INSERT INTO user_boosts (user_id, source, slot, expires_at) SELECT $1, 'plus', g, $2 FROM generate_series(1, $3) g
                 ON CONFLICT (user_id, slot) WHERE source = 'plus' DO UPDATE SET expires_at = $2",
            )
            .bind(user_id).bind(until).bind(PLUS_BOOSTS).execute(&st.db).await?;
        }
        None => {
            // Abonnement terminé ou retiré : les boosts inclus disparaissent (et leurs serveurs sont recalculés).
            let sids: Vec<Option<i64>> = sqlx::query_scalar("DELETE FROM user_boosts WHERE user_id = $1 AND source = 'plus' RETURNING server_id")
                .bind(user_id).fetch_all(&st.db).await?;
            let mut done = Vec::new();
            for sid in sids.into_iter().flatten() {
                if !done.contains(&sid) {
                    done.push(sid);
                    let _ = recompute(st, sid, user_id).await;
                }
            }
        }
    }
    Ok(())
}

pub(crate) async fn boost_list(st: &AppState, user_id: i64) -> ApiResult<Value> {
    Ok(sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'source', b.source, 'expires_at', b.expires_at,
            'server_id', b.server_id, 'server_name', s.name, 'server_icon', s.icon_url, 'placed_at', b.placed_at) ORDER BY b.id), '[]')
         FROM user_boosts b LEFT JOIN servers s ON s.id = b.server_id
         WHERE b.user_id = $1 AND (b.expires_at IS NULL OR b.expires_at > now())",
    )
    .bind(user_id).fetch_one(&st.db).await?)
}

/// Mes boosts : ceux de Zouplin+, ceux offerts, et où ils sont placés. Avec le prix d'un boost.
async fn my_boosts(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    sync_plus_boost(&st, u.id).await?;
    Ok(Json(json!({ "boosts": boost_list(&st, u.id).await?, "price_eur": BOOST_PRICE_EUR, "purchase_available": false })))
}

#[derive(Deserialize)]
struct PlaceReq {
    server_id: Option<i64>,
}

/// Place un de ses boosts sur un serveur dont on est membre (ou le retire avec `server_id: null`).
/// Un membre ajoute des boosts ; il ne choisit pas le niveau : le niveau suit le nombre de boosts.
async fn place_boost(State(st): State<AppState>, u: AuthUser, Path(bid): Path<i64>, Json(r): Json<PlaceReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "boost_place")?;
    let row: Option<(Option<i64>,)> = sqlx::query_as(
        "SELECT server_id FROM user_boosts WHERE id = $1 AND user_id = $2 AND (expires_at IS NULL OR expires_at > now())",
    )
    .bind(bid).bind(u.id).fetch_optional(&st.db).await?;
    let Some((current,)) = row else { return Err(AppError::not_found("Boost introuvable ou expiré")) };
    if let Some(sid) = r.server_id {
        let member: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM server_members WHERE server_id = $1 AND user_id = $2)")
            .bind(sid).bind(u.id).fetch_one(&st.db).await?;
        if !member {
            return Err(AppError::forbidden("Rejoignez ce serveur avant de le booster"));
        }
        let mine_there: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM user_boosts WHERE user_id = $1 AND server_id = $2 AND id <> $3 AND (expires_at IS NULL OR expires_at > now())",
        )
        .bind(u.id).bind(sid).bind(bid).fetch_one(&st.db).await?;
        if mine_there >= MAX_BOOSTS_PER_SERVER {
            return Err(AppError::bad_request("Vous avez déjà placé le maximum de boosts sur ce serveur"));
        }
    }
    if current == r.server_id {
        return Ok(Json(json!({ "boosts": boost_list(&st, u.id).await? })));
    }
    sqlx::query("UPDATE user_boosts SET server_id = $2, placed_at = CASE WHEN $2::bigint IS NULL THEN NULL ELSE now() END WHERE id = $1")
        .bind(bid).bind(r.server_id).execute(&st.db).await?;
    if let Some(old) = current {
        recompute(&st, old, u.id).await?;
    }
    if let Some(sid) = r.server_id {
        let (level, boosts) = recompute(&st, sid, u.id).await?;
        crate::bots::on_boost(&st, sid, u.id, level, boosts).await;
    }
    Ok(Json(json!({ "boosts": boost_list(&st, u.id).await? })))
}

#[derive(Deserialize)]
struct GiftReq {
    /// Identifiant numérique, « #12 » ou « @pseudo ».
    user: String,
    /// Nombre de boosts (1 à 14), valables 1 mois chacun.
    count: i32,
}

/// L'Owner offre des boosts d'un mois, que la personne place sur le serveur de son choix.
async fn gift_boosts(State(st): State<AppState>, u: AuthUser, Json(r): Json<GiftReq>) -> ApiResult<Json<Value>> {
    if !u.is_owner() {
        return Err(AppError::forbidden("Seul l'Owner de Zouplin peut offrir des boosts"));
    }
    if !(1..=14).contains(&r.count) {
        return Err(AppError::bad_request("Nombre de boosts : 1 à 14"));
    }
    let id = crate::admin::find_user(&st, &r.user).await?;
    sqlx::query(
        "INSERT INTO user_boosts (user_id, source, expires_at, granted_by)
         SELECT $1, 'gift', now() + interval '1 month', $2 FROM generate_series(1, $3)",
    )
    .bind(id).bind(u.id).bind(r.count).execute(&st.db).await?;
    let username: String = sqlx::query_scalar("SELECT username FROM users WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    crate::notifications::notify(&st, id, "boosts_granted", json!({"count": r.count})).await;
    crate::security::log_event(&st.db, "admin_boost_gift", Some(id), "", json!({"count": r.count}));
    Ok(Json(json!({ "id": id, "username": username, "count": r.count })))
}

/// Boosts offerts encore actifs (vue de l'Owner).
async fn list_gifts(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    if !u.is_owner() {
        return Err(AppError::forbidden("Réservé à l'Owner"));
    }
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(x ORDER BY x->>'expires_at'), '[]') FROM (
            SELECT jsonb_build_object('id', b.id, 'user_id', u.id, 'username', u.username, 'display_name', u.display_name,
                'expires_at', b.expires_at, 'server_name', s.name) AS x
            FROM user_boosts b JOIN users u ON u.id = b.user_id LEFT JOIN servers s ON s.id = b.server_id
            WHERE b.source = 'gift' AND b.expires_at > now()) t",
    )
    .fetch_one(&st.db).await?;
    Ok(Json(v))
}

/// Retire un boost offert (il quitte son serveur, qui est recalculé).
async fn revoke_gift(State(st): State<AppState>, u: AuthUser, Path(bid): Path<i64>) -> ApiResult<Json<Value>> {
    if !u.is_owner() {
        return Err(AppError::forbidden("Réservé à l'Owner"));
    }
    let sid: Option<Option<i64>> = sqlx::query_scalar("DELETE FROM user_boosts WHERE id = $1 AND source = 'gift' RETURNING server_id")
        .bind(bid).fetch_optional(&st.db).await?;
    if let Some(Some(sid)) = sid {
        recompute(&st, sid, u.id).await?;
    }
    Ok(Json(json!({ "ok": true })))
}

/// Tâche de fond : boosts expirés ou dont l'auteur a quitté le serveur → serveurs recalculés.
pub async fn expire_boosts(st: &AppState) {
    // Zouplin+ prolongé ou terminé : met à jour le boost inclus.
    let _ = sqlx::query(
        "UPDATE user_boosts b SET expires_at = u.plus_until FROM users u
         WHERE b.source = 'plus' AND b.user_id = u.id AND u.plus_until IS NOT NULL AND u.plus_until > b.expires_at",
    )
    .execute(&st.db).await;
    // Boost expiré, ou dont le propriétaire a quitté le serveur : il redevient libre.
    let _ = sqlx::query(
        "UPDATE user_boosts b SET server_id = NULL, placed_at = NULL
         WHERE b.server_id IS NOT NULL AND ((b.expires_at IS NOT NULL AND b.expires_at <= now())
            OR NOT EXISTS (SELECT 1 FROM server_members m WHERE m.server_id = b.server_id AND m.user_id = b.user_id))",
    )
    .execute(&st.db).await;
    // Serveurs dont le compte affiché ne correspond plus aux boosts actifs.
    let drift: Vec<i64> = sqlx::query_scalar(
        "SELECT s.id FROM servers s
         LEFT JOIN LATERAL (SELECT count(*)::int AS n FROM user_boosts b JOIN server_members m ON m.server_id = b.server_id AND m.user_id = b.user_id
                            WHERE b.server_id = s.id AND (b.expires_at IS NULL OR b.expires_at > now())) c ON TRUE
         WHERE s.boosts <> (CASE s.granted_level WHEN 1 THEN 2 WHEN 2 THEN 7 WHEN 3 THEN 14 ELSE 0 END) + c.n",
    )
    .fetch_all(&st.db).await.unwrap_or_default();
    for sid in drift {
        // Recalcul automatique : attribué au compte fondateur dans le journal d'audit.
        let _ = recompute(st, sid, 1).await;
    }
    let _ = sqlx::query("DELETE FROM user_boosts WHERE source <> 'plus' AND expires_at < now() - interval '30 days'").execute(&st.db).await;
}

#[derive(Deserialize)]
struct PerksReq {
    icon_effect: Option<String>,
    banner_effect: Option<String>,
    vanity: Option<String>,
}

/// Effets animés et lien court (« Gérer le serveur » requis ; débloqués par le niveau de boost).
async fn update_perks(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<PerksReq>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let level = server_level(&st, id).await?;
    if level < 1 {
        return Err(AppError::forbidden("Ces options demandent un serveur boosté"));
    }
    let clean_effect = |e: &Option<String>, banner: bool| -> ApiResult<Option<String>> {
        match e.as_deref().map(str::trim) {
            None => Ok(None),
            Some("") | Some("none") => Ok(Some(String::new())),
            Some(code) if effect_allowed(code, level, banner) => Ok(Some(code.to_string())),
            Some(_) => Err(AppError::forbidden(if banner { "Effet de bannière non débloqué à ce niveau de boost" } else { "Effet non débloqué à ce niveau de boost" })),
        }
    };
    let icon = clean_effect(&r.icon_effect, false)?;
    let banner = clean_effect(&r.banner_effect, true)?;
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

/// Serveur désigné par un lien court (uniquement s'il est encore boosté).
pub async fn vanity_server(st: &AppState, code: &str) -> ApiResult<Option<i64>> {
    Ok(sqlx::query_scalar("SELECT id FROM servers WHERE vanity = lower($1) AND boost_level >= 1").bind(code).fetch_optional(&st.db).await?)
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
async fn settle(st: &AppState, server_id: i64, level: i32, today: NaiveDate) -> ApiResult<(bool, i32)> {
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
        f.shields_left = shields_for(level);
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

/// État de la flamme d'un serveur, pour l'affichage (null si le serveur n'est pas boosté).
pub async fn flame_state(st: &AppState, server_id: i64) -> ApiResult<Value> {
    let row: Option<(i32, i64, i32, i32, Option<NaiveDate>, i32)> = sqlx::query_as(
        "SELECT s.boost_level, (SELECT count(*) FROM server_members WHERE server_id = s.id), f.count, f.best, f.last_valid_day, f.shields_left
         FROM servers s JOIN server_flames f ON f.server_id = s.id WHERE s.id = $1",
    )
    .bind(server_id)
    .fetch_optional(&st.db)
    .await?;
    let Some((level, members, count, best, last, shields)) = row.filter(|r| r.0 > 0) else {
        return Ok(Value::Null);
    };
    let today = today();
    let posters: i64 = sqlx::query_scalar("SELECT count(*) FROM server_flame_posters WHERE server_id = $1 AND day = $2")
        .bind(server_id).bind(today).fetch_one(&st.db).await?;
    Ok(json!({
        "count": count, "best": best, "today": today, "lit_today": last == Some(today),
        "posters_today": posters, "threshold": flame_threshold(members),
        "shields_left": shields, "shields_per_month": shields_for(level),
    }))
}

async fn get_flame(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::member_perms(&st, id, u.id).await?.ok_or_else(|| AppError::forbidden("Vous n'êtes pas membre de ce serveur"))?;
    Ok(Json(flame_state(&st, id).await?))
}

/// Après chaque message d'un membre dans un serveur boosté : compte le participant du jour,
/// et allume la journée quand le seuil est atteint.
pub async fn on_server_message(st: &AppState, server_id: i64, user_id: i64) {
    let res: ApiResult<()> = async {
        let row: Option<(i32, i64)> = sqlx::query_as(
            "SELECT boost_level, (SELECT count(*) FROM server_members WHERE server_id = s.id) FROM servers s WHERE id = $1 AND boost_level > 0",
        )
        .bind(server_id)
        .fetch_optional(&st.db)
        .await?;
        let Some((level, members)) = row else { return Ok(()) };
        let today = today();
        let r = sqlx::query("INSERT INTO server_flame_posters (server_id, day, user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING")
            .bind(server_id).bind(today).bind(user_id).execute(&st.db).await?;
        if r.rows_affected() == 0 {
            return Ok(());
        }
        sqlx::query("INSERT INTO server_flames (server_id, checked_day, shields_left, shields_month) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING")
            .bind(server_id).bind(today - Duration::days(1)).bind(shields_for(level)).bind(month_of(today))
            .execute(&st.db).await?;
        settle(st, server_id, level, today).await?;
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
    let list: Vec<(i64, i32)> = sqlx::query_as(
        "SELECT s.id, s.boost_level FROM servers s JOIN server_flames f ON f.server_id = s.id
         WHERE s.boost_level > 0 AND (f.checked_day IS NULL OR f.checked_day < $1 OR f.shields_month <> $2)",
    )
    .bind(today() - Duration::days(1))
    .bind(month_of(today()))
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    let today = today();
    for (sid, level) in list {
        match settle(st, sid, level, today).await {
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

    #[test]
    fn effects_by_level() {
        assert!(effect_allowed("lueur", 1, false));
        assert!(!effect_allowed("lueur", 1, true));
        assert!(effect_allowed("lueur", 2, true));
        assert!(!effect_allowed("pluie_etoiles", 2, false));
        assert!(effect_allowed("pluie_etoiles", 3, true));
        assert!(!effect_allowed("inconnu", 3, false));
    }
}

#[cfg(test)]
mod tests_boosts {
    use super::*;

    #[test]
    fn niveau_selon_le_nombre_de_boosts() {
        assert_eq!(level_for(0), 0);
        assert_eq!(level_for(1), 0);
        assert_eq!(level_for(2), 1);
        assert_eq!(level_for(6), 1);
        assert_eq!(level_for(7), 2);
        assert_eq!(level_for(13), 2);
        assert_eq!(level_for(14), 3);
        assert_eq!(level_for(40), 3);
    }
}
