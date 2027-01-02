//! Intégrations d'un serveur :
//! - webhooks entrants : URL secrète par salon pour y poster (JSON générique ou GitHub) ;
//! - webhooks sortants : événements du serveur envoyés à une URL, signés HMAC-SHA256 ;
//! - flux RSS / Atom suivis dans un salon.
//!
//! Toute requête sortante (webhooks, RSS) passe par `safe_client` : HTTPS uniquement,
//! adresses internes refusées (et l'adresse vérifiée est celle utilisée : pas de
//! « DNS rebinding »), aucune redirection suivie, réponse limitée en taille.

use std::{
    net::{IpAddr, SocketAddr},
    time::{Duration, Instant},
};

use axum::{
    body::Bytes,
    extract::{ConnectInfo, Path, State},
    http::HeaderMap,
    routing::{get, patch, post},
    Json, Router,
};
use chrono::Utc;
use dashmap::DashMap;
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    messaging,
    security::{self, crypto},
    servers::{self, perm},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        // Entrant : sans authentification, le jeton de l'URL fait foi.
        .route("/webhooks/{id}/{token}", post(incoming))
        .route("/servers/{id}/webhooks", get(list_webhooks).post(create_webhook))
        .route("/servers/{id}/webhooks/{wid}", patch(update_webhook).delete(delete_webhook))
        .route("/servers/{id}/webhooks/{wid}/token", post(regenerate_token))
        .route("/servers/{id}/hooks", get(list_hooks).post(create_hook))
        .route("/servers/{id}/hooks/{hid}", patch(update_hook).delete(delete_hook))
        .route("/servers/{id}/hooks/{hid}/test", post(test_hook))
        .route("/servers/{id}/hooks/{hid}/deliveries", get(deliveries))
        .route("/servers/{id}/hooks/{hid}/deliveries/{did}/retry", post(resend))
        .route("/servers/{id}/hooks/{hid}/secret", post(regenerate_secret))
        .route("/servers/{id}/feeds", get(list_feeds).post(create_feed))
        .route("/servers/{id}/feeds/{fid}", axum::routing::delete(delete_feed))
}

const MAX_WEBHOOKS: i64 = 15;
const MAX_HOOKS: i64 = 10;
const MAX_FEEDS: i64 = 10;
/// Messages par minute et par webhook entrant.
const INCOMING_PER_MIN: u32 = 30;
/// Échecs consécutifs avant la désactivation d'un webhook sortant.
const MAX_FAILURES: i32 = 20;

/// Événements envoyés par les webhooks sortants.
pub const EVENTS: &[&str] = &["message_create", "member_join", "member_leave", "channel_create", "channel_delete", "boost_update", "server_flame"];

// ------------------------------------------------------------------ Requêtes sortantes sûres

/// Tests locaux uniquement : `WEBHOOK_ALLOW_PRIVATE=1` autorise http:// et les adresses internes.
fn allow_private() -> bool {
    std::env::var("WEBHOOK_ALLOW_PRIVATE").is_ok_and(|v| v == "1")
}

pub fn ip_is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => {
            let o = a.octets();
            !(a.is_private()
                || a.is_loopback()
                || a.is_link_local()
                || a.is_broadcast()
                || a.is_documentation()
                || a.is_unspecified()
                || a.is_multicast()
                || o[0] == 0
                || o[0] >= 240
                || (o[0] == 100 && (o[1] & 0xc0) == 64) // 100.64.0.0/10
                || (o[0] == 198 && (o[1] & 0xfe) == 18) // 198.18.0.0/15
                || (o[0] == 192 && o[1] == 0 && o[2] == 0))
        }
        IpAddr::V6(a) => {
            if let Some(v4) = a.to_ipv4_mapped() {
                return ip_is_public(IpAddr::V4(v4));
            }
            let s0 = a.segments()[0];
            !(a.is_loopback() || a.is_unspecified() || a.is_multicast() || (s0 & 0xfe00) == 0xfc00 || (s0 & 0xffc0) == 0xfe80 || s0 == 0x2001 && a.segments()[1] == 0xdb8)
        }
    }
}

/// Client HTTP lié à une adresse vérifiée pour cette URL.
pub async fn safe_client(raw: &str) -> Result<(reqwest::Client, url::Url), String> {
    let u = url::Url::parse(raw.trim()).map_err(|_| "URL invalide".to_string())?;
    let private_ok = allow_private();
    if u.scheme() != "https" && !(private_ok && u.scheme() == "http") {
        return Err("L'URL doit commencer par https://".into());
    }
    if !u.username().is_empty() || u.password().is_some() {
        return Err("L'URL ne doit pas contenir d'identifiants".into());
    }
    let host = u.host_str().ok_or("URL sans nom d'hôte")?.trim_start_matches('[').trim_end_matches(']').to_string();
    let port = u.port_or_known_default().ok_or("Port inconnu")?;
    // Seulement les ports web usuels : pas de connexion vers d'autres services d'une machine.
    if !private_ok && !matches!(port, 80 | 443 | 8080 | 8443) {
        return Err("Seuls les ports 443, 80, 8443 et 8080 sont autorisés".into());
    }
    let addrs: Vec<SocketAddr> = tokio::time::timeout(Duration::from_secs(5), tokio::net::lookup_host((host.as_str(), port)))
        .await
        .map_err(|_| "Nom de domaine introuvable".to_string())?
        .map_err(|_| "Nom de domaine introuvable".to_string())?
        .collect();
    let first = *addrs.first().ok_or("Nom de domaine introuvable")?;
    if !private_ok && addrs.iter().any(|a| !ip_is_public(a.ip())) {
        return Err("Adresse interne ou réservée refusée".into());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
        .connect_timeout(Duration::from_secs(5))
        .user_agent("Zouplin-Webhooks/1.0 (+https://chat.velox-panel.org/docs/webhooks.html)")
        .resolve(&host, first)
        .build()
        .map_err(|_| "Client HTTP indisponible".to_string())?;
    Ok((client, u))
}

pub(crate) async fn read_limited(mut res: reqwest::Response, max: usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "Lecture de la réponse impossible".to_string())? {
        out.extend_from_slice(&chunk);
        if out.len() > max {
            return Err("Réponse trop volumineuse".into());
        }
    }
    Ok(out)
}

fn hmac_hex(secret: &str, data: &str) -> String {
    use hmac::{Hmac, Mac};
    let mut mac = <Hmac<sha2::Sha256> as Mac>::new_from_slice(secret.as_bytes()).expect("clé HMAC");
    mac.update(data.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Salon pouvant recevoir des webhooks ou un flux : texte ou annonces, de ce serveur, hors ticket,
/// et où celui qui configure peut lui-même écrire (dérogations du salon comprises).
pub(crate) async fn check_channel(st: &AppState, server_id: i64, channel_id: i64, user_id: i64) -> ApiResult<()> {
    let ok: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM channels WHERE id = $1 AND server_id = $2 AND kind IN ('text','announcement') AND NOT is_ticket)",
    )
    .bind(channel_id)
    .bind(server_id)
    .fetch_one(&st.db)
    .await?;
    if !ok {
        return Err(AppError::bad_request("Salon invalide (salon texte ou d'annonces de ce serveur)"));
    }
    servers::require_channel_perm(st, server_id, channel_id, user_id, perm::SEND_MESSAGES).await?;
    Ok(())
}

fn clean_avatar(a: &Option<String>) -> ApiResult<Option<String>> {
    match a.as_deref().map(str::trim) {
        None => Ok(None),
        Some("") => Ok(Some(String::new())),
        Some(u) if crate::media::is_own(u) => Ok(Some(u.to_string())),
        Some(_) => Err(AppError::bad_request("L'avatar doit être une image envoyée sur Zouplin")),
    }
}

fn clean_name(n: &str) -> ApiResult<String> {
    let n: String = n.trim().chars().filter(|c| !c.is_control()).take(32).collect();
    if n.is_empty() {
        return Err(AppError::bad_request("Nom requis"));
    }
    if impersonates(&n) {
        return Err(AppError::bad_request("Ce nom est réservé : un webhook ne peut pas se faire passer pour Zouplin, le système ou l'équipe"));
    }
    Ok(n)
}

/// Noms qu'un webhook (ou un bot externe) ne peut pas prendre : il se ferait passer pour
/// Zouplin, le système, l'équipe ou le propriétaire de la plateforme.
/// `RESERVED_ANYWHERE` : refusés même collés à d'autres lettres ; `RESERVED_WORDS` : refusés
/// comme mot entier (« Admin bot » oui, « Badminton » non).
const RESERVED_ANYWHERE: &[&str] = &[
    "zouplin", "zoupiin", "velox", "feelsman", "systeme", "administrateur", "administrator", "proprietaire", "moderateur", "moderator", "moderation",
    "officiel", "official",
];
const RESERVED_WORDS: &[&str] = &["admin", "owner", "staff", "system", "support", "equipe", "team", "security", "securite", "mod", "modo"];

/// Minuscules, accents retirés, chiffres « leet » ramenés aux lettres (v3l0x → velox).
fn fold(c: char) -> Option<char> {
    match c {
        'à' | 'â' | 'ä' | 'á' | '4' | '@' => Some('a'),
        'é' | 'è' | 'ê' | 'ë' | '3' => Some('e'),
        'î' | 'ï' | 'í' | '1' | '!' | '|' => Some('i'),
        'ô' | 'ö' | 'ó' | '0' => Some('o'),
        'ù' | 'û' | 'ü' | 'ú' => Some('u'),
        '5' | '$' => Some('s'),
        '7' => Some('t'),
        'ç' => Some('c'),
        c if c.is_alphanumeric() => Some(c),
        _ => None,
    }
}

pub fn impersonates(name: &str) -> bool {
    let lower = name.to_lowercase();
    // Séparateurs et caractères invisibles ignorés : « v.e.l.o.x » → « velox ».
    let flat: String = lower.chars().filter_map(fold).collect();
    if RESERVED_ANYWHERE.iter().any(|r| flat.contains(r)) {
        return true;
    }
    lower
        .split(|c: char| c.is_whitespace() || matches!(c, '-' | '_' | '.' | ',' | ':' | '/' | '(' | ')' | '[' | ']' | '·'))
        .map(|w| w.chars().filter_map(fold).collect::<String>())
        .any(|w| RESERVED_WORDS.contains(&w.as_str()))
}

/// Un message de webhook ne peut pas imiter un jeton de bot ou de système (« [[giveaway:…]] »,
/// « [[mod:ban:…]] », « [[action:…]] ») : le début est neutralisé.
pub fn neutralize_tokens(text: &str) -> String {
    // U+FEFF compris : les navigateurs l'ignorent en début de texte, Rust non.
    let t = text.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{FEFF}');
    if t.starts_with("[[") {
        format!("[\u{200B}{}", &t[1..])
    } else {
        text.to_string()
    }
}

fn public_base(st: &AppState) -> String {
    st.cfg.public_url.trim_end_matches('/').to_string()
}

// ------------------------------------------------------------------ Webhooks entrants : gestion

async fn list_webhooks(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'channel_id', channel_id, 'name', name, 'avatar_url', avatar_url,
            'creator_id', creator_id, 'last_used_at', last_used_at, 'created_at', created_at) ORDER BY id), '[]') FROM webhooks WHERE server_id = $1",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct WebhookReq {
    channel_id: Option<i64>,
    name: Option<String>,
    avatar_url: Option<String>,
}

async fn create_webhook(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<WebhookReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let cid = r.channel_id.ok_or_else(|| AppError::bad_request("Salon requis"))?;
    check_channel(&st, id, cid, u.id).await?;
    let name = clean_name(r.name.as_deref().unwrap_or("Webhook"))?;
    let avatar = clean_avatar(&r.avatar_url)?.filter(|a| !a.is_empty());
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM webhooks WHERE server_id = $1").bind(id).fetch_one(&st.db).await?;
    if n >= MAX_WEBHOOKS {
        return Err(AppError::bad_request(format!("{MAX_WEBHOOKS} webhooks maximum par serveur")));
    }
    let token = crypto::random_token(32);
    let wid: i64 = sqlx::query_scalar(
        "INSERT INTO webhooks (server_id, channel_id, name, avatar_url, token_hash, creator_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    )
    .bind(id).bind(cid).bind(&name).bind(&avatar).bind(crypto::sha256_hex(&token)).bind(u.id)
    .fetch_one(&st.db).await?;
    servers::audit(&st, id, u.id, "webhook_create", "webhook", Some(wid), json!({"name": name, "channel_id": cid})).await;
    Ok(Json(json!({
        "id": wid, "channel_id": cid, "name": name, "avatar_url": avatar,
        "url": format!("{}/api/webhooks/{wid}/{token}", public_base(&st)),
    })))
}

async fn update_webhook(State(st): State<AppState>, u: AuthUser, Path((id, wid)): Path<(i64, i64)>, Json(r): Json<WebhookReq>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    if let Some(cid) = r.channel_id {
        // Contrôle seulement si le salon change (renommer un webhook ne demande pas d'écrire dans son salon).
        let current: Option<i64> = sqlx::query_scalar("SELECT channel_id FROM webhooks WHERE id = $1 AND server_id = $2").bind(wid).bind(id).fetch_optional(&st.db).await?;
        if current != Some(cid) {
            check_channel(&st, id, cid, u.id).await?;
        }
    }
    let name = r.name.as_deref().map(clean_name).transpose()?;
    let avatar = clean_avatar(&r.avatar_url)?;
    let v: Option<Value> = sqlx::query_scalar(
        "UPDATE webhooks SET channel_id = COALESCE($3, channel_id), name = COALESCE($4, name),
            avatar_url = CASE WHEN $5::text IS NULL THEN avatar_url ELSE NULLIF($5, '') END
         WHERE id = $1 AND server_id = $2
         RETURNING jsonb_build_object('id', id, 'channel_id', channel_id, 'name', name, 'avatar_url', avatar_url)",
    )
    .bind(wid).bind(id).bind(r.channel_id).bind(name).bind(avatar)
    .fetch_optional(&st.db).await?;
    let v = v.ok_or_else(|| AppError::not_found("Webhook introuvable"))?;
    servers::audit(&st, id, u.id, "webhook_update", "webhook", Some(wid), v.clone()).await;
    Ok(Json(v))
}

async fn delete_webhook(State(st): State<AppState>, u: AuthUser, Path((id, wid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    sqlx::query("DELETE FROM webhooks WHERE id = $1 AND server_id = $2").bind(wid).bind(id).execute(&st.db).await?;
    servers::audit(&st, id, u.id, "webhook_delete", "webhook", Some(wid), json!({})).await;
    Ok(Json(json!({ "ok": true })))
}

/// Nouveau jeton : l'ancienne URL cesse aussitôt de fonctionner.
async fn regenerate_token(State(st): State<AppState>, u: AuthUser, Path((id, wid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    // La nouvelle URL permet de publier : il faut pouvoir écrire soi-même dans ce salon.
    let channel: Option<i64> = sqlx::query_scalar("SELECT channel_id FROM webhooks WHERE id = $1 AND server_id = $2").bind(wid).bind(id).fetch_optional(&st.db).await?;
    check_channel(&st, id, channel.ok_or_else(|| AppError::not_found("Webhook introuvable"))?, u.id).await?;
    let token = crypto::random_token(32);
    let r = sqlx::query("UPDATE webhooks SET token_hash = $3 WHERE id = $1 AND server_id = $2")
        .bind(wid).bind(id).bind(crypto::sha256_hex(&token)).execute(&st.db).await?;
    if r.rows_affected() == 0 {
        return Err(AppError::not_found("Webhook introuvable"));
    }
    servers::audit(&st, id, u.id, "webhook_token", "webhook", Some(wid), json!({})).await;
    Ok(Json(json!({ "url": format!("{}/api/webhooks/{wid}/{token}", public_base(&st)) })))
}

// ------------------------------------------------------------------ Webhooks entrants : réception

static INCOMING_RATE: Lazy<DashMap<i64, (Instant, u32)>> = Lazy::new(DashMap::new);

static SERVER_RATE: Lazy<DashMap<i64, (Instant, u32)>> = Lazy::new(DashMap::new);

fn take_incoming_slot(wid: i64) -> bool {
    take_slot(&INCOMING_RATE, wid, INCOMING_PER_MIN)
}

/// Bot GitHub (`bots/github.rs`) : une limite par dépôt, et la limite commune du serveur.
pub(crate) fn take_repo_slot(rid: i64, max: u32) -> bool {
    static REPO_RATE: Lazy<DashMap<i64, (Instant, u32)>> = Lazy::new(DashMap::new);
    take_slot(&REPO_RATE, rid, max)
}

pub(crate) fn take_server_slot(sid: i64) -> bool {
    take_slot(&SERVER_RATE, sid, SERVER_INCOMING_PER_MIN)
}

fn take_slot(map: &DashMap<i64, (Instant, u32)>, key: i64, max: u32) -> bool {
    let mut e = map.entry(key).or_insert((Instant::now(), 0));
    if e.0.elapsed() > Duration::from_secs(60) {
        *e = (Instant::now(), 0);
    }
    e.1 += 1;
    e.1 <= max
}

fn trunc(s: &str, n: usize) -> String {
    let t: String = s.chars().take(n).collect();
    if s.chars().count() > n {
        format!("{t}…")
    } else {
        t
    }
}

fn first_line(s: &str) -> &str {
    s.lines().next().unwrap_or("")
}

/// Texte d'un message à partir d'une charge utile GitHub. `None` : événement ignoré.
pub fn github_text(ev: &str, v: &Value) -> Option<String> {
    let repo = v["repository"]["full_name"].as_str().unwrap_or("dépôt");
    let who = v["sender"]["login"].as_str().unwrap_or("quelqu'un");
    let s = |x: &Value| x.as_str().unwrap_or("").to_string();
    Some(match ev {
        "ping" => format!("Webhook GitHub connecté à **{repo}**."),
        "push" => {
            let branch = v["ref"].as_str().unwrap_or("").trim_start_matches("refs/heads/").to_string();
            let commits = v["commits"].as_array().cloned().unwrap_or_default();
            if commits.is_empty() {
                return None;
            }
            let pusher = v["pusher"]["name"].as_str().unwrap_or(who);
            let mut t = format!(
                "**{pusher}** a poussé {} commit{} sur `{branch}` de **{repo}**",
                commits.len(),
                if commits.len() > 1 { "s" } else { "" }
            );
            for c in commits.iter().take(5) {
                let id = s(&c["id"]);
                t.push_str(&format!("\n- `{}` {} ({})", id.chars().take(7).collect::<String>(), trunc(first_line(&s(&c["message"])), 80), s(&c["author"]["name"])));
            }
            if commits.len() > 5 {
                t.push_str(&format!("\n- … et {} de plus", commits.len() - 5));
            }
            if let Some(u) = v["compare"].as_str() {
                t.push_str(&format!("\n{u}"));
            }
            t
        }
        "pull_request" => {
            let pr = &v["pull_request"];
            let verb = match v["action"].as_str()? {
                "opened" => "a ouvert",
                "reopened" => "a rouvert",
                "closed" if pr["merged"].as_bool() == Some(true) => "a fusionné",
                "closed" => "a fermé",
                "ready_for_review" => "demande une relecture de",
                _ => return None,
            };
            format!("**{who}** {verb} la pull request #{} « {} » sur **{repo}**\n{}", pr["number"], trunc(&s(&pr["title"]), 120), s(&pr["html_url"]))
        }
        "issues" => {
            let is = &v["issue"];
            let verb = match v["action"].as_str()? {
                "opened" => "a ouvert",
                "closed" => "a fermé",
                "reopened" => "a rouvert",
                _ => return None,
            };
            format!("**{who}** {verb} le ticket #{} « {} » sur **{repo}**\n{}", is["number"], trunc(&s(&is["title"]), 120), s(&is["html_url"]))
        }
        "issue_comment" => {
            if v["action"].as_str()? != "created" {
                return None;
            }
            format!(
                "**{who}** a commenté #{} « {} » sur **{repo}** :\n> {}\n{}",
                v["issue"]["number"],
                trunc(&s(&v["issue"]["title"]), 100),
                trunc(first_line(&s(&v["comment"]["body"])), 200),
                s(&v["comment"]["html_url"])
            )
        }
        "release" => {
            if v["action"].as_str()? != "published" {
                return None;
            }
            let r = &v["release"];
            let name = r["name"].as_str().filter(|n| !n.is_empty()).unwrap_or(r["tag_name"].as_str().unwrap_or(""));
            format!("Nouvelle version **{name}** de **{repo}** publiée par **{who}**\n{}", s(&r["html_url"]))
        }
        "star" | "watch" => {
            if !matches!(v["action"].as_str(), Some("created" | "started")) {
                return None;
            }
            format!("**{who}** a ajouté une étoile à **{repo}** ({} au total)", v["repository"]["stargazers_count"])
        }
        "fork" => format!("**{who}** a créé une copie (fork) de **{repo}** : {}", s(&v["forkee"]["html_url"])),
        "create" => format!("**{who}** a créé {} `{}` sur **{repo}**", if v["ref_type"] == "tag" { "l'étiquette" } else { "la branche" }, s(&v["ref"])),
        "delete" => format!("**{who}** a supprimé {} `{}` sur **{repo}**", if v["ref_type"] == "tag" { "l'étiquette" } else { "la branche" }, s(&v["ref"])),
        "workflow_run" => {
            if v["action"].as_str()? != "completed" {
                return None;
            }
            let w = &v["workflow_run"];
            let result = match w["conclusion"].as_str().unwrap_or("") {
                "success" => "réussi",
                "failure" => "échoué",
                "cancelled" => "annulé",
                other => other,
            };
            format!("Workflow **{}** sur `{}` de **{repo}** : {result}\n{}", s(&w["name"]), s(&w["head_branch"]), s(&w["html_url"]))
        }
        _ => format!("Événement GitHub `{}` sur **{repo}**", trunc(ev, 40)),
    })
}

/// Texte d'un message à partir d'une charge utile JSON générique :
/// `content` (ou `text`), et jusqu'à 5 `embeds` `{title, description, url}`.
pub fn generic_text(v: &Value) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(c) = v["content"].as_str().or(v["text"].as_str()) {
        if !c.trim().is_empty() {
            parts.push(c.trim().to_string());
        }
    }
    for e in v["embeds"].as_array().map(|a| a.iter().take(5).collect::<Vec<_>>()).unwrap_or_default() {
        let mut t = Vec::new();
        if let Some(x) = e["title"].as_str().filter(|x| !x.trim().is_empty()) {
            t.push(format!("**{}**", trunc(x.trim(), 200)));
        }
        if let Some(x) = e["description"].as_str().filter(|x| !x.trim().is_empty()) {
            t.push(trunc(x.trim(), 1500));
        }
        if let Some(x) = e["url"].as_str().filter(|x| x.starts_with("https://") || x.starts_with("http://")) {
            t.push(x.to_string());
        }
        if !t.is_empty() {
            parts.push(t.join("\n"));
        }
    }
    parts.join("\n\n")
}

/// Essais de jetons faux tolérés par adresse IP avant blocage (15 min).
const BAD_TOKEN_MAX: u32 = 20;
/// Messages par minute pour l'ensemble des webhooks d'un même serveur.
const SERVER_INCOMING_PER_MIN: u32 = 120;

async fn incoming(
    State(st): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path((wid, token)): Path<(i64, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<Json<Value>> {
    let ip = security::client_ip(&st, &headers, Some(addr));
    let key = format!("webhook:{ip}");
    if let Some(secs) = st.login_guard.locked(&key) {
        return Err(AppError::too_many(format!("Trop de jetons de webhook invalides depuis cette adresse : réessayez dans {} min", secs.div_ceil(60))));
    }
    let row: Option<(i64, i64, String, Option<String>, String)> =
        sqlx::query_as("SELECT server_id, channel_id, name, avatar_url, token_hash FROM webhooks WHERE id = $1")
            .bind(wid)
            .fetch_optional(&st.db)
            .await?;
    let Some((sid, channel_id, name, avatar, hash)) = row.filter(|r| same(&r.4, &crypto::sha256_hex(&token))) else {
        if st.login_guard.fail_n(&key, BAD_TOKEN_MAX) {
            security::log_event(&st.db, "webhook_token_bruteforce", None, &ip, json!({ "webhook_id": wid }));
        }
        return Err(AppError::not_found("Webhook inconnu ou jeton invalide"));
    };
    if !take_incoming_slot(wid) {
        return Err(AppError::too_many(format!("{INCOMING_PER_MIN} messages par minute maximum pour ce webhook")));
    }
    if !take_server_slot(sid) {
        return Err(AppError::too_many(format!("{SERVER_INCOMING_PER_MIN} messages par minute maximum pour l'ensemble des webhooks du serveur")));
    }
    let _ = hash;
    let v: Value = serde_json::from_slice(&body).map_err(|_| AppError::bad_request("Corps JSON attendu (Content-Type: application/json)"))?;
    let gh = headers.get("x-github-event").and_then(|h| h.to_str().ok()).map(str::to_string);
    let (text, display, av) = match &gh {
        Some(ev) => match github_text(ev, &v) {
            Some(t) => (t, name.clone(), avatar.clone()),
            None => return Ok(Json(json!({ "ok": true, "ignored": true }))),
        },
        None => {
            // Nom d'affichage choisi par l'envoi : jamais un nom réservé (Zouplin, système, équipe…).
            let display = v["username"].as_str().map(|n| n.trim().chars().filter(|c| !c.is_control()).take(32).collect::<String>()).filter(|n| !n.is_empty() && !impersonates(n)).unwrap_or(name.clone());
            let av = v["avatar_url"].as_str().filter(|a| crate::media::is_own(a)).map(str::to_string).or(avatar.clone());
            (generic_text(&v), display, av)
        }
    };
    if text.trim().is_empty() {
        return Err(AppError::bad_request("Message vide : renseignez « content » ou « embeds »"));
    }
    let text = neutralize_tokens(&trunc(&text, 4000));
    let mid = messaging::post_webhook_message(&st, channel_id, &text, json!({"id": wid, "name": display, "avatar_url": av, "source": if gh.is_some() { "github" } else { "webhook" }})).await?;
    let _ = sqlx::query("UPDATE webhooks SET last_used_at = now() WHERE id = $1").bind(wid).execute(&st.db).await;
    Ok(Json(json!({ "ok": true, "message_id": mid })))
}

// ------------------------------------------------------------------ Webhooks sortants

fn clean_events(list: &[String]) -> ApiResult<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for e in list {
        if !EVENTS.contains(&e.as_str()) {
            return Err(AppError::bad_request(format!("Événement inconnu : {e}")));
        }
        if !out.contains(e) {
            out.push(e.clone());
        }
    }
    if out.is_empty() {
        return Err(AppError::bad_request("Choisissez au moins un événement"));
    }
    Ok(out)
}

async fn list_hooks(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'url', url, 'events', events, 'enabled', enabled, 'last_status', last_status,
            'last_error', last_error, 'last_at', last_at, 'failures', failures, 'created_at', created_at) ORDER BY id), '[]')
         FROM server_hooks WHERE server_id = $1",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(json!({ "hooks": v, "events": EVENTS })))
}

#[derive(Deserialize)]
struct HookReq {
    url: Option<String>,
    events: Option<Vec<String>>,
    enabled: Option<bool>,
}

async fn create_hook(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<HookReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let url = r.url.unwrap_or_default().trim().to_string();
    if url.len() > 500 {
        return Err(AppError::bad_request("URL trop longue"));
    }
    safe_client(&url).await.map_err(AppError::bad_request)?;
    let events = clean_events(&r.events.unwrap_or_else(|| EVENTS.iter().map(|e| e.to_string()).collect()))?;
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM server_hooks WHERE server_id = $1").bind(id).fetch_one(&st.db).await?;
    if n >= MAX_HOOKS {
        return Err(AppError::bad_request(format!("{MAX_HOOKS} webhooks sortants maximum par serveur")));
    }
    let secret = format!("whsec_{}", crypto::random_token(24));
    let hid: i64 = sqlx::query_scalar("INSERT INTO server_hooks (server_id, url, secret, events, creator_id) VALUES ($1,$2,$3,$4,$5) RETURNING id")
        .bind(id).bind(&url).bind(&secret).bind(&events).bind(u.id).fetch_one(&st.db).await?;
    servers::audit(&st, id, u.id, "hook_create", "hook", Some(hid), json!({"url": url, "events": events})).await;
    Ok(Json(json!({ "id": hid, "url": url, "events": events, "enabled": true, "secret": secret })))
}

async fn update_hook(State(st): State<AppState>, u: AuthUser, Path((id, hid)): Path<(i64, i64)>, Json(r): Json<HookReq>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    if let Some(url) = &r.url {
        if url.len() > 500 {
            return Err(AppError::bad_request("URL trop longue"));
        }
        safe_client(url).await.map_err(AppError::bad_request)?;
    }
    let events = r.events.as_deref().map(clean_events).transpose()?;
    let v: Option<Value> = sqlx::query_scalar(
        "UPDATE server_hooks SET url = COALESCE($3, url), events = COALESCE($4, events), enabled = COALESCE($5, enabled),
            failures = CASE WHEN $5 THEN 0 ELSE failures END,
            creator_id = CASE WHEN $5 OR $3::text IS NOT NULL THEN $6 ELSE creator_id END
         WHERE id = $1 AND server_id = $2 RETURNING jsonb_build_object('id', id, 'url', url, 'events', events, 'enabled', enabled)",
    )
    .bind(hid).bind(id).bind(r.url.map(|u| u.trim().to_string())).bind(events).bind(r.enabled).bind(u.id)
    .fetch_optional(&st.db).await?;
    let v = v.ok_or_else(|| AppError::not_found("Webhook introuvable"))?;
    servers::audit(&st, id, u.id, "hook_update", "hook", Some(hid), v.clone()).await;
    Ok(Json(v))
}

async fn delete_hook(State(st): State<AppState>, u: AuthUser, Path((id, hid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    sqlx::query("DELETE FROM server_hooks WHERE id = $1 AND server_id = $2").bind(hid).bind(id).execute(&st.db).await?;
    servers::audit(&st, id, u.id, "hook_delete", "hook", Some(hid), json!({})).await;
    Ok(Json(json!({ "ok": true })))
}

async fn regenerate_secret(State(st): State<AppState>, u: AuthUser, Path((id, hid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let secret = format!("whsec_{}", crypto::random_token(24));
    let r = sqlx::query("UPDATE server_hooks SET secret = $3 WHERE id = $1 AND server_id = $2").bind(hid).bind(id).bind(&secret).execute(&st.db).await?;
    if r.rows_affected() == 0 {
        return Err(AppError::not_found("Webhook introuvable"));
    }
    servers::audit(&st, id, u.id, "hook_secret", "hook", Some(hid), json!({})).await;
    Ok(Json(json!({ "secret": secret })))
}

async fn test_hook(State(st): State<AppState>, u: AuthUser, Path((id, hid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let (url, secret): (String, String) = sqlx::query_as("SELECT url, secret FROM server_hooks WHERE id = $1 AND server_id = $2")
        .bind(hid)
        .bind(id)
        .fetch_optional(&st.db)
        .await?
        .ok_or_else(|| AppError::not_found("Webhook introuvable"))?;
    let res = deliver(&st, hid, &url, &secret, id, "ping", json!({"message": "Test du webhook Zouplin", "by": u.id}), None).await;
    Ok(Json(match res {
        Ok(status) => json!({ "ok": (200..300).contains(&status), "status": status }),
        Err(e) => json!({ "ok": false, "error": e }),
    }))
}

/// Corps signé : en-tête `X-Velox-Signature: sha256=<hex>` = HMAC-SHA256(secret, "<timestamp>.<corps>").
pub fn sign(secret: &str, timestamp: i64, body: &str) -> String {
    format!("sha256={}", hmac_hex(secret, &format!("{timestamp}.{body}")))
}

async fn deliver(st: &AppState, hook_id: i64, url: &str, secret: &str, server_id: i64, ev: &str, data: Value, again: Option<i64>) -> Result<u16, String> {
    // Journal : une ligne par envoi, complétée à chaque essai. Jamais le contenu, l'adresse ou la clé.
    let row: Option<(i64, i32)> = match again {
        Some(d) => sqlx::query_as("UPDATE hook_deliveries SET tries = tries || now(), next_at = NULL WHERE id = $1 RETURNING id, cardinality(tries)").bind(d).fetch_optional(&st.db).await.ok().flatten(),
        None => sqlx::query_as("INSERT INTO hook_deliveries (hook_id, event, tries) VALUES ($1, $2, ARRAY[now()]) RETURNING id, cardinality(tries)").bind(hook_id).bind(ev).fetch_optional(&st.db).await.ok().flatten(),
    };
    let (did, tries) = row.unwrap_or((0, 1));
    let started = Instant::now();
    let ts = Utc::now().timestamp();
    let body = json!({ "event": ev, "server_id": server_id, "timestamp": ts, "data": data }).to_string();
    let result = async {
        let (client, u) = safe_client(url).await?;
        let res = client
            .post(u)
            .header("content-type", "application/json")
            .header("x-velox-event", ev)
            .header("x-velox-delivery", did.to_string())
            .header("x-velox-timestamp", ts.to_string())
            .header("x-velox-signature", sign(secret, ts, &body))
            .body(body.clone())
            .send()
            .await
            .map_err(|e| if e.is_timeout() { "Délai dépassé (10 s)".to_string() } else { "Connexion impossible".to_string() })?;
        Ok::<u16, String>(res.status().as_u16())
    }
    .await;
    let (status, err, ok) = match &result {
        Ok(s) => (Some(*s as i32), if (200..300).contains(s) { None } else { Some(format!("Réponse HTTP {s}")) }, (200..300).contains(s)),
        Err(e) => (None, Some(e.clone()), false),
    };
    // Nouvel essai après 1, 3, 6 puis 15 minutes. Le corps attend en mémoire, une heure au plus.
    let wait = [1, 3, 6, 15].get(tries as usize - 1).copied().filter(|_| !ok && ev != "ping" && did > 0 && keep(did, ev, server_id, &data));
    if wait.is_none() && ok {
        BODIES.remove(&did);
    }
    let _ = sqlx::query("UPDATE hook_deliveries SET status = $2, error = $3, ms = $4, next_at = now() + make_interval(mins => $5) WHERE id = $1")
        .bind(did)
        .bind(status)
        .bind(&err)
        .bind(started.elapsed().as_millis().min(60_000) as i32)
        .bind(wait)
        .execute(&st.db)
        .await;
    // Les nouveaux essais d'un même envoi ne comptent pas dans les échecs qui coupent le webhook.
    let first = again.is_none();
    let _ = sqlx::query(
        "UPDATE server_hooks SET last_status = $2, last_error = $3, last_at = now(),
            failures = CASE WHEN $4 THEN 0 WHEN $6 THEN failures + 1 ELSE failures END,
            enabled = CASE WHEN NOT $4 AND $6 AND failures + 1 >= $5 THEN FALSE ELSE enabled END
         WHERE id = $1",
    )
    .bind(hook_id).bind(status).bind(err).bind(ok).bind(MAX_FAILURES).bind(first)
    .execute(&st.db).await;
    result
}

struct Kept {
    at: Instant,
    ev: String,
    sid: i64,
    data: Value,
}

/// Contenus des envois ratés, seulement en mémoire.
static BODIES: Lazy<DashMap<i64, Kept>> = Lazy::new(DashMap::new);

fn keep(did: i64, ev: &str, sid: i64, data: &Value) -> bool {
    if BODIES.contains_key(&did) {
        return true;
    }
    if BODIES.len() >= 1000 || data.to_string().len() > 64 * 1024 {
        return false;
    }
    BODIES.insert(did, Kept { at: Instant::now(), ev: ev.into(), sid, data: data.clone() });
    true
}

/// Renvoie un envoi raté, si le webhook est toujours actif et que son créateur gère toujours le serveur.
async fn again(st: &AppState, did: i64) -> Result<u16, String> {
    let Some((ev, sid, data)) = BODIES.get(&did).map(|k| (k.ev.clone(), k.sid, k.data.clone())) else {
        let _ = sqlx::query("UPDATE hook_deliveries SET next_at = NULL WHERE id = $1").bind(did).execute(&st.db).await;
        return Err("Le contenu de cet envoi n'est plus en mémoire (une heure au maximum)".into());
    };
    let hook: Option<(i64, String, String, Option<i64>)> =
        sqlx::query_as("SELECT h.id, h.url, h.secret, h.creator_id FROM server_hooks h JOIN hook_deliveries d ON d.hook_id = h.id WHERE d.id = $1 AND h.enabled AND h.server_id = $2").bind(did).bind(sid).fetch_optional(&st.db).await.ok().flatten();
    let mut ok = false;
    if let Some((_, _, _, Some(c))) = &hook {
        ok = servers::member_perms(st, sid, *c).await.ok().flatten().is_some_and(|p| p & perm::MANAGE_SERVER != 0);
    }
    match hook {
        Some((hid, url, secret, _)) if ok => deliver(st, hid, &url, &secret, sid, &ev, data, Some(did)).await,
        _ => {
            let _ = sqlx::query("UPDATE hook_deliveries SET next_at = NULL WHERE id = $1").bind(did).execute(&st.db).await;
            Err("Ce webhook est désactivé".into())
        }
    }
}

/// Nouveaux essais arrivés à l'heure, et ménage du journal (chaque minute).
pub async fn retry_due(st: &AppState) {
    BODIES.retain(|_, k| k.at.elapsed() < Duration::from_secs(3600));
    let _ = sqlx::query("DELETE FROM hook_deliveries WHERE created_at < now() - interval '7 days'").execute(&st.db).await;
    let due: Vec<i64> = sqlx::query_scalar("SELECT id FROM hook_deliveries WHERE next_at <= now() ORDER BY next_at LIMIT 50").fetch_all(&st.db).await.unwrap_or_default();
    if !due.is_empty() {
        let st = st.clone();
        // Adresse lente : les autres tâches de la minute n'attendent pas.
        tokio::spawn(async move {
            for d in due {
                let _ = again(&st, d).await;
            }
        });
    }
}

async fn deliveries(State(st): State<AppState>, u: AuthUser, Path((id, hid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let rows: Vec<(i64, Value)> = sqlx::query_as(
        "SELECT d.id, jsonb_build_object('id', d.id, 'event', d.event, 'status', d.status, 'error', d.error, 'ms', d.ms, 'tries', to_jsonb(d.tries), 'next_at', d.next_at, 'at', d.created_at)
           FROM hook_deliveries d JOIN server_hooks h ON h.id = d.hook_id WHERE h.id = $1 AND h.server_id = $2 ORDER BY d.id DESC LIMIT 200",
    )
    .bind(hid)
    .bind(id)
    .fetch_all(&st.db)
    .await?;
    let list: Vec<Value> = rows
        .into_iter()
        .map(|(d, mut v)| {
            v["can_retry"] = json!(BODIES.contains_key(&d));
            v
        })
        .collect();
    Ok(Json(Value::Array(list)))
}

async fn resend(State(st): State<AppState>, u: AuthUser, Path((id, hid, did)): Path<(i64, i64, i64)>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    let ok: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM hook_deliveries d JOIN server_hooks h ON h.id = d.hook_id WHERE d.id = $1 AND h.id = $2 AND h.server_id = $3)").bind(did).bind(hid).bind(id).fetch_one(&st.db).await?;
    if !ok {
        return Err(AppError::not_found("Envoi introuvable"));
    }
    Ok(Json(match again(&st, did).await {
        Ok(status) => json!({ "ok": (200..300).contains(&status), "status": status }),
        Err(e) => json!({ "ok": false, "error": e }),
    }))
}

/// Envoie un événement du serveur à ses webhooks sortants abonnés (en tâche de fond).
pub fn dispatch(st: &AppState, server_id: i64, ev: &'static str, data: Value) {
    let st = st.clone();
    tokio::spawn(async move {
        let hooks: Vec<(i64, String, String, Option<i64>)> = sqlx::query_as(
            "SELECT id, url, secret, creator_id FROM server_hooks WHERE server_id = $1 AND enabled AND $2 = ANY(events)",
        )
        .bind(server_id)
        .bind(ev)
        .fetch_all(&st.db)
        .await
        .unwrap_or_default();
        for (hid, url, secret, creator) in hooks {
            // Le créateur a quitté le serveur ou perdu « Gérer le serveur » : son adresse ne reçoit plus
            // rien. Un responsable peut réactiver le webhook, qui passe alors à son nom.
            let still = match creator {
                Some(c) => match servers::member_perms(&st, server_id, c).await {
                    Ok(p) => p.is_some_and(|p| p & perm::MANAGE_SERVER != 0),
                    Err(_) => continue,
                },
                None => false,
            };
            if !still {
                let _ = sqlx::query("UPDATE server_hooks SET enabled = FALSE, last_error = $2 WHERE id = $1")
                    .bind(hid)
                    .bind("Désactivé : son créateur ne gère plus ce serveur")
                    .execute(&st.db)
                    .await;
                continue;
            }
            let _ = deliver(&st, hid, &url, &secret, server_id, ev, data.clone(), None).await;
        }
    });
}

// ------------------------------------------------------------------ Flux RSS / Atom

#[derive(Debug, PartialEq)]
pub struct FeedItem {
    pub id: String,
    pub title: String,
    pub link: String,
}

static RE_ITEM: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?is)<(?:item|entry)\b[^>]*>(.*?)</(?:item|entry)>").unwrap());
static RE_TITLE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?is)<title\b[^>]*>(.*?)</title>").unwrap());
static RE_LINK_TEXT: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?is)<link\b[^>]*>([^<]+)</link>").unwrap());
static RE_LINK_HREF: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?is)<link\b([^>]*?)href\s*=\s*["']([^"']+)["']([^>]*)>"#).unwrap());
static RE_GUID: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?is)<(?:guid|id)\b[^>]*>(.*?)</(?:guid|id)>").unwrap());
static RE_TAGS: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)<[^>]*>").unwrap());
static RE_NUM_ENT: Lazy<Regex> = Lazy::new(|| Regex::new(r"&#(x?)([0-9a-fA-F]{1,6});").unwrap());

fn clean_xml_text(s: &str) -> String {
    let s = s.trim();
    let s = s.strip_prefix("<![CDATA[").and_then(|x| x.strip_suffix("]]>")).unwrap_or(s);
    let s = RE_TAGS.replace_all(s, "");
    let s = RE_NUM_ENT.replace_all(&s, |c: &regex::Captures| {
        let n = if &c[1] == "x" { u32::from_str_radix(&c[2], 16).ok() } else { c[2].parse().ok() };
        n.and_then(char::from_u32).map(|ch| ch.to_string()).unwrap_or_default()
    });
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&nbsp;", " ").replace("&amp;", "&")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Titre du flux et éléments (du plus récent au plus ancien, ordre du document).
pub fn parse_feed(xml: &str) -> Option<(String, Vec<FeedItem>)> {
    if !(xml.contains("<rss") || xml.contains("<feed") || xml.contains("<rdf:RDF")) {
        return None;
    }
    let head_end = RE_ITEM.find(xml).map(|m| m.start()).unwrap_or(xml.len());
    let title = RE_TITLE.captures(&xml[..head_end]).map(|c| clean_xml_text(&c[1])).unwrap_or_default();
    let mut items = Vec::new();
    for c in RE_ITEM.captures_iter(xml).take(50) {
        let body = &c[1];
        let t = RE_TITLE.captures(body).map(|c| clean_xml_text(&c[1])).unwrap_or_default();
        // Atom : <link rel="alternate" href="…"/> (ou sans rel) ; RSS : <link>…</link>.
        let link = RE_LINK_HREF
            .captures_iter(body)
            .find(|c| {
                let attrs = format!("{} {}", &c[1], &c[3]).to_lowercase();
                !attrs.contains("rel=") || attrs.contains("alternate")
            })
            .map(|c| clean_xml_text(&c[2]))
            .or_else(|| RE_LINK_TEXT.captures(body).map(|c| clean_xml_text(&c[1])))
            .filter(|l| l.starts_with("https://") || l.starts_with("http://"))
            .unwrap_or_default();
        let id = RE_GUID.captures(body).map(|c| clean_xml_text(&c[1])).filter(|g| !g.is_empty()).unwrap_or_else(|| if link.is_empty() { t.clone() } else { link.clone() });
        if id.is_empty() {
            continue;
        }
        items.push(FeedItem { id: id.chars().take(300).collect(), title: t.chars().take(200).collect(), link });
    }
    Some((title, items))
}

async fn fetch_feed(url: &str) -> Result<(String, Vec<FeedItem>), String> {
    let (client, u) = safe_client(url).await?;
    let res = client
        .get(u)
        .header("accept", "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9")
        .send()
        .await
        .map_err(|_| "Flux injoignable".to_string())?;
    if !res.status().is_success() {
        return Err(format!("Réponse HTTP {}", res.status().as_u16()));
    }
    let bytes = read_limited(res, 2 * 1024 * 1024).await?;
    let xml = String::from_utf8_lossy(&bytes);
    parse_feed(&xml).ok_or_else(|| "Ce n'est pas un flux RSS ou Atom".to_string())
}

fn item_text(it: &FeedItem) -> String {
    match (it.title.is_empty(), it.link.is_empty()) {
        (false, false) => format!("**{}**\n{}", it.title, it.link),
        (false, true) => format!("**{}**", it.title),
        _ => it.link.clone(),
    }
}

fn feed_hook(fid: i64, title: &str) -> Value {
    let name: String = title.chars().filter(|c| !c.is_control()).take(32).collect();
    let name = if name.trim().is_empty() || impersonates(&name) { "Flux RSS".to_string() } else { name };
    json!({ "id": -fid, "name": name, "avatar_url": null, "source": "rss" })
}

async fn list_feeds(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'channel_id', channel_id, 'url', url, 'title', title,
            'last_checked_at', last_checked_at, 'last_error', last_error, 'created_at', created_at) ORDER BY id), '[]')
         FROM rss_feeds WHERE server_id = $1",
    )
    .bind(id)
    .fetch_one(&st.db)
    .await?;
    Ok(Json(v))
}

#[derive(Deserialize)]
struct FeedReq {
    channel_id: i64,
    url: String,
}

async fn create_feed(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<FeedReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    check_channel(&st, id, r.channel_id, u.id).await?;
    let url = r.url.trim().to_string();
    if url.len() > 500 {
        return Err(AppError::bad_request("URL trop longue"));
    }
    let (n,): (i64,) = sqlx::query_as("SELECT count(*) FROM rss_feeds WHERE server_id = $1").bind(id).fetch_one(&st.db).await?;
    if n >= MAX_FEEDS {
        return Err(AppError::bad_request(format!("{MAX_FEEDS} flux maximum par serveur")));
    }
    let (title, items) = fetch_feed(&url).await.map_err(AppError::bad_request)?;
    let seen: Vec<String> = items.iter().map(|i| i.id.clone()).collect();
    let fid: i64 = sqlx::query_scalar(
        "INSERT INTO rss_feeds (server_id, channel_id, url, title, seen, last_checked_at, creator_id) VALUES ($1,$2,$3,$4,$5,now(),$6) RETURNING id",
    )
    .bind(id).bind(r.channel_id).bind(&url).bind(&title).bind(&seen).bind(u.id)
    .fetch_one(&st.db).await?;
    servers::audit(&st, id, u.id, "feed_create", "feed", Some(fid), json!({"url": url, "channel_id": r.channel_id})).await;
    // Le plus récent est publié tout de suite pour confirmer ; les suivants arriveront au fil de l'eau.
    if let Some(first) = items.first() {
        let _ = messaging::post_webhook_message(&st, r.channel_id, &item_text(first), feed_hook(fid, &title)).await;
    }
    Ok(Json(json!({ "id": fid, "channel_id": r.channel_id, "url": url, "title": title, "items": items.len() })))
}

async fn delete_feed(State(st): State<AppState>, u: AuthUser, Path((id, fid)): Path<(i64, i64)>) -> ApiResult<Json<Value>> {
    servers::require_perm(&st, id, u.id, perm::MANAGE_SERVER).await?;
    sqlx::query("DELETE FROM rss_feeds WHERE id = $1 AND server_id = $2").bind(fid).bind(id).execute(&st.db).await?;
    servers::audit(&st, id, u.id, "feed_delete", "feed", Some(fid), json!({})).await;
    Ok(Json(json!({ "ok": true })))
}

/// Toutes les 5 minutes : relève les flux non consultés depuis 10 minutes.
pub async fn poll_feeds(st: &AppState) {
    let feeds: Vec<(i64, i64, String, String, Vec<String>)> = sqlx::query_as(
        "SELECT id, channel_id, url, title, seen FROM rss_feeds
         WHERE last_checked_at IS NULL OR last_checked_at < now() - interval '10 minutes' ORDER BY last_checked_at NULLS FIRST LIMIT 50",
    )
    .fetch_all(&st.db)
    .await
    .unwrap_or_default();
    for (fid, cid, url, title, seen) in feeds {
        match fetch_feed(&url).await {
            Ok((t, items)) => {
                let fresh: Vec<&FeedItem> = items.iter().filter(|i| !seen.contains(&i.id)).take(5).collect();
                let title = if t.is_empty() { title } else { t };
                for it in fresh.iter().rev() {
                    let _ = messaging::post_webhook_message(st, cid, &item_text(it), feed_hook(fid, &title)).await;
                }
                let mut all: Vec<String> = items.iter().map(|i| i.id.clone()).collect();
                all.extend(seen.into_iter().filter(|s| !items.iter().any(|i| &i.id == s)));
                all.truncate(300);
                let _ = sqlx::query("UPDATE rss_feeds SET seen = $2, title = $3, last_checked_at = now(), last_error = NULL WHERE id = $1")
                    .bind(fid).bind(&all).bind(&title).execute(&st.db).await;
            }
            Err(e) => {
                let _ = sqlx::query("UPDATE rss_feeds SET last_checked_at = now(), last_error = $2 WHERE id = $1").bind(fid).bind(e).execute(&st.db).await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_addresses_refused() {
        for ip in ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.16.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fc00::1", "fe80::1", "::ffff:127.0.0.1"] {
            assert!(!ip_is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["1.1.1.1", "140.82.112.3", "2606:4700::1111"] {
            assert!(ip_is_public(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn signature_is_stable() {
        let s = sign("whsec_test", 1700000000, r#"{"event":"ping"}"#);
        assert!(s.starts_with("sha256="));
        assert_eq!(s.len(), 7 + 64);
        assert_eq!(s, sign("whsec_test", 1700000000, r#"{"event":"ping"}"#));
        assert_ne!(s, sign("whsec_test", 1700000001, r#"{"event":"ping"}"#));
    }

    #[test]
    fn noms_usurpateurs_refuses() {
        for n in ["Zouplin", "Z0upl1n", "VELOX", "Velox Officiel", "V3L0X", "v.e.l.o.x", "Système", "Équipe support", "Modérateur", "feelsman", "ADMIN bot"] {
            assert!(impersonates(n), "{n} devrait être refusé");
        }
        for n in ["Déploiements", "GitHub", "Blog test", "Annonces", "Compteur", "Badminton club", "Mode d'emploi"] {
            assert!(!impersonates(n), "{n} devrait être accepté");
        }
        assert!(clean_name("Velox").is_err());
        assert_eq!(clean_name("  Déploiements ").unwrap(), "Déploiements");
    }

    #[test]
    fn jetons_de_bot_neutralises() {
        assert_ne!(neutralize_tokens("[[giveaway:12]]"), "[[giveaway:12]]");
        assert!(!neutralize_tokens("  [[mod:ban:2:1:0]]").trim_start().starts_with("[["));
        assert!(!neutralize_tokens("\u{FEFF}[[roll:6:6]]").contains("[["));
        assert_eq!(neutralize_tokens("Bonjour [[x]]"), "Bonjour [[x]]");
    }

    #[test]
    fn parses_rss_and_atom() {
        let rss = r#"<?xml version="1.0"?><rss><channel><title>Blog &amp; Co</title>
            <item><title><![CDATA[Article <b>un</b>]]></title><link>https://ex.org/1</link><guid>a1</guid></item>
            <item><title>Deux</title><link>https://ex.org/2</link></item></channel></rss>"#;
        let (t, items) = parse_feed(rss).unwrap();
        assert_eq!(t, "Blog & Co");
        assert_eq!(items[0], FeedItem { id: "a1".into(), title: "Article un".into(), link: "https://ex.org/1".into() });
        assert_eq!(items[1].id, "https://ex.org/2");
        let atom = r#"<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title>
            <entry><title>E1</title><link rel="self" href="https://ex.org/self"/><link rel="alternate" href="https://ex.org/e1"/><id>urn:1</id></entry></feed>"#;
        let (t, items) = parse_feed(atom).unwrap();
        assert_eq!(t, "Atom");
        assert_eq!(items[0].link, "https://ex.org/e1");
        assert_eq!(items[0].id, "urn:1");
        assert!(parse_feed("<html>pas un flux</html>").is_none());
    }

    #[test]
    fn github_push_and_generic() {
        let v = json!({"ref": "refs/heads/main", "repository": {"full_name": "velox/app"}, "pusher": {"name": "feelsman"},
            "commits": [{"id": "abcdef1234", "message": "Corrige\nle bug", "author": {"name": "F"}}], "compare": "https://github.com/x"});
        let t = github_text("push", &v).unwrap();
        assert!(t.contains("1 commit sur `main`") && t.contains("`abcdef1` Corrige (F)"));
        assert!(github_text("pull_request", &json!({"action": "labeled"})).is_none());
        let g = generic_text(&json!({"content": "Salut", "embeds": [{"title": "T", "description": "D", "url": "https://a.b"}]}));
        assert_eq!(g, "Salut\n\n**T**\nD\nhttps://a.b");
    }
}
