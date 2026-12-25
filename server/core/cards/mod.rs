//! VELOX Identity : carte de profil à enregistrer ou partager, avec un QR code pour s'ajouter en ami.
//!
//! Le lien public ne montre que ce que la personne a choisi, et jamais l'identifiant du compte.

use std::{
    net::SocketAddr,
    time::{Duration, Instant},
};

use axum::{
    extract::{ConnectInfo, Path, Query, State},
    http::{header, HeaderMap, HeaderName},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
    Json, Router,
};
use dashmap::DashMap;
use once_cell::sync::Lazy;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    notifications::notify,
    security::{self, crypto},
    state::AppState,
    users,
};

/// Durée d'un code « en personne ».
const LIVE_SECS: i64 = 300;
const LIVE_PREFIX: &str = "p-";
const SHOW: &[(&str, bool)] = &[("bio", true), ("badges", true), ("level", true), ("since", false), ("achievements", false), ("server", false), ("status", false)];

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me/cards", get(my_card))
        .route("/me/cards/{id}", patch(update_card))
        .route("/me/cards/{id}/rotate", post(rotate))
        .route("/me/cards/{id}/live", post(live_code))
        .route("/cards/{code}", get(public_card))
        .route("/cards/{code}/me", get(my_view))
        .route("/cards/{code}/add", post(add))
}

/// Code d'un lien de carte (`/c/<code>`), sans dire s'il existe.
pub fn is_code(c: &str) -> bool {
    let c = c.strip_prefix(LIVE_PREFIX).unwrap_or(c);
    (12..=40).contains(&c.len()) && c.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

#[derive(sqlx::FromRow)]
struct Card {
    id: i64,
    user_id: i64,
    profile_id: Option<i64>,
    code: String,
    number: String,
    enabled: bool,
    options: Value,
    expires_at: Option<chrono::DateTime<chrono::Utc>>,
    max_uses: Option<i32>,
    uses: i32,
    opens: i64,
}

impl Card {
    /// Le lien permet-il encore d'ajouter la personne ?
    fn open(&self) -> bool {
        self.expires_at.is_none_or(|t| t > chrono::Utc::now()) && self.max_uses.is_none_or(|m| self.uses < m)
    }
}

fn not_found() -> AppError {
    AppError::not_found("Cette carte n'existe pas ou n'est plus partagée")
}

// ------------------------------------------------------------------ Réglages

fn color(v: &Value) -> Option<String> {
    let s = v.as_str()?;
    (s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit())).then(|| s.to_lowercase())
}

fn pick<'a>(v: &Value, allowed: &[&'a str]) -> &'a str {
    v.as_str().and_then(|s| allowed.iter().find(|a| **a == s)).copied().unwrap_or(allowed[0])
}

/// Ne garde que les réglages connus : le reste n'est jamais enregistré ni renvoyé.
fn clean_options(v: &Value) -> Value {
    let mut colors = Map::new();
    for k in ["bg", "text", "accent"] {
        if let Some(c) = color(&v["colors"][k]) {
            colors.insert(k.into(), json!(c));
        }
    }
    let show: Map<String, Value> = SHOW.iter().map(|(k, d)| (k.to_string(), json!(v["show"][*k].as_bool().unwrap_or(*d)))).collect();
    let mut picked: Vec<&str> = Vec::new();
    for c in v["achievements"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        if let Some(a) = users::ACHIEVEMENTS.iter().find(|a| a.0 == c) {
            if picked.len() < 3 && !picked.contains(&a.0) {
                picked.push(a.0);
            }
        }
    }
    json!({
        "kind": pick(&v["kind"], &["member", "collection"]),
        "format": pick(&v["format"], &["horizontal", "vertical", "square"]),
        "colors": colors,
        "show": show,
        "achievements": picked,
        "server_id": v["server_id"].as_i64(),
        "css": v["css"].as_bool().unwrap_or(false),
    })
}

fn url_of(st: &AppState, code: &str) -> String {
    format!("{}/c/{code}", st.cfg.public_url.trim_end_matches('/'))
}

/// QR code sous forme de tracé SVG : `size` modules de côté (marge comprise).
fn qr(text: &str) -> ApiResult<Value> {
    let q = qrcodegen::QrCode::encode_text(text, qrcodegen::QrCodeEcc::Medium).map_err(|_| AppError::bad_request("QR code impossible"))?;
    let (n, mut path) = (q.size(), String::new());
    for y in 0..n {
        let mut x = 0;
        while x < n {
            let start = x;
            while x < n && q.get_module(x, y) {
                x += 1;
            }
            if x > start {
                path.push_str(&format!("M{} {}h{}v1h-{}z", start + 4, y + 4, x - start, x - start));
            }
            x += 1;
        }
    }
    Ok(json!({ "size": n + 8, "path": path }))
}

// ------------------------------------------------------------------ Contenu de la carte

/// Ce que la carte montre. Les informations masquées ne sont pas envoyées du tout.
async fn face(st: &AppState, c: &Card) -> ApiResult<Value> {
    let mut v: Value = sqlx::query_scalar(
        "SELECT jsonb_build_object(
            'username', u.username,
            'display_name', CASE WHEN p.id IS NULL THEN u.display_name ELSE p.display_name END,
            'avatar_url', CASE WHEN p.id IS NULL THEN u.avatar_url ELSE p.avatar_url END,
            'banner_url', CASE WHEN p.id IS NULL THEN u.banner_url ELSE p.banner_url END,
            'accent_color', CASE WHEN p.id IS NULL THEN u.accent_color ELSE p.accent_color END,
            'style', (CASE WHEN p.id IS NULL THEN u.profile_style ELSE p.profile_style END) - 'badge',
            'frame', CASE WHEN f.frame IN ('prisme','obsidienne','eclipse','cristal','nebuleuse') AND u.id <> 1 AND NOT coalesce(u.plus_until > now(), false) THEN 'none' ELSE f.frame END,
            'bio', left(CASE WHEN p.id IS NULL THEN u.bio ELSE p.bio END, 400),
            'level', u.level,
            'since', to_char(u.created_at, 'YYYY-MM'),
            'badges', jsonb_build_object('plus', coalesce(u.plus_until > now(), false), 'staff', u.staff_role, 'is_owner', u.id = 1),
            'status', CASE WHEN u.custom_status_expires_at IS NULL OR u.custom_status_expires_at > now() THEN u.custom_status_text END)
         FROM users u LEFT JOIN user_profiles p ON p.id = $2 AND p.user_id = u.id
         CROSS JOIN LATERAL (SELECT CASE WHEN p.id IS NULL THEN u.frame ELSE p.frame END AS frame) f
         WHERE u.id = $1 AND NOT u.is_bot AND coalesce(u.banned_until <= now(), true)",
    )
    .bind(c.user_id)
    .bind(c.profile_id)
    .fetch_optional(&st.db)
    .await?
    .ok_or_else(not_found)?;
    let o = clean_options(&c.options);
    let shown = |k: &str| o["show"][k].as_bool().unwrap_or(false);
    if let Some(m) = v.as_object_mut() {
        for k in ["bio", "badges", "level", "since", "status"] {
            if !shown(k) {
                m.remove(k);
            }
        }
    }
    if shown("achievements") {
        let codes: Vec<String> = serde_json::from_value(o["achievements"].clone()).unwrap_or_default();
        let owned: Vec<String> = sqlx::query_scalar("SELECT code FROM achievements WHERE user_id = $1 AND code = ANY($2)").bind(c.user_id).bind(&codes).fetch_all(&st.db).await?;
        v["achievements"] = codes
            .iter()
            .filter(|x| owned.contains(x))
            .filter_map(|x| users::ACHIEVEMENTS.iter().find(|a| a.0 == x.as_str()))
            .map(|a| json!({"code": a.0, "name": a.1, "description": a.2}))
            .collect();
    }
    if let (true, Some(sid)) = (shown("server"), o["server_id"].as_i64()) {
        // Seulement un serveur dont la personne est encore membre ; le lien n'existe que s'il est public (lien court).
        v["server"] = sqlx::query_scalar::<_, Value>(
            "SELECT jsonb_build_object('name', s.name, 'icon_url', s.icon_url, 'vanity', CASE WHEN s.boost_level >= 1 THEN s.vanity END)
             FROM servers s JOIN server_members m ON m.server_id = s.id AND m.user_id = $2 WHERE s.id = $1",
        )
        .bind(sid)
        .bind(c.user_id)
        .fetch_optional(&st.db)
        .await?
        .unwrap_or(Value::Null);
    }
    v["number"] = json!(c.number);
    v["design"] = json!({"kind": o["kind"], "format": o["format"], "colors": o["colors"]});
    Ok(v)
}

/// La carte vue par son propriétaire : contenu, réglages, lien et QR code.
async fn owner_view(st: &AppState, c: &Card) -> ApiResult<Json<Value>> {
    let url = url_of(st, &c.code);
    Ok(Json(json!({
        "id": c.id, "profile_id": c.profile_id, "code": c.code, "url": url, "qr": qr(&url)?, "enabled": c.enabled, "open": c.open(),
        "options": clean_options(&c.options), "expires_at": c.expires_at, "max_uses": c.max_uses, "uses": c.uses, "opens": c.opens, "card": face(st, c).await?,
    })))
}

async fn own(st: &AppState, user: i64, id: i64) -> ApiResult<Card> {
    sqlx::query_as("SELECT * FROM profile_cards WHERE id = $1 AND user_id = $2").bind(id).bind(user).fetch_optional(&st.db).await?.ok_or_else(|| AppError::not_found("Carte introuvable"))
}

#[derive(Deserialize)]
struct ProfileQ {
    profile: Option<i64>,
}

/// Carte d'un profil (par défaut, celui affiché en ce moment), créée à la première ouverture.
async fn my_card(State(st): State<AppState>, u: AuthUser, Query(q): Query<ProfileQ>) -> ApiResult<Json<Value>> {
    let profile: Option<i64> =
        sqlx::query_scalar("SELECT id FROM user_profiles WHERE user_id = $1 AND CASE WHEN $2::bigint IS NULL THEN active ELSE id = $2 END LIMIT 1").bind(u.id).bind(q.profile).fetch_optional(&st.db).await?;
    if q.profile.is_some() && profile.is_none() {
        return Err(AppError::not_found("Profil introuvable"));
    }
    for _ in 0..5 {
        let found: Option<Card> = sqlx::query_as("SELECT * FROM profile_cards WHERE user_id = $1 AND profile_id IS NOT DISTINCT FROM $2").bind(u.id).bind(profile).fetch_optional(&st.db).await?;
        if let Some(c) = found {
            return owner_view(&st, &c).await;
        }
        let n = crypto::random_code(8).to_uppercase();
        sqlx::query("INSERT INTO profile_cards (user_id, profile_id, code, number) SELECT id, $2, $3, $4 FROM users WHERE id = $1 AND NOT is_bot ON CONFLICT DO NOTHING")
            .bind(u.id)
            .bind(profile)
            .bind(crypto::random_code(16))
            .bind(format!("VX {} {}", &n[..4], &n[4..]))
            .execute(&st.db)
            .await?;
    }
    Err(AppError::forbidden("Ce compte ne peut pas avoir de carte"))
}

#[derive(Deserialize)]
struct UpdateCard {
    options: Option<Value>,
    enabled: Option<bool>,
    /// Durée du lien en jours à partir de maintenant ; 0 : illimitée.
    expires_days: Option<i32>,
    /// Nombre de demandes d'ami possibles ; 0 : illimité.
    max_uses: Option<i32>,
}

async fn update_card(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<UpdateCard>) -> ApiResult<Json<Value>> {
    let c = own(&st, u.id, id).await?;
    if r.expires_days.is_some_and(|d| !(0..=365).contains(&d)) || r.max_uses.is_some_and(|m| !(0..=1000).contains(&m)) {
        return Err(AppError::bad_request("Durée ou nombre de demandes invalide"));
    }
    let options = r.options.as_ref().map(clean_options).unwrap_or_else(|| clean_options(&c.options));
    let c: Card = sqlx::query_as(
        "UPDATE profile_cards SET options = $3, enabled = coalesce($4, enabled),
            expires_at = CASE WHEN $5::int IS NULL THEN expires_at WHEN $5 = 0 THEN NULL ELSE now() + make_interval(days => $5) END,
            uses = CASE WHEN $6::int IS NULL THEN uses ELSE 0 END,
            max_uses = CASE WHEN $6::int IS NULL THEN max_uses ELSE nullif($6, 0) END
         WHERE id = $1 AND user_id = $2 RETURNING *",
    )
    .bind(id)
    .bind(u.id)
    .bind(options)
    .bind(r.enabled)
    .bind(r.expires_days)
    .bind(r.max_uses)
    .fetch_one(&st.db)
    .await?;
    if !c.enabled {
        sqlx::query("DELETE FROM profile_card_live WHERE card_id = $1").bind(id).execute(&st.db).await?;
    }
    owner_view(&st, &c).await
}

/// Nouveau lien et nouveau QR code : les anciens, même sur des images déjà envoyées, ne marchent plus.
async fn rotate(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    own(&st, u.id, id).await?;
    sqlx::query("DELETE FROM profile_card_live WHERE card_id = $1").bind(id).execute(&st.db).await?;
    let c: Card = sqlx::query_as("UPDATE profile_cards SET code = $3, uses = 0, opens = 0 WHERE id = $1 AND user_id = $2 RETURNING *")
        .bind(id)
        .bind(u.id)
        .bind(crypto::random_code(16))
        .fetch_one(&st.db)
        .await?;
    owner_view(&st, &c).await
}

/// Code « en personne » : ajoute directement en ami la première personne qui le scanne.
async fn live_code(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let c = own(&st, u.id, id).await?;
    if !c.enabled {
        return Err(AppError::bad_request("Activez d'abord votre carte"));
    }
    let code = format!("{LIVE_PREFIX}{}", crypto::random_code(20));
    sqlx::query(
        "INSERT INTO profile_card_live (user_id, card_id, code_hash, expires_at) VALUES ($1,$2,$3, now() + make_interval(secs => $4))
         ON CONFLICT (user_id) DO UPDATE SET card_id = EXCLUDED.card_id, code_hash = EXCLUDED.code_hash, expires_at = EXCLUDED.expires_at",
    )
    .bind(u.id)
    .bind(id)
    .bind(crypto::sha256_hex(&code))
    .bind(LIVE_SECS as f64)
    .execute(&st.db)
    .await?;
    let url = url_of(&st, &code);
    Ok(Json(json!({"url": url, "qr": qr(&url)?, "expires_in": LIVE_SECS})))
}

// ------------------------------------------------------------------ Carte ouverte par une autre personne

/// Carte d'un lien et, pour un code « en personne », `true`.
async fn find(st: &AppState, code: &str) -> ApiResult<(Card, bool)> {
    if !is_code(code) {
        return Err(not_found());
    }
    let live = code.starts_with(LIVE_PREFIX);
    let c: Option<Card> = if live {
        sqlx::query_as("SELECT c.* FROM profile_cards c JOIN profile_card_live l ON l.card_id = c.id WHERE l.code_hash = $1 AND l.expires_at > now() AND c.enabled").bind(crypto::sha256_hex(code)).fetch_optional(&st.db).await?
    } else {
        sqlx::query_as("SELECT * FROM profile_cards WHERE code = $1 AND enabled").bind(code).fetch_optional(&st.db).await?
    };
    Ok((c.ok_or_else(not_found)?, live))
}

/// Dernière ouverture comptée par visiteur et par carte (en mémoire seulement, jamais enregistrée).
static SEEN: Lazy<DashMap<String, Instant>> = Lazy::new(DashMap::new);

fn first_view(key: String) -> bool {
    if SEEN.len() > 20_000 {
        SEEN.retain(|_, t| t.elapsed() < Duration::from_secs(3600));
        if SEEN.len() > 20_000 {
            return false;
        }
    }
    !SEEN.insert(key, Instant::now()).is_some_and(|t| t.elapsed() < Duration::from_secs(3600))
}

#[derive(Deserialize)]
struct ViewQ {
    /// Ouverture d'une vraie page (et non un aperçu dans un message).
    view: Option<u8>,
}

async fn public_card(State(st): State<AppState>, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap, Path(code): Path<String>, Query(q): Query<ViewQ>) -> ApiResult<Response> {
    let (c, live) = find(&st, &code).await?;
    let card = face(&st, &c).await?;
    if q.view == Some(1) && !live {
        let ip = security::client_ip(&st, &headers, Some(addr));
        if first_view(crypto::sha256_hex(format!("{ip}|{}", c.id))) {
            sqlx::query("UPDATE profile_cards SET opens = opens + 1 WHERE id = $1").bind(c.id).execute(&st.db).await?;
        }
    }
    let url = url_of(&st, &code);
    let body = Json(json!({"card": card, "url": url, "qr": qr(&url)?, "live": live, "open": live || c.open()}));
    Ok(([(header::CACHE_CONTROL, "no-store"), (HeaderName::from_static("x-robots-tag"), "noindex, nofollow")], body).into_response())
}

/// Lien entre la personne connectée et le propriétaire de la carte.
async fn my_view(State(st): State<AppState>, u: AuthUser, Path(code): Path<String>) -> ApiResult<Json<Value>> {
    let (c, _) = find(&st, &code).await?;
    let (rel, mutual): (Option<String>, i64) = sqlx::query_as(
        "SELECT (SELECT status FROM relationships WHERE user_id = $1 AND other_id = $2),
                (SELECT count(*) FROM server_members a JOIN server_members b ON b.server_id = a.server_id WHERE a.user_id = $1 AND b.user_id = $2)",
    )
    .bind(u.id)
    .bind(c.user_id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({"relationship": rel, "mutual_servers": mutual, "mine": c.user_id == u.id})))
}

async fn add(State(st): State<AppState>, u: AuthUser, Path(code): Path<String>) -> ApiResult<Json<Value>> {
    let (c, live) = find(&st, &code).await?;
    // Même filtre que l'affichage : compte suspendu ou robot.
    face(&st, &c).await?;
    if c.user_id == u.id {
        return Err(AppError::bad_request("C'est votre propre carte"));
    }
    users::check_can_request(&st, &u, c.user_id).await?;
    let rel: Option<String> = sqlx::query_scalar("SELECT status FROM relationships WHERE user_id = $1 AND other_id = $2").bind(u.id).bind(c.user_id).fetch_optional(&st.db).await?;
    if rel.as_deref() == Some("friend") {
        return Ok(Json(json!({"status": "friend"})));
    }
    if live {
        // Une seule personne peut l'utiliser, même si deux scannent en même temps.
        let used = sqlx::query("DELETE FROM profile_card_live WHERE code_hash = $1 AND expires_at > now()").bind(crypto::sha256_hex(&code)).execute(&st.db).await?;
        if used.rows_affected() == 0 {
            return Err(not_found());
        }
        users::make_friends(&st, u.id, c.user_id).await?;
        notify(&st, c.user_id, "friend_accepted", json!({"from": u.id, "username": u.username})).await;
        return Ok(Json(json!({"status": "friend"})));
    }
    if rel.as_deref() == Some("outgoing") {
        return Ok(Json(json!({"status": "outgoing"})));
    }
    let ok = sqlx::query("UPDATE profile_cards SET uses = uses + 1 WHERE id = $1 AND enabled AND code = $2 AND (expires_at IS NULL OR expires_at > now()) AND (max_uses IS NULL OR uses < max_uses)")
        .bind(c.id)
        .bind(&code)
        .execute(&st.db)
        .await?;
    if ok.rows_affected() == 0 {
        return Err(AppError::forbidden("Cette carte ne permet plus d'envoyer de demande d'ami"));
    }
    Ok(Json(json!({"status": users::request_friend(&st, &u, c.user_id).await?})))
}

/// Codes « en personne » expirés : effacés avec les autres tâches de fond.
pub async fn cleanup(st: &AppState) {
    let _ = sqlx::query("DELETE FROM profile_card_live WHERE expires_at < now()").execute(&st.db).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn options_are_filtered() {
        let o = clean_options(&json!({"kind": "<script>", "format": "vertical", "colors": {"bg": "url(x)", "text": "#FFF000", "x": "#000000"},
            "show": {"bio": false, "email": true}, "achievements": ["level_10", "level_10", "faux", "twofa", "days_100", "level_25"], "email": "a"}));
        assert_eq!((o["kind"].as_str(), o["format"].as_str()), (Some("member"), Some("vertical")));
        assert_eq!(o["colors"], json!({"text": "#fff000"}));
        assert_eq!(o["show"]["bio"], json!(false));
        assert!(o["show"]["email"].is_null() && o["email"].is_null());
        assert_eq!(o["achievements"], json!(["level_10", "twofa", "days_100"]));
    }

    #[test]
    fn codes_and_qr() {
        assert!(is_code("abcdefghjkmnpqrs") && is_code("p-abcdefghjkmnpqrs2345"));
        assert!(!is_code("court") && !is_code("ABCDEFGHJKMNPQRS") && !is_code("../../etc/passwd1") && !is_code("p-"));
        let q = qr("https://chat.velox-panel.org/c/abcdefghjkmnpqrs").unwrap();
        assert!(q["size"].as_i64().unwrap() > 29 && q["path"].as_str().unwrap().starts_with("M4 4h7"));
    }
}
