//! Utilisateurs : profils, profils multiples, statuts, activité (Rich Presence),
//! relations (amis / blocage), clés publiques E2EE, niveaux, XP et succès.

use std::time::{Duration, Instant};

use axum::{
    extract::{Path, Query, State},
    routing::{get, post, put},
    Json, Router,
};
use once_cell::sync::Lazy;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::{event, notify},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me", get(get_me).patch(update_me))
        .route("/me/settings", axum::routing::patch(update_settings))
        .route("/me/username", put(change_username))
        .route("/users/username-available", get(username_available))
        .route("/me/status", put(update_status))
        .route("/me/activity", put(update_activity))
        .route("/me/keys", get(get_my_keys).put(put_my_keys))
        .route("/me/profiles", get(list_profiles).post(create_profile))
        .route("/me/profiles/{id}", axum::routing::patch(update_profile).delete(delete_profile))
        .route("/me/profiles/{id}/activate", post(activate_profile))
        .route("/me/achievements", get(my_achievements))
        .route("/me/relationships", get(list_relationships).post(add_friend))
        .route("/me/relationships/{id}", put(accept_friend).delete(remove_relationship))
        .route("/me/relationships/{id}/block", post(block_user))
        .route("/achievements", get(achievement_catalog))
        .route("/rewards", get(rewards_catalog))
        .route("/users/search", get(search_users))
        .route("/users/keys", post(batch_keys))
        .route("/users/{id}", get(get_user))
        .route("/users/{id}/keys", get(get_user_key))
}

// ------------------------------------------------------------------ Niveaux, récompenses, succès

pub fn level_for(xp: i64) -> i32 {
    ((xp.max(0) as f64 / 50.0).sqrt().floor() as i32) + 1
}
pub fn xp_for_level(level: i32) -> i64 {
    50 * ((level - 1).max(0) as i64).pow(2)
}

pub const FRAMES: &[(&str, &str, i32)] = &[
    ("none", "Aucun", 1),
    ("braise", "Braise", 3),
    ("flamme", "Flamme", 5),
    ("neon", "Néon", 10),
    ("aurore", "Aurore", 20),
    ("galaxie", "Galaxie", 30),
    ("couronne", "Couronne", 50),
    // Décors illustrés, ouverts à tout le monde (images dans apps/web/src/decors)
    ("decor-lapin", "Lapin de givre", 1),
    ("decor-loir", "Sieste dans les ronces", 1),
    ("decor-poulpe", "Poulpe du hublot", 1),
    ("decor-phare", "Phare dans la tempête", 1),
    ("decor-dragon", "Dragon de jade", 1),
    ("decor-geode", "Géode", 1),
    // Ouverts à tout le monde
    ("prisme", "Prisme", 1),
    ("obsidienne", "Obsidienne", 1),
    ("eclipse", "Éclipse", 1),
    ("cristal", "Cristal", 1),
    ("nebuleuse", "Nébuleuse", 1),
    // Boutique (niveau -1 = objet possédé, offert par l'équipe Zouplin)
    ("citrouille", "Citrouille", -1),
    ("flocon", "Flocon", -1),
    ("coeur", "Cœur", -1),
    ("artifice", "Feu d'artifice", -1),
    ("diamant", "Diamant", -1),
];
/// Un effet s'obtient avec une quête finie : -1 = objet possédé, comme pour la boutique.
pub const EFFECTS: &[(&str, &str, i32)] = &[
    ("none", "Aucun", 1),
    ("etincelles", "Étincelles", -1),
    ("lueur", "Lueur", -1),
    ("particules", "Particules", -1),
    ("aurore_boreale", "Aurore boréale", -1),
    // Effets illustrés (images dans apps/web/src/effets)
    ("scene-meduse", "Méduse de minuit", -1),
    ("scene-montgolfieres", "Départ des montgolfières", -1),
    ("pluie_etoiles", "Pluie d'étoiles", -1),
    ("braises_plus", "Braises", -1),
    ("neige", "Neige", -1),
    ("holo", "Holographique", -1),
    ("orbite", "Orbite", -1),
    ("confettis", "Confettis", -1),
    ("petales", "Pétales", -1),
    ("eclairs", "Éclairs", -1),
    ("bulles", "Bulles", -1),
];

/// Bordures de carte de profil (images dans apps/web/src/bordures) : libres pour tous.
pub const BORDERS: &[(&str, &str)] = &[
    ("none", "Aucune"),
    ("givre", "Givre et cristaux"),
    ("racines", "Racines et mousse"),
    ("courant", "Courant électrique"),
    ("recif", "Récif de minuit"),
];

fn check_border(b: &Option<String>) -> ApiResult<()> {
    match b {
        Some(b) if !BORDERS.iter().any(|x| x.0 == b) => Err(AppError::bad_request("Bordure inconnue")),
        _ => Ok(()),
    }
}

/// Profils multiples par compte.
pub const PROFILES_MAX: i64 = 10;
pub const TITLES: &[(i32, &str)] =
    &[(1, "Nouveau"), (5, "Habitué"), (10, "Pilier"), (20, "Vétéran"), (35, "Légende"), (50, "Mythique")];

pub const ACHIEVEMENTS: &[(&str, &str, &str, &str)] = &[
    ("first_message", "Premier message", "Envoyer son premier message sur Zouplin.", "💬"),
    ("messages_1000", "Bavard invétéré", "1 000 messages envoyés.", "📨"),
    ("days_100", "Fidèle", "100 jours sur Zouplin.", "📅"),
    ("flames_30", "Feu sacré", "30 jours de flammes consécutifs.", "🔥"),
    ("first_flame", "Première étincelle", "Valider sa première journée de flamme.", "✨"),
    ("first_server", "Bâtisseur", "Créer son premier serveur, ou en importer un de Discord.", "🏰"),
    ("level_10", "Pilier", "Atteindre le niveau 10.", "⭐"),
    ("twofa", "Coffre-fort", "Activer la double authentification.", "🔐"),
    ("referral_1", "Premier ami", "Un ami s'est inscrit avec votre lien.", "hare"),
    ("referral_5", "Bon guide", "Cinq amis inscrits avec votre lien.", "hare"),
    ("referral_10", "Chef de meute", "Dix amis inscrits avec votre lien.", "hare"),
    ("translator", "Traduction", "Une traduction proposée a été acceptée.", "translate"),
    ("messages_100", "Causeur", "100 messages envoyés.", "chat"),
    ("messages_10000", "Intarissable", "10 000 messages envoyés.", "chat"),
    ("level_25", "Confirmé", "Atteindre le niveau 25.", "star"),
    ("level_50", "Mythique", "Atteindre le niveau 50.", "star"),
    ("first_friend", "Premier ami", "Avoir un premier ami sur Zouplin.", "friend"),
    ("friends_10", "Populaire", "Avoir 10 amis.", "friend"),
    ("first_reaction", "Réactif", "Réagir à un message pour la première fois.", "smile"),
    ("first_voice", "Première voix", "Rejoindre un appel vocal.", "mic"),
    ("servers_5", "Explorateur", "Être membre de 5 serveurs.", "compass"),
    ("avatar", "Visage connu", "Mettre une photo de profil.", "camera"),
    ("bio", "Raconteur", "Écrire une bio sur son profil.", "pen"),
    ("night_owl", "Lapin de nuit", "Envoyer un message entre 2 h et 5 h du matin (heure de Paris).", "moon"),
    ("days_365", "Ancien", "Un an sur Zouplin.", "calendar"),
    ("pioneer", "Pionnier", "S'être inscrit avant le 1er juillet 2027.", "rocket"),
];

pub fn title_for(level: i32) -> &'static str {
    TITLES.iter().rev().find(|(l, _)| level >= *l).map(|(_, t)| *t).unwrap_or("Nouveau")
}

fn reward_allowed(list: &[(&str, &str, i32)], code: &str, level: i32, is_owner: bool, owned: &[String]) -> bool {
    if is_owner && code == "fondateur" {
        return true;
    }
    list.iter().any(|(c, _, l)| {
        *c == code
            && match *l {
                -1 => is_owner || owned.iter().any(|o| o == code),
                l => level >= l,
            }
    })
}

async fn level_of(st: &AppState, id: i64) -> ApiResult<i32> {
    Ok(sqlx::query_scalar("SELECT level FROM users WHERE id = $1").bind(id).fetch_one(&st.db).await?)
}

async fn rewards_catalog() -> Json<Value> {
    let map = |l: &[(&str, &str, i32)]| -> Vec<Value> {
        l.iter().map(|(c, n, lv)| json!({"code": c, "name": n, "level": lv, "shop": *lv == -1})).collect()
    };
    Json(json!({
        "frames": map(FRAMES),
        "effects": map(EFFECTS),
        "borders": BORDERS.iter().map(|(c, n)| json!({"code": c, "name": n})).collect::<Vec<_>>(),
        "titles": TITLES.iter().map(|(l, t)| json!({"level": l, "title": t})).collect::<Vec<_>>(),
    }))
}

async fn achievement_catalog() -> Json<Value> {
    Json(Value::Array(
        ACHIEVEMENTS
            .iter()
            .map(|(c, n, d, i)| json!({"code": c, "name": n, "description": d, "icon": i}))
            .collect(),
    ))
}

/// Débloque un succès (idempotent). Bonus de 100 XP et notification si nouveau.
pub async fn unlock_achievement(st: &AppState, user_id: i64, code: &str) {
    let r = sqlx::query("INSERT INTO achievements (user_id, code) VALUES ($1,$2) ON CONFLICT DO NOTHING")
        .bind(user_id)
        .bind(code)
        .execute(&st.db)
        .await;
    if matches!(r, Ok(ref x) if x.rows_affected() == 1) {
        let info = ACHIEVEMENTS.iter().find(|a| a.0 == code);
        let data = json!({
            "code": code,
            "name": info.map(|a| a.1).unwrap_or(code),
            "icon": info.map(|a| a.3).unwrap_or("🏆"),
        });
        notify(&st, user_id, "achievement", data).await;
        add_xp(st, user_id, 100).await;
    }
}

pub async fn add_xp(st: &AppState, user_id: i64, amount: i64) {
    if let Ok((xp, level)) = sqlx::query_as::<_, (i64, i32)>("UPDATE users SET xp = xp + $2 WHERE id = $1 RETURNING xp, level")
        .bind(user_id)
        .bind(amount)
        .fetch_one(&st.db)
        .await
    {
        apply_level(st, user_id, xp, level).await;
    }
}

async fn apply_level(st: &AppState, user_id: i64, xp: i64, old_level: i32) {
    let lvl = level_for(xp);
    if lvl != old_level {
        let _ = sqlx::query("UPDATE users SET level = $2 WHERE id = $1").bind(user_id).bind(lvl).execute(&st.db).await;
        if lvl > old_level {
            st.hub.send_user(
                user_id,
                &event("LEVEL_UP", json!({"level": lvl, "xp": xp, "title": title_for(lvl)})),
            );
            if lvl >= 10 {
                Box::pin(unlock_achievement(st, user_id, "level_10")).await;
            }
            if lvl >= 25 {
                Box::pin(unlock_achievement(st, user_id, "level_25")).await;
            }
            if lvl >= 50 {
                Box::pin(unlock_achievement(st, user_id, "level_50")).await;
            }
        }
    }
}

/// XP d'un message : +5 (au plus toutes les 10 s, anti-farm) et +25 pour le défi quotidien
/// « premier message du jour ».
pub async fn award_message_xp(st: &AppState, user_id: i64) {
    let row: Result<(i64, i32, i64), _> = sqlx::query_as(
        "UPDATE users SET
            messages_sent = messages_sent + 1,
            xp = xp
               + CASE WHEN last_xp_at IS NULL OR last_xp_at < now() - interval '10 seconds' THEN 5 ELSE 0 END
               + CASE WHEN last_daily_bonus IS DISTINCT FROM CURRENT_DATE THEN 25 ELSE 0 END,
            last_xp_at = CASE WHEN last_xp_at IS NULL OR last_xp_at < now() - interval '10 seconds' THEN now() ELSE last_xp_at END,
            last_daily_bonus = CURRENT_DATE
         WHERE id = $1 RETURNING xp, level, messages_sent",
    )
    .bind(user_id)
    .fetch_one(&st.db)
    .await;
    if let Ok((xp, level, sent)) = row {
        apply_level(st, user_id, xp, level).await;
        if sent == 1 {
            unlock_achievement(st, user_id, "first_message").await;
        }
        if sent >= 100 {
            unlock_achievement(st, user_id, "messages_100").await;
        }
        if sent >= 1000 {
            unlock_achievement(st, user_id, "messages_1000").await;
        }
        if sent >= 10000 {
            unlock_achievement(st, user_id, "messages_10000").await;
        }
        use chrono::Timelike;
        let h = chrono::Utc::now().with_timezone(&chrono_tz::Europe::Paris).hour();
        if (2..5).contains(&h) {
            unlock_achievement(st, user_id, "night_owl").await;
        }
    }
}

pub async fn check_seniority_achievement(st: &AppState, user_id: i64) {
    let old: Result<(bool,), _> =
        sqlx::query_as("SELECT created_at < now() - interval '100 days' FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_one(&st.db)
            .await;
    if matches!(old, Ok((true,))) {
        unlock_achievement(st, user_id, "days_100").await;
    }
    let flags: Result<(bool, bool), _> = sqlx::query_as(
        "SELECT created_at < now() - interval '365 days', created_at < '2027-07-01'::timestamptz FROM users WHERE id = $1",
    )
    .bind(user_id)
    .fetch_one(&st.db)
    .await;
    if let Ok((year, pioneer)) = flags {
        if year {
            unlock_achievement(st, user_id, "days_365").await;
        }
        if pioneer {
            unlock_achievement(st, user_id, "pioneer").await;
        }
    }
}

/// Succès liés aux amis (après une acceptation), pour les deux personnes.
pub async fn check_friend_achievements(st: &AppState, user_id: i64) {
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM relationships WHERE user_id = $1 AND status = 'friend'")
        .bind(user_id)
        .fetch_one(&st.db)
        .await
        .unwrap_or(0);
    if n >= 1 {
        unlock_achievement(st, user_id, "first_friend").await;
    }
    if n >= 10 {
        unlock_achievement(st, user_id, "friends_10").await;
    }
}

/// Succès « Explorateur » : membre de 5 serveurs.
pub async fn check_server_achievements(st: &AppState, user_id: i64) {
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM server_members WHERE user_id = $1")
        .bind(user_id)
        .fetch_one(&st.db)
        .await
        .unwrap_or(0);
    if n >= 5 {
        unlock_achievement(st, user_id, "servers_5").await;
    }
}

// ------------------------------------------------------------------ Représentations JSON

/// Champs publics d'un utilisateur (alias de table `u`). Ne contient JAMAIS de secret.
pub const PUBLIC_USER_SQL: &str = "jsonb_build_object(
    'id', u.id, 'username', u.username, 'display_name', u.display_name,
    'avatar_url', u.avatar_url, 'banner_url', u.banner_url, 'bio', u.bio,
    'accent_color', u.accent_color,
    'frame', u.frame,
    'profile_effect', u.profile_effect, 'card_border', u.card_border,
    'style', u.profile_style, 'supporter', u.supporter_since IS NOT NULL, 'tester', u.tester, 'staff', u.staff_role,
    'custom_status_text', CASE WHEN u.custom_status_expires_at IS NULL OR u.custom_status_expires_at > now() THEN u.custom_status_text END,
    'custom_status_emoji', CASE WHEN u.custom_status_expires_at IS NULL OR u.custom_status_expires_at > now() THEN u.custom_status_emoji END,
    'activity', CASE WHEN u.activity_visible AND u.status <> 'invisible' THEN u.activity END,
    'xp', u.xp, 'level', u.level, 'created_at', u.created_at, 'is_owner', u.id = 1, 'bot', u.is_bot, 'bot_verified', u.is_bot AND EXISTS(SELECT 1 FROM bot_apps ba WHERE ba.bot_id = u.id AND ba.verified),
    'achievements', (SELECT coalesce(jsonb_agg(a.code), '[]'::jsonb) FROM achievements a WHERE a.user_id = u.id)
)";

/// Version compacte pour les messages et listes de membres.
pub const MINI_USER_SQL: &str = "jsonb_build_object(
    'id', u.id, 'username', u.username, 'display_name', u.display_name,
    'avatar_url', u.avatar_url, 'accent_color', u.accent_color,
    'frame', u.frame,
    'style', u.profile_style, 'supporter', u.supporter_since IS NOT NULL, 'tester', u.tester, 'staff', u.staff_role,
    'level', u.level, 'is_owner', u.id = 1, 'bot', u.is_bot, 'banned', coalesce(u.banned_until > now(), false),
    'bot_verified', u.is_bot AND EXISTS(SELECT 1 FROM bot_apps ba WHERE ba.bot_id = u.id AND ba.verified))";

pub async fn public_user(st: &AppState, id: i64) -> ApiResult<Value> {
    let sql = format!("SELECT {PUBLIC_USER_SQL} FROM users u WHERE u.id = $1");
    let mut v: Value = sqlx::query_scalar(&sql)
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Utilisateur introuvable"))?;
    let level = v["level"].as_i64().unwrap_or(1) as i32;
    v["title"] = json!(if id == 1 { "Fondateur" } else { title_for(level) });
    v["presence"] = json!(st.hub.presence_of(id));
    Ok(v)
}

pub async fn mini_users(st: &AppState, ids: &[i64]) -> ApiResult<serde_json::Map<String, Value>> {
    if ids.is_empty() {
        return Ok(Default::default());
    }
    let sql = format!("SELECT u.id, {MINI_USER_SQL} FROM users u WHERE u.id = ANY($1)");
    let rows: Vec<(i64, Value)> = sqlx::query_as(&sql).bind(ids).fetch_all(&st.db).await?;
    Ok(rows.into_iter().map(|(id, v)| (id.to_string(), v)).collect())
}

/// Profil complet de l'utilisateur connecté (privé, mais sans aucun secret).
pub async fn load_me(st: &AppState, id: i64) -> ApiResult<Value> {
    let mut v = public_user(st, id).await?;
    let (email, status, settings, totp, tz, vis, activity, has_keys): (String, String, Value, bool, String, bool, Option<Value>, bool) =
        sqlx::query_as(
            "SELECT email, status, settings, totp_enabled, timezone, activity_visible, activity, e2ee_public_key IS NOT NULL
             FROM users WHERE id = $1",
        )
        .bind(id)
        .fetch_one(&st.db)
        .await?;
    let level = v["level"].as_i64().unwrap_or(1) as i32;
    v["email"] = json!(email);
    v["status"] = json!(status);
    v["settings"] = settings;
    v["totp_enabled"] = json!(totp);
    v["timezone"] = json!(tz);
    v["activity_visible"] = json!(vis);
    v["activity"] = activity.unwrap_or(Value::Null);
    v["has_e2ee_keys"] = json!(has_keys);
    // Cadres de la boutique et effets possédés (l'Owner les a tous).
    let mut items = crate::features::shop::owned(st, id, "frame").await;
    items.extend(crate::features::shop::owned(st, id, "effect").await);
    if id == crate::auth::OWNER_ID {
        items = FRAMES.iter().chain(EFFECTS.iter()).filter(|x| x.2 == -1).map(|x| x.0.to_string()).collect();
    }
    v["items"] = json!(items);
    v["effects_left"] = json!(crate::social::quests::effects_left(st, id).await?);
    // Les applications PC déjà installées réservent encore certaines options à « plus ».
    v["plus"] = json!(true);
    let (ev, e2fa, news, protected, masked): (bool, bool, bool, bool, bool) =
        sqlx::query_as("SELECT email_verified, email_2fa, email_news, login_protected, masked_code_hash IS NOT NULL FROM users WHERE id = $1").bind(id).fetch_one(&st.db).await?;
    v["email_verified"] = json!(ev);
    v["email_2fa"] = json!(e2fa);
    v["email_news"] = json!(news);
    v["login_protected"] = json!(protected);
    v["masked_code"] = json!(masked);
    v["staff_rights"] = json!(crate::auth::staff::rights(st, id).await?);
    v["xp_progress"] = json!({
        "current_level_xp": xp_for_level(level),
        "next_level_xp": xp_for_level(level + 1),
    });
    Ok(v)
}

// ------------------------------------------------------------------ Profil

async fn get_me(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    Ok(Json(load_me(&st, u.id).await?))
}

#[derive(Deserialize)]
struct UpdateMe {
    display_name: Option<String>,
    bio: Option<String>,
    avatar_url: Option<String>,
    banner_url: Option<String>,
    accent_color: Option<String>,
    frame: Option<String>,
    profile_effect: Option<String>,
    card_border: Option<String>,
    timezone: Option<String>,
    activity_visible: Option<bool>,
    style: Option<Value>,
    /// Badge de succès mis en avant à côté du nom ("" = aucun).
    badge: Option<String>,
}

/// Valide le style de profil : couleurs #rrggbb (1 à 3), angle 0-360, police connue. Rien d'autre n'est conservé.
fn clean_style(v: &Value) -> ApiResult<Value> {
    let hex = |c: &Value| c.as_str().filter(|s| s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|h| h.is_ascii_hexdigit())).map(|s| s.to_lowercase());
    let fill = |f: &Value| -> ApiResult<Value> {
        if f.is_null() {
            return Ok(Value::Null);
        }
        let colors: Vec<String> = f["colors"].as_array().map(|a| a.iter().filter_map(hex).collect()).unwrap_or_default();
        if colors.is_empty() || colors.len() > 3 {
            return Err(AppError::bad_request("Style : 1 à 3 couleurs #rrggbb"));
        }
        let angle = f["angle"].as_i64().unwrap_or(90).clamp(0, 360);
        Ok(json!({ "colors": colors, "angle": angle }))
    };
    let font = v["font"].as_str().unwrap_or("default");
    if !matches!(font, "default" | "serif" | "mono" | "rounded" | "display" | "hand") {
        return Err(AppError::bad_request("Police inconnue"));
    }
    let mut out = serde_json::Map::new();
    for k in ["name", "bg"] {
        let f = fill(&v[k])?;
        if !f.is_null() {
            out.insert(k.into(), f);
        }
    }
    if font != "default" {
        out.insert("font".into(), json!(font));
    }
    if v["glow"].as_bool() == Some(true) {
        out.insert("glow".into(), json!(true));
    }
    Ok(Value::Object(out))
}

/// Mêmes limites pour le profil principal et les profils enregistrés.
fn check_profile_text(display_name: &Option<String>, bio: &Option<String>, accent: &Option<String>) -> ApiResult<()> {
    if display_name.as_ref().is_some_and(|d| d.chars().count() > 32) {
        return Err(AppError::bad_request("Nom d'affichage trop long (32 max)"));
    }
    if bio.as_ref().is_some_and(|b| b.chars().count() > 1000) {
        return Err(AppError::bad_request("Bio trop longue (1000 max)"));
    }
    let hex = |c: &str| matches!(c.len(), 4 | 7 | 9) && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit());
    if accent.as_ref().is_some_and(|c| !c.is_empty() && !hex(c)) {
        return Err(AppError::bad_request("Couleur d'accent invalide (#rrggbb)"));
    }
    Ok(())
}

async fn update_me(State(st): State<AppState>, u: AuthUser, Json(r): Json<UpdateMe>) -> ApiResult<Json<Value>> {
    let (avatar, banner): (Option<String>, Option<String>) = sqlx::query_as("SELECT avatar_url, banner_url FROM users WHERE id = $1").bind(u.id)
        .fetch_optional(&st.db)
        .await?
        .unwrap_or_default();
    crate::media::check_own(&r.avatar_url, avatar.as_deref())?;
    crate::media::check_own(&r.banner_url, banner.as_deref())?;
    check_profile_text(&r.display_name, &r.bio, &r.accent_color)?;
    check_border(&r.card_border)?;
    if let Some(tz) = &r.timezone {
        tz.parse::<chrono_tz::Tz>().map_err(|_| AppError::bad_request("Fuseau horaire inconnu"))?;
    }
    let style = match &r.style {
        Some(v) => Some(clean_style(v)?),
        None => None,
    };
    let level = level_of(&st, u.id).await?;
    if let Some(f) = &r.frame {
        if !reward_allowed(FRAMES, f, level, u.is_owner(), &crate::features::shop::owned(&st, u.id, "frame").await) {
            return Err(AppError::forbidden("Ce cadre n'est pas encore débloqué"));
        }
    }
    if let Some(e) = &r.profile_effect {
        if !reward_allowed(EFFECTS, e, level, u.is_owner(), &crate::features::shop::owned(&st, u.id, "effect").await) {
            return Err(AppError::forbidden("Cet effet n'est pas encore débloqué"));
        }
    }
    sqlx::query(
        "UPDATE users SET
            display_name = CASE WHEN $2::text IS NULL THEN display_name ELSE NULLIF($2, '') END,
            bio = COALESCE($3, bio),
            avatar_url = CASE WHEN $4::text IS NULL THEN avatar_url ELSE NULLIF($4, '') END,
            banner_url = CASE WHEN $5::text IS NULL THEN banner_url ELSE NULLIF($5, '') END,
            accent_color = CASE WHEN $6::text IS NULL THEN accent_color ELSE NULLIF($6, '') END,
            frame = COALESCE($7, frame),
            profile_effect = COALESCE($8, profile_effect),
            timezone = COALESCE($9, timezone),
            activity_visible = COALESCE($10, activity_visible),
            activity = CASE WHEN $10 IS FALSE THEN NULL ELSE activity END,
            profile_style = COALESCE($11 || CASE WHEN profile_style ? 'badge' THEN jsonb_build_object('badge', profile_style->'badge') ELSE '{}'::jsonb END, profile_style),
            card_border = COALESCE($12, card_border)
         WHERE id = $1",
    )
    .bind(u.id)
    .bind(r.display_name.map(|s| s.trim().to_string()))
    .bind(r.bio)
    .bind(r.avatar_url)
    .bind(r.banner_url)
    .bind(r.accent_color)
    .bind(r.frame)
    .bind(r.profile_effect)
    .bind(r.timezone)
    .bind(r.activity_visible)
    .bind(style)
    .bind(r.card_border)
    .execute(&st.db)
    .await?;
    if let Some(b) = &r.badge {
        if b.is_empty() {
            sqlx::query("UPDATE users SET profile_style = profile_style - 'badge' WHERE id = $1").bind(u.id).execute(&st.db).await?;
        } else {
            let owned: Option<(String,)> = sqlx::query_as("SELECT code FROM achievements WHERE user_id = $1 AND code = $2")
                .bind(u.id).bind(b).fetch_optional(&st.db).await?;
            if owned.is_none() {
                return Err(AppError::forbidden("Ce succès n'est pas débloqué"));
            }
            sqlx::query("UPDATE users SET profile_style = profile_style || jsonb_build_object('badge', $2::text) WHERE id = $1")
                .bind(u.id).bind(b).execute(&st.db).await?;
        }
    }
    // synchronise le profil visuel actif
    sqlx::query(
        "UPDATE user_profiles p SET display_name = u.display_name, avatar_url = u.avatar_url, banner_url = u.banner_url,
            bio = u.bio, accent_color = u.accent_color, frame = u.frame, profile_effect = u.profile_effect, card_border = u.card_border, profile_style = u.profile_style
         FROM users u WHERE u.id = $1 AND p.user_id = u.id AND p.active",
    )
    .bind(u.id)
    .execute(&st.db)
    .await?;
    let (has_avatar, has_bio): (bool, bool) =
        sqlx::query_as("SELECT avatar_url IS NOT NULL, coalesce(length(trim(bio)), 0) > 0 FROM users WHERE id = $1")
            .bind(u.id)
            .fetch_one(&st.db)
            .await?;
    if has_avatar {
        unlock_achievement(&st, u.id, "avatar").await;
    }
    if has_bio {
        unlock_achievement(&st, u.id, "bio").await;
    }
    broadcast_user_update(&st, u.id).await;
    Ok(Json(load_me(&st, u.id).await?))
}

#[derive(Deserialize)]
struct UsernameReq {
    username: String,
}

/// Vérifie un @ : format valide et non pris par un autre compte (la casse ne compte pas).
pub(crate) async fn check_username(st: &AppState, me: i64, raw: &str) -> ApiResult<String> {
    let name = raw.trim().trim_start_matches('@').to_string();
    if !crate::auth::USERNAME_RE.is_match(&name) {
        return Err(AppError::bad_request("@ invalide : 3 à 32 caractères, lettres et chiffres uniquement (pas d'espace, d'accent ni de caractère spécial)"));
    }
    let taken: Option<(i64,)> = sqlx::query_as("SELECT id FROM users WHERE lower(username) = lower($1) AND id <> $2")
        .bind(&name)
        .bind(me)
        .fetch_optional(&st.db)
        .await?;
    if taken.is_some() {
        return Err(AppError::conflict("Ce @ est déjà pris"));
    }
    Ok(name)
}

async fn username_available(State(st): State<AppState>, u: AuthUser, Query(r): Query<UsernameReq>) -> ApiResult<Json<Value>> {
    Ok(Json(match check_username(&st, u.id, &r.username).await {
        Ok(_) => json!({ "available": true }),
        Err(e) => json!({ "available": false, "reason": e.message }),
    }))
}

async fn change_username(State(st): State<AppState>, u: AuthUser, Json(r): Json<UsernameReq>) -> ApiResult<Json<Value>> {
    let name = check_username(&st, u.id, &r.username).await?;
    let res = sqlx::query("UPDATE users SET username = $2 WHERE id = $1").bind(u.id).bind(&name).execute(&st.db).await;
    if let Err(sqlx::Error::Database(e)) = &res {
        // course avec un autre compte qui prend le même @ au même instant
        if e.is_unique_violation() {
            return Err(AppError::conflict("Ce @ est déjà pris"));
        }
    }
    res?;
    broadcast_user_update(&st, u.id).await;
    Ok(Json(load_me(&st, u.id).await?))
}

/// Dernière diffusion de chaque compte, et si une diffusion différée est déjà prévue.
static LAST_UPDATE: Lazy<dashmap::DashMap<i64, (Instant, bool)>> = Lazy::new(dashmap::DashMap::new);
const UPDATE_EVERY: Duration = Duration::from_secs(3);

/// Annonce le profil à jour à tous : une diffusion au plus toutes les 3 s par compte. Les changements
/// rapprochés sont regroupés, et le dernier état part toujours.
pub async fn broadcast_user_update(st: &AppState, id: i64) {
    let wait = {
        let mut e = LAST_UPDATE.entry(id).or_insert((Instant::now() - UPDATE_EVERY, false));
        if e.1 {
            return;
        }
        let since = e.0.elapsed();
        if since >= UPDATE_EVERY {
            e.0 = Instant::now();
            None
        } else {
            e.1 = true;
            Some(UPDATE_EVERY - since)
        }
    };
    if LAST_UPDATE.len() > 5000 {
        LAST_UPDATE.retain(|_, (t, pending)| *pending || t.elapsed() < UPDATE_EVERY);
    }
    match wait {
        None => send_user_update(st, id).await,
        Some(d) => {
            let st = st.clone();
            tokio::spawn(async move {
                tokio::time::sleep(d).await;
                LAST_UPDATE.insert(id, (Instant::now(), false));
                send_user_update(&st, id).await;
            });
        }
    }
}

async fn send_user_update(st: &AppState, id: i64) {
    if let Ok(v) = public_user(st, id).await {
        st.hub.broadcast(&event("USER_UPDATE", v));
    }
}

/// Réglages lus par le serveur : leur type est vérifié à l'écriture.
fn check_settings(patch: &Value) -> ApiResult<()> {
    // Discussions masquées : la liste ne change qu'avec le code (auth/guard.rs).
    if patch.get("maskedDms").is_some() {
        return Err(AppError::bad_request("Utilisez le code des discussions masquées"));
    }
    let bad = ["showPreviews", "privacyMode", "desktopNotifications"].iter().any(|k| patch.get(k).is_some_and(|v| !v.is_boolean() && !v.is_null()))
        || patch.get("dndSchedule").is_some_and(|v| !v.is_object() && !v.is_null())
        || patch.get("mutedChannels").is_some_and(|v| !v.is_array() && !v.is_null());
    if bad {
        return Err(AppError::bad_request("Paramètres invalides"));
    }
    Ok(())
}

async fn update_settings(State(st): State<AppState>, u: AuthUser, Json(patch): Json<Value>) -> ApiResult<Json<Value>> {
    if !patch.is_object() || patch.to_string().len() > 64 * 1024 {
        return Err(AppError::bad_request("Paramètres invalides (64 Kio max)"));
    }
    check_settings(&patch)?;
    // Taille totale bornée (256 Kio) ; un compte déjà au-dessus peut encore réduire ses réglages.
    let v: Option<Value> = sqlx::query_scalar(
        "UPDATE users SET settings = settings || $2 WHERE id = $1
         AND (octet_length((settings || $2)::text) <= 262144 OR octet_length((settings || $2)::text) <= octet_length(settings::text))
         RETURNING settings",
    )
    .bind(u.id)
    .bind(&patch)
    .fetch_optional(&st.db)
    .await?;
    let v = v.ok_or_else(|| AppError::bad_request("Vos paramètres prennent trop de place (256 Kio max) : allégez le CSS personnalisé ou les favoris"))?;
    st.hub.send_user(u.id, &event("SETTINGS_UPDATE", v.clone()));
    Ok(Json(v))
}

#[derive(Deserialize)]
struct StatusReq {
    status: Option<String>,
    custom_status_text: Option<String>,
    custom_status_emoji: Option<String>,
    /// Durée en minutes (null = permanent).
    custom_status_minutes: Option<i64>,
    #[serde(default)]
    clear_custom: bool,
}

/// Emoji de statut : vide, un emoji classique (quelques caractères, sans balise), ou un emoji de serveur <:nom:id>.
pub(crate) fn valid_status_emoji(e: &str) -> bool {
    if e.is_empty() {
        return true;
    }
    if let Some(inner) = e.strip_prefix("<a:").or_else(|| e.strip_prefix("<:")).and_then(|x| x.strip_suffix('>')) {
        let mut parts = inner.splitn(2, ':');
        let (name, id) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        return (2..=32).contains(&name.len())
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            && (1..=20).contains(&id.len())
            && id.chars().all(|c| c.is_ascii_digit());
    }
    e.chars().count() <= 16 && !e.contains(['<', '>'])
}

async fn update_status(State(st): State<AppState>, u: AuthUser, Json(r): Json<StatusReq>) -> ApiResult<Json<Value>> {
    if let Some(s) = &r.status {
        if !matches!(s.as_str(), "online" | "idle" | "dnd" | "invisible") {
            return Err(AppError::bad_request("Statut invalide"));
        }
        sqlx::query("UPDATE users SET status = $2 WHERE id = $1").bind(u.id).bind(s).execute(&st.db).await?;
        st.hub.set_presence(u.id, s);
    }
    if r.clear_custom {
        sqlx::query("UPDATE users SET custom_status_text = NULL, custom_status_emoji = NULL, custom_status_expires_at = NULL WHERE id = $1")
            .bind(u.id)
            .execute(&st.db)
            .await?;
    } else if r.custom_status_text.is_some() || r.custom_status_emoji.is_some() {
        let text = r.custom_status_text.unwrap_or_default();
        if text.chars().count() > 128 {
            return Err(AppError::bad_request("Statut personnalisé trop long (128 max)"));
        }
        let emoji = r.custom_status_emoji.unwrap_or_default();
        if !valid_status_emoji(&emoji) {
            return Err(AppError::bad_request("Emoji de statut invalide"));
        }
        sqlx::query(
            "UPDATE users SET custom_status_text = NULLIF($2,''), custom_status_emoji = NULLIF($3,''),
                custom_status_expires_at = CASE WHEN $4::bigint IS NULL THEN NULL ELSE now() + make_interval(mins => $4::int) END
             WHERE id = $1",
        )
        .bind(u.id)
        .bind(text)
        .bind(emoji)
        .bind(r.custom_status_minutes.map(|m| m.clamp(1, 525_600)))
        .execute(&st.db)
        .await?;
    }
    // Un statut choisi à la main passe avant les statuts programmés.
    crate::social::clock::by_hand(&st, u.id).await;
    broadcast_user_update(&st, u.id).await;
    Ok(Json(load_me(&st, u.id).await?))
}

#[derive(Deserialize)]
struct ActivityReq {
    /// { "type": "playing"|"listening"|"watching"|"velox", "name": "...", "details": "..." } ou null
    activity: Option<Value>,
}

async fn update_activity(State(st): State<AppState>, u: AuthUser, Json(r): Json<ActivityReq>) -> ApiResult<Json<Value>> {
    let act = match r.activity {
        Some(a) if a.is_object() => {
            let kind = a["type"].as_str().unwrap_or("");
            if !matches!(kind, "playing" | "listening" | "watching" | "velox") {
                return Err(AppError::bad_request("Type d'activité invalide"));
            }
            let name: String = a["name"].as_str().unwrap_or("").chars().take(64).collect();
            let details: String = a["details"].as_str().unwrap_or("").chars().take(128).collect();
            Some(json!({"type": kind, "name": name, "details": details, "since": chrono::Utc::now()}))
        }
        _ => None,
    };
    // Partage d'activité coupé : rien n'est gardé, même si une ancienne application en envoie encore.
    // Invisible : l'activité est gardée mais pas annoncée (sinon elle trahirait la connexion).
    let quiet: bool = sqlx::query_scalar(
        "UPDATE users SET activity = CASE WHEN activity_visible THEN $2::jsonb END WHERE id = $1 RETURNING status = 'invisible' OR NOT activity_visible",
    )
    .bind(u.id)
    .bind(&act)
    .fetch_one(&st.db)
    .await?;
    if !quiet {
        broadcast_user_update(&st, u.id).await;
    }
    Ok(Json(json!({ "activity": act })))
}

// ------------------------------------------------------------------ Clés E2EE

async fn get_my_keys(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let (public_key, private_enc): (Option<String>, Option<String>) =
        sqlx::query_as("SELECT e2ee_public_key, e2ee_private_key_enc FROM users WHERE id = $1")
            .bind(u.id)
            .fetch_one(&st.db)
            .await?;
    // La clé privée est chiffrée côté client (dérivée du mot de passe) : le serveur ne peut pas la lire.
    Ok(Json(json!({ "public_key": public_key, "encrypted_private_key": private_enc })))
}

#[derive(Deserialize)]
struct KeysReq {
    public_key: String,
    encrypted_private_key: String,
    #[serde(default)]
    password: String,
}

async fn put_my_keys(State(st): State<AppState>, u: AuthUser, Json(r): Json<KeysReq>) -> ApiResult<Json<Value>> {
    if r.public_key.len() > 4096 || r.encrypted_private_key.len() > 16384 {
        return Err(AppError::bad_request("Clés trop volumineuses"));
    }
    // Remplacer une clé existante exige le mot de passe : sinon un jeton volé suffirait à faire
    // chiffrer les messages des correspondants pour une clé de l'attaquant.
    let (existing, hash): (Option<String>, String) =
        sqlx::query_as("SELECT e2ee_public_key, password_hash FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    if existing.is_some() {
        crate::auth::check_own_password(&st, u.id, &r.password, &hash)?;
    }
    sqlx::query("UPDATE users SET e2ee_public_key = $2, e2ee_private_key_enc = $3 WHERE id = $1")
        .bind(u.id)
        .bind(&r.public_key)
        .bind(&r.encrypted_private_key)
        .execute(&st.db)
        .await?;
    st.hub.broadcast(&event("USER_KEY_UPDATE", json!({"user_id": u.id, "public_key": r.public_key})));
    Ok(Json(json!({ "ok": true })))
}

async fn get_user_key(State(st): State<AppState>, _u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let k: Option<Option<String>> = sqlx::query_scalar("SELECT e2ee_public_key FROM users WHERE id = $1")
        .bind(id)
        .fetch_optional(&st.db)
        .await?;
    let k = k.ok_or_else(|| AppError::not_found("Utilisateur introuvable"))?;
    Ok(Json(json!({ "user_id": id, "public_key": k })))
}

#[derive(Deserialize)]
struct BatchKeys {
    ids: Vec<i64>,
}

async fn batch_keys(State(st): State<AppState>, _u: AuthUser, Json(r): Json<BatchKeys>) -> ApiResult<Json<Value>> {
    let rows: Vec<(i64, Option<String>)> =
        sqlx::query_as("SELECT id, e2ee_public_key FROM users WHERE id = ANY($1)").bind(&r.ids).fetch_all(&st.db).await?;
    let map: serde_json::Map<String, Value> = rows.into_iter().map(|(id, k)| (id.to_string(), json!(k))).collect();
    Ok(Json(Value::Object(map)))
}

// ------------------------------------------------------------------ Consultation

async fn get_user(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let mut v = public_user(&st, id).await?;
    let rel: Option<String> = sqlx::query_scalar("SELECT status FROM relationships WHERE user_id = $1 AND other_id = $2")
        .bind(u.id)
        .bind(id)
        .fetch_optional(&st.db)
        .await?;
    v["relationship"] = json!(rel);
    let mutual: Vec<i64> = sqlx::query_scalar(
        "SELECT a.server_id FROM server_members a JOIN server_members b ON a.server_id = b.server_id WHERE a.user_id = $1 AND b.user_id = $2",
    )
    .bind(u.id)
    .bind(id)
    .fetch_all(&st.db)
    .await?;
    v["mutual_servers"] = json!(mutual);
    v["minecraft"] = json!(crate::minecraft::shown_names(&st, id).await);
    Ok(Json(v))
}

#[derive(Deserialize)]
struct SearchQ {
    q: String,
}

async fn search_users(State(st): State<AppState>, _u: AuthUser, Query(q): Query<SearchQ>) -> ApiResult<Json<Value>> {
    let term = q.q.trim().to_lowercase();
    if term.is_empty() {
        return Ok(Json(json!([])));
    }
    let id_term: Option<i64> = term.parse().ok();
    let sql = format!(
        "SELECT coalesce(jsonb_agg({MINI_USER_SQL}), '[]'::jsonb) FROM (SELECT * FROM users
         WHERE lower(username) LIKE $1 || '%' OR id = $2 ORDER BY length(username) LIMIT 20) u"
    );
    let v: Value = sqlx::query_scalar(&sql).bind(&term).bind(id_term).fetch_one(&st.db).await?;
    Ok(Json(v))
}

// ------------------------------------------------------------------ Profils multiples

async fn list_profiles(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar("SELECT jsonb_agg(p ORDER BY p.id) FROM user_profiles p WHERE user_id = $1")
        .bind(u.id)
        .fetch_one(&st.db)
        .await?;
    Ok(Json(v.unwrap_or(json!([]))))
}

#[derive(Deserialize)]
struct ProfileReq {
    name: Option<String>,
    display_name: Option<String>,
    avatar_url: Option<String>,
    banner_url: Option<String>,
    bio: Option<String>,
    accent_color: Option<String>,
    frame: Option<String>,
    profile_effect: Option<String>,
    card_border: Option<String>,
}

async fn create_profile(State(st): State<AppState>, u: AuthUser, Json(r): Json<ProfileReq>) -> ApiResult<Json<Value>> {
    let (count,): (i64,) = sqlx::query_as("SELECT count(*) FROM user_profiles WHERE user_id = $1").bind(u.id).fetch_one(&st.db).await?;
    if count >= PROFILES_MAX {
        return Err(AppError::bad_request(format!("{PROFILES_MAX} profils maximum")));
    }
    let name = r.name.unwrap_or_else(|| format!("Profil {}", count + 1));
    let v: Value = sqlx::query_scalar(
        "INSERT INTO user_profiles (user_id, name, display_name, avatar_url, banner_url, bio, accent_color, profile_style)
         SELECT $1, $2, display_name, avatar_url, banner_url, bio, accent_color, profile_style FROM users WHERE id = $1
         RETURNING to_jsonb(user_profiles)",
    )
    .bind(u.id)
    .bind(name.chars().take(32).collect::<String>())
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

async fn update_profile(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<ProfileReq>) -> ApiResult<Json<Value>> {
    let (avatar, banner): (Option<String>, Option<String>) = sqlx::query_as("SELECT avatar_url, banner_url FROM user_profiles WHERE id = $1 AND user_id = $2").bind(id).bind(u.id)
        .fetch_optional(&st.db)
        .await?
        .unwrap_or_default();
    crate::media::check_own(&r.avatar_url, avatar.as_deref())?;
    crate::media::check_own(&r.banner_url, banner.as_deref())?;
    check_profile_text(&r.display_name, &r.bio, &r.accent_color)?;
    check_border(&r.card_border)?;
    let level = level_of(&st, u.id).await?;
    let (own_f, own_e) = (crate::features::shop::owned(&st, u.id, "frame").await, crate::features::shop::owned(&st, u.id, "effect").await);
    if r.frame.as_ref().is_some_and(|f| !reward_allowed(FRAMES, f, level, u.is_owner(), &own_f))
        || r.profile_effect.as_ref().is_some_and(|e| !reward_allowed(EFFECTS, e, level, u.is_owner(), &own_e))
    {
        return Err(AppError::forbidden("Récompense non débloquée"));
    }
    let v: Option<Value> = sqlx::query_scalar(
        "UPDATE user_profiles SET name = COALESCE($3, name), display_name = COALESCE($4, display_name),
            avatar_url = COALESCE($5, avatar_url), banner_url = COALESCE($6, banner_url), bio = COALESCE($7, bio),
            accent_color = COALESCE($8, accent_color), frame = COALESCE($9, frame), profile_effect = COALESCE($10, profile_effect), card_border = COALESCE($11, card_border)
         WHERE id = $1 AND user_id = $2 RETURNING to_jsonb(user_profiles)",
    )
    .bind(id)
    .bind(u.id)
    .bind(r.name.map(|n| n.chars().take(32).collect::<String>()))
    .bind(r.display_name)
    .bind(r.avatar_url)
    .bind(r.banner_url)
    .bind(r.bio)
    .bind(r.accent_color)
    .bind(r.frame)
    .bind(r.profile_effect)
    .bind(r.card_border)
    .fetch_optional(&st.db)
    .await?;
    let v = v.ok_or_else(|| AppError::not_found("Profil introuvable"))?;
    if v["active"].as_bool() == Some(true) {
        recheck_cosmetics(&st, &u, id).await?;
        apply_profile(&st, u.id, id).await?;
    }
    Ok(Json(v))
}

async fn apply_profile(st: &AppState, user_id: i64, profile_id: i64) -> ApiResult<()> {
    sqlx::query(
        "UPDATE users u SET display_name = p.display_name, avatar_url = p.avatar_url, banner_url = p.banner_url,
            bio = p.bio, accent_color = p.accent_color, frame = p.frame, profile_effect = p.profile_effect, card_border = p.card_border,
            profile_style = p.profile_style
         FROM user_profiles p WHERE p.id = $2 AND p.user_id = $1 AND u.id = $1",
    )
    .bind(user_id)
    .bind(profile_id)
    .execute(&st.db)
    .await?;
    broadcast_user_update(st, user_id).await;
    Ok(())
}

async fn activate_profile(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let r = sqlx::query("UPDATE user_profiles SET active = (id = $2) WHERE user_id = $1")
        .bind(u.id)
        .bind(id)
        .execute(&st.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(AppError::not_found("Profil introuvable"));
    }
    recheck_cosmetics(&st, &u, id).await?;
    apply_profile(&st, u.id, id).await?;
    Ok(Json(load_me(&st, u.id).await?))
}

/// Cadre et effet revérifiés : un cosmétique retiré (boutique, niveau) ne revient pas.
async fn recheck_cosmetics(st: &AppState, u: &AuthUser, id: i64) -> ApiResult<()> {
    let (frame, effect): (Option<String>, Option<String>) =
        sqlx::query_as("SELECT frame, profile_effect FROM user_profiles WHERE id = $1 AND user_id = $2").bind(id).bind(u.id).fetch_one(&st.db).await?;
    let level = level_of(st, u.id).await?;
    let (own_f, own_e) = (crate::features::shop::owned(st, u.id, "frame").await, crate::features::shop::owned(st, u.id, "effect").await);
    let bad_f = frame.as_deref().is_some_and(|f| !f.is_empty() && f != "none" && !reward_allowed(FRAMES, f, level, u.is_owner(), &own_f));
    let bad_e = effect.as_deref().is_some_and(|e| !e.is_empty() && e != "none" && !reward_allowed(EFFECTS, e, level, u.is_owner(), &own_e));
    if bad_f || bad_e {
        sqlx::query(
            "UPDATE user_profiles SET frame = CASE WHEN $3 THEN 'none' ELSE frame END, profile_effect = CASE WHEN $4 THEN 'none' ELSE profile_effect END
             WHERE id = $1 AND user_id = $2",
        )
        .bind(id)
        .bind(u.id)
        .bind(bad_f)
        .bind(bad_e)
        .execute(&st.db)
        .await?;
    }
    Ok(())
}

async fn delete_profile(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let r = sqlx::query("DELETE FROM user_profiles WHERE id = $1 AND user_id = $2 AND NOT active")
        .bind(id)
        .bind(u.id)
        .execute(&st.db)
        .await?;
    if r.rows_affected() == 0 {
        return Err(AppError::bad_request("Impossible de supprimer le profil actif"));
    }
    Ok(Json(json!({ "ok": true })))
}

async fn my_achievements(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Option<Value> = sqlx::query_scalar("SELECT jsonb_agg(jsonb_build_object('code', code, 'unlocked_at', unlocked_at)) FROM achievements WHERE user_id = $1")
        .bind(u.id)
        .fetch_one(&st.db)
        .await?;
    Ok(Json(v.unwrap_or(json!([]))))
}

// ------------------------------------------------------------------ Relations

pub async fn is_blocked(st: &AppState, a: i64, b: i64) -> ApiResult<bool> {
    let (x,): (bool,) = sqlx::query_as(
        "SELECT EXISTS(SELECT 1 FROM relationships WHERE status = 'blocked' AND ((user_id = $1 AND other_id = $2) OR (user_id = $2 AND other_id = $1)))",
    )
    .bind(a)
    .bind(b)
    .fetch_one(&st.db)
    .await?;
    Ok(x)
}

/// Retire de `ids` les personnes qui ont bloqué `author` (messages et frappe dans un groupe).
pub async fn drop_blockers(st: &AppState, author: i64, ids: &mut Vec<i64>) -> ApiResult<()> {
    let blockers: Vec<i64> =
        sqlx::query_scalar("SELECT user_id FROM relationships WHERE other_id = $1 AND status = 'blocked'").bind(author).fetch_all(&st.db).await?;
    ids.retain(|i| !blockers.contains(i));
    Ok(())
}

/// Peut-on ajouter cette personne à un groupe ? Il faut être amis ou partager un serveur, sans blocage.
/// Le serveur officiel ne compte pas : tous les comptes y sont.
pub async fn can_invite(st: &AppState, me: i64, other: i64) -> ApiResult<bool> {
    if is_blocked(st, me, other).await? {
        return Ok(false);
    }
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM relationships WHERE user_id = $1 AND other_id = $2 AND status = 'friend')
             OR EXISTS(SELECT 1 FROM server_members a JOIN server_members b ON b.server_id = a.server_id
                       JOIN servers s ON s.id = a.server_id WHERE a.user_id = $1 AND b.user_id = $2 AND NOT s.is_official)",
    )
    .bind(me)
    .bind(other)
    .fetch_one(&st.db)
    .await?)
}

async fn list_relationships(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let sql = format!(
        "SELECT r.other_id, r.status, {MINI_USER_SQL} FROM relationships r JOIN users u ON u.id = r.other_id WHERE r.user_id = $1"
    );
    let rows: Vec<(i64, String, Value)> = sqlx::query_as(&sql).bind(u.id).fetch_all(&st.db).await?;
    let list: Vec<Value> = rows
        .into_iter()
        .map(|(id, status, user)| json!({"user": user, "status": status, "presence": st.hub.presence_of(id)}))
        .collect();
    Ok(Json(Value::Array(list)))
}

fn rel_event(st: &AppState, a: i64, b: i64) {
    st.hub.send_users(&[a, b], &event("RELATIONSHIP_UPDATE", json!({"users": [a, b]})));
}

#[derive(Deserialize)]
struct AddFriend {
    username: String,
}

async fn add_friend(State(st): State<AppState>, u: AuthUser, Json(r): Json<AddFriend>) -> ApiResult<Json<Value>> {
    let target: Option<(i64,)> = sqlx::query_as("SELECT id FROM users WHERE lower(username) = lower($1)")
        .bind(r.username.trim().trim_start_matches('@'))
        .fetch_optional(&st.db)
        .await?;
    let (tid,) = target.ok_or_else(|| AppError::not_found("Aucun utilisateur avec ce pseudo"))?;
    if tid == u.id {
        return Err(AppError::bad_request("Vous ne pouvez pas vous ajouter vous-même"));
    }
    check_can_request(&st, &u, tid).await?;
    Ok(Json(json!({ "status": request_friend(&st, &u, tid).await? })))
}

/// Limite de débit, robots et blocages, avant toute demande d'ami (pseudo ou carte).
pub async fn check_can_request(st: &AppState, u: &AuthUser, tid: i64) -> ApiResult<()> {
    st.actions.check(&st.db, u.id, "friend")?;
    if sqlx::query_scalar::<_, bool>("SELECT is_bot FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await? {
        return Err(AppError::forbidden("Un bot ne peut pas envoyer de demande d'ami"));
    }
    if is_blocked(st, u.id, tid).await? {
        return Err(AppError::forbidden("Impossible d'envoyer une demande à cet utilisateur"));
    }
    Ok(())
}

/// Devient ami directement (code « en personne » d'une carte de profil).
pub async fn make_friends(st: &AppState, a: i64, b: i64) -> ApiResult<()> {
    sqlx::query(
        "INSERT INTO relationships (user_id, other_id, status) VALUES ($1,$2,'friend'), ($2,$1,'friend')
         ON CONFLICT (user_id, other_id) DO UPDATE SET status = 'friend'",
    )
    .bind(a)
    .bind(b)
    .execute(&st.db)
    .await?;
    rel_event(st, a, b);
    check_friend_achievements(st, a).await;
    check_friend_achievements(st, b).await;
    Ok(())
}

/// Envoie la demande (ou accepte celle déjà reçue) et renvoie l'état obtenu.
pub async fn request_friend(st: &AppState, u: &AuthUser, tid: i64) -> ApiResult<&'static str> {
    let theirs: Option<String> = sqlx::query_scalar("SELECT status FROM relationships WHERE user_id = $1 AND other_id = $2")
        .bind(tid)
        .bind(u.id)
        .fetch_optional(&st.db)
        .await?;
    let (mine, other) = if theirs.as_deref() == Some("outgoing") { ("friend", "friend") } else { ("outgoing", "incoming") };
    let mut tx = st.db.begin().await?;
    for (a, b, s) in [(u.id, tid, mine), (tid, u.id, other)] {
        sqlx::query(
            "INSERT INTO relationships (user_id, other_id, status) VALUES ($1,$2,$3)
             ON CONFLICT (user_id, other_id) DO UPDATE SET status = EXCLUDED.status",
        )
        .bind(a)
        .bind(b)
        .bind(s)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    if mine == "outgoing" {
        notify(st, tid, "friend_request", json!({"from": u.id, "username": u.username})).await;
    }
    rel_event(st, u.id, tid);
    Ok(mine)
}

async fn accept_friend(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let r = sqlx::query(
        "UPDATE relationships SET status = 'friend' WHERE ((user_id = $1 AND other_id = $2 AND status = 'incoming')
            OR (user_id = $2 AND other_id = $1 AND status = 'outgoing'))",
    )
    .bind(u.id)
    .bind(id)
    .execute(&st.db)
    .await?;
    if r.rows_affected() < 2 {
        return Err(AppError::not_found("Aucune demande en attente"));
    }
    notify(&st, id, "friend_accepted", json!({"from": u.id, "username": u.username})).await;
    rel_event(&st, u.id, id);
    check_friend_achievements(&st, u.id).await;
    check_friend_achievements(&st, id).await;
    Ok(Json(json!({ "status": "friend" })))
}

async fn remove_relationship(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM relationships WHERE user_id = $1 AND other_id = $2").bind(u.id).bind(id).execute(&st.db).await?;
    sqlx::query("DELETE FROM relationships WHERE user_id = $2 AND other_id = $1 AND status <> 'blocked'")
        .bind(u.id)
        .bind(id)
        .execute(&st.db)
        .await?;
    rel_event(&st, u.id, id);
    Ok(Json(json!({ "ok": true })))
}

async fn block_user(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    if id == u.id {
        return Err(AppError::bad_request("Action impossible"));
    }
    sqlx::query(
        "INSERT INTO relationships (user_id, other_id, status) VALUES ($1,$2,'blocked')
         ON CONFLICT (user_id, other_id) DO UPDATE SET status = 'blocked'",
    )
    .bind(u.id)
    .bind(id)
    .execute(&st.db)
    .await?;
    sqlx::query("DELETE FROM relationships WHERE user_id = $2 AND other_id = $1 AND status <> 'blocked'")
        .bind(u.id)
        .bind(id)
        .execute(&st.db)
        .await?;
    rel_event(&st, u.id, id);
    Ok(Json(json!({ "status": "blocked" })))
}
