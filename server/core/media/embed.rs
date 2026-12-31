//! Aperçus de liens (cartes façon OpenGraph) : titre, description, image, couleur,
//! et lecteur intégré pour YouTube / TikTok.
//!
//! Sécurité : seules les adresses publiques sont contactées (pas de réseau local ni de
//! boucle locale), l'IP résolue est figée pour la requête (pas de DNS rebinding), les
//! redirections sont suivies à la main et revérifiées, les tailles et durées sont bornées.
//! Les images passent par le serveur : le site visé ne voit jamais l'IP des membres.

use std::{
    net::{IpAddr, SocketAddr},
    time::{Duration, Instant},
};

use axum::{
    body::Body,
    extract::{ConnectInfo, Path, Query, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use dashmap::DashMap;
use once_cell::sync::Lazy;
use regex::Regex;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    state::AppState,
};

const TTL: Duration = Duration::from_secs(6 * 3600);
const MAX_HTML: usize = 1024 * 1024;
const MAX_IMAGE: usize = 6 * 1024 * 1024;
const UA: &str = "Mozilla/5.0 (compatible; Zouplin-LinkPreview/1.0; +https://chat.velox-panel.org)";

/// url -> (date, aperçu ou null si pas d'aperçu)
static CACHE: Lazy<DashMap<String, (Instant, Value)>> = Lazy::new(DashMap::new);
/// clé opaque -> url d'image autorisée (seules les images trouvées dans un aperçu sont relayées)
static IMAGES: Lazy<DashMap<String, (Instant, String)>> = Lazy::new(DashMap::new);
/// Requêtes simultanées par membre (anti-abus)
static BUSY: Lazy<DashMap<i64, u32>> = Lazy::new(DashMap::new);

#[derive(Deserialize)]
pub struct EmbedQuery {
    url: String,
}

pub(crate) fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let o = v.octets();
            !(v.is_private()
                || v.is_loopback()
                || v.is_link_local()
                || v.is_broadcast()
                || v.is_documentation()
                || v.is_unspecified()
                || v.is_multicast()
                || o[0] == 0
                || (o[0] == 100 && (o[1] & 0xc0) == 64) // 100.64/10 (CGNAT)
                || (o[0] == 192 && o[1] == 0 && o[2] == 0)
                || (o[0] == 198 && (o[1] & 0xfe) == 18) // 198.18/15
                || o[0] >= 240)
        }
        IpAddr::V6(v) => {
            if let Some(v4) = v.to_ipv4_mapped() {
                return is_public(IpAddr::V4(v4));
            }
            let s = v.segments();
            !(v.is_loopback()
                || v.is_unspecified()
                || v.is_multicast()
                || (s[0] & 0xfe00) == 0xfc00 // fc00::/7
                || (s[0] & 0xffc0) == 0xfe80 // fe80::/10
                || (s[0] == 0x2001 && s[1] == 0x0db8)
                || s[0] == 0x0064 // 64:ff9b::/96 (NAT64)
                || s[0] == 0x2002) // 6to4
        }
    }
}

pub(crate) fn check_url(raw: &str) -> Option<url::Url> {
    let u = url::Url::parse(raw).ok()?;
    if !matches!(u.scheme(), "http" | "https") || !u.username().is_empty() || u.password().is_some() {
        return None;
    }
    if let Some(p) = u.port() {
        if p != 80 && p != 443 {
            return None;
        }
    }
    let host = u.host_str()?.to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") || host.ends_with(".internal") || !host.contains('.') {
        return None;
    }
    Some(u)
}

/// Une requête GET vers une adresse publique, IP figée, redirections revérifiées.
async fn fetch(raw: &str, accept: &str, max: usize) -> Option<(String, String, Vec<u8>)> {
    let mut current = check_url(raw)?;
    for _ in 0..5 {
        let host = current.host_str()?.to_string();
        let port = current.port_or_known_default()?;
        let addrs: Vec<SocketAddr> = tokio::time::timeout(Duration::from_secs(4), tokio::net::lookup_host((host.as_str(), port)))
            .await
            .ok()?
            .ok()?
            .collect();
        let addr = *addrs.first()?;
        if addrs.iter().any(|a| !is_public(a.ip())) {
            return None;
        }
        let client = reqwest::Client::builder()
            .user_agent(UA)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(8))
            .resolve(&host, addr)
            .build()
            .ok()?;
        let mut res = client
            .get(current.clone())
            .header(header::ACCEPT, accept)
            .header(header::ACCEPT_LANGUAGE, "fr-FR,fr;q=0.9,en;q=0.8")
            .send()
            .await
            .ok()?;
        if res.status().is_redirection() {
            let loc = res.headers().get(header::LOCATION)?.to_str().ok()?;
            current = check_url(current.join(loc).ok()?.as_str())?;
            continue;
        }
        if !res.status().is_success() {
            return None;
        }
        if res.content_length().is_some_and(|l| l as usize > max) {
            return None;
        }
        let ctype = res.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
        let mut body = Vec::new();
        while let Ok(Some(chunk)) = res.chunk().await {
            body.extend_from_slice(&chunk);
            if body.len() > max {
                if ctype.contains("html") {
                    break; // les balises meta sont en tête de page
                }
                return None;
            }
        }
        return Some((current.to_string(), ctype, body));
    }
    None
}

fn decode_entities(s: &str) -> String {
    static ENT: Lazy<Regex> = Lazy::new(|| Regex::new(r"&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z]{2,8});").unwrap());
    ENT.replace_all(s, |c: &regex::Captures| {
        let e = &c[1];
        let ch = if let Some(h) = e.strip_prefix("#x").or_else(|| e.strip_prefix("#X")) {
            u32::from_str_radix(h, 16).ok().and_then(char::from_u32)
        } else if let Some(d) = e.strip_prefix('#') {
            d.parse::<u32>().ok().and_then(char::from_u32)
        } else {
            match e {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ => None,
            }
        };
        ch.map(String::from).unwrap_or_else(|| c[0].to_string())
    })
    .into_owned()
}

fn clip(s: &str, n: usize) -> String {
    let s = decode_entities(s.trim());
    let s: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() > n {
        format!("{}…", s.chars().take(n).collect::<String>().trim_end())
    } else {
        s
    }
}

/// Lit les balises <meta> (OpenGraph, Twitter, standard) et <title>.
fn parse_html(html: &str) -> std::collections::HashMap<String, String> {
    static META: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?is)<meta\s[^>]*>").unwrap());
    static ATTR: Lazy<Regex> = Lazy::new(|| Regex::new(r#"(?is)([a-z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')"#).unwrap());
    static TITLE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?is)<title[^>]*>(.*?)</title>").unwrap());
    let mut out = std::collections::HashMap::new();
    for m in META.find_iter(html).take(400) {
        let mut key = None;
        let mut content = None;
        for a in ATTR.captures_iter(m.as_str()) {
            let v = a.get(2).or(a.get(3)).map(|x| x.as_str().to_string()).unwrap_or_default();
            match a[1].to_ascii_lowercase().as_str() {
                "property" | "name" | "itemprop" => key = Some(v.to_ascii_lowercase()),
                "content" => content = Some(v),
                _ => {}
            }
        }
        if let (Some(k), Some(c)) = (key, content) {
            out.entry(k).or_insert(c);
        }
    }
    if let Some(t) = TITLE.captures(html) {
        out.entry("title".into()).or_insert_with(|| t[1].to_string());
    }
    out
}

fn youtube_id(u: &url::Url) -> Option<String> {
    let host = u.host_str()?.trim_start_matches("www.").trim_start_matches("m.").to_string();
    let id = match host.as_str() {
        "youtu.be" => u.path_segments()?.next()?.to_string(),
        "youtube.com" | "music.youtube.com" | "youtube-nocookie.com" => {
            let mut seg = u.path_segments()?;
            match seg.next()? {
                "watch" => u.query_pairs().find(|(k, _)| k == "v")?.1.into_owned(),
                "shorts" | "embed" | "live" | "v" => seg.next()?.to_string(),
                _ => return None,
            }
        }
        _ => return None,
    };
    (id.len() == 11 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')).then_some(id)
}

fn tiktok_id(u: &url::Url) -> Option<String> {
    let host = u.host_str()?.trim_start_matches("www.").trim_start_matches("m.");
    if host != "tiktok.com" {
        return None;
    }
    let segs: Vec<&str> = u.path_segments()?.collect();
    let i = segs.iter().position(|s| *s == "video")?;
    let id = segs.get(i + 1)?;
    (id.len() >= 10 && id.len() <= 25 && id.chars().all(|c| c.is_ascii_digit())).then(|| id.to_string())
}

/// Enregistre une image distante et renvoie l'adresse relayée par le serveur.
fn proxied(base: &url::Url, raw: &str) -> Option<String> {
    let abs = base.join(decode_entities(raw.trim()).as_str()).ok()?;
    check_url(abs.as_str())?;
    let key = hex::encode(&Sha256::digest(abs.as_str().as_bytes())[..16]);
    IMAGES.insert(key.clone(), (Instant::now(), abs.to_string()));
    Some(format!("/api/embed/img/{key}"))
}

async fn oembed(endpoint: &str, target: &str) -> Option<Value> {
    let q = format!("{endpoint}?format=json&url={}", url::form_urlencoded::byte_serialize(target.as_bytes()).collect::<String>());
    let (_, _, body) = fetch(&q, "application/json", 256 * 1024).await?;
    serde_json::from_slice(&body).ok()
}

async fn build(raw: &str) -> Option<Value> {
    let u = check_url(raw)?;
    // YouTube et TikTok : oEmbed officiel (les pages HTML renvoient souvent un écran de consentement).
    if let Some(id) = youtube_id(&u) {
        let o = oembed("https://www.youtube.com/oembed", u.as_str()).await.unwrap_or(Value::Null);
        let thumb = format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg");
        let short = u.path().starts_with("/shorts/");
        return Some(json!({
            "url": u.as_str(),
            "provider": "YouTube",
            "color": "#ff0000",
            "author": o["author_name"].as_str().map(|s| clip(s, 100)),
            "title": o["title"].as_str().map(|s| clip(s, 200)),
            "image": proxied(&u, &thumb),
            "video": { "kind": "youtube", "id": id, "vertical": short },
        }));
    }
    if u.host_str().is_some_and(|h| h.ends_with("tiktok.com")) {
        let o = oembed("https://www.tiktok.com/oembed", u.as_str()).await.unwrap_or(Value::Null);
        // Lien court (vm.tiktok.com) : l'identifiant vient de l'oEmbed.
        let id = tiktok_id(&u).or_else(|| o["embed_product_id"].as_str().map(str::to_string)).filter(|s| s.chars().all(|c| c.is_ascii_digit()));
        let title = o["title"].as_str().filter(|s| !s.trim().is_empty()).map(|s| clip(s, 200));
        let author = o["author_name"].as_str().map(|s| clip(s, 100));
        if o.is_null() && id.is_none() {
            return generic(&u).await;
        }
        let mut image = o["thumbnail_url"].as_str().and_then(|t| proxied(&u, t));
        if image.is_none() {
            // Profil : pas de miniature dans l'oEmbed, on prend l'image de la page.
            image = generic(&u).await.and_then(|g| g["image"].as_str().map(str::to_string));
        }
        return Some(json!({
            "url": u.as_str(),
            "provider": "TikTok",
            "color": "#fe2c55",
            "author": author,
            "title": title.or_else(|| author.clone().map(|a| format!("{a} sur TikTok"))),
            "image": image,
            "video": id.map(|id| json!({ "kind": "tiktok", "id": id, "vertical": true })),
        }));
    }
    generic(&u).await
}

async fn generic(u: &url::Url) -> Option<Value> {
    let (final_url, ctype, body) = fetch(u.as_str(), "text/html,application/xhtml+xml;q=0.9,image/*;q=0.8", MAX_HTML).await?;
    let base = url::Url::parse(&final_url).ok()?;
    if ctype.starts_with("image/") && image_type(&ctype).is_some() {
        return Some(json!({ "url": u.as_str(), "image": proxied(&base, &final_url), "image_only": true }));
    }
    if !ctype.contains("html") {
        return None;
    }
    let html = String::from_utf8_lossy(&body);
    let m = parse_html(&html);
    let get = |keys: &[&str]| keys.iter().find_map(|k| m.get(*k).filter(|v| !v.trim().is_empty()).cloned());
    let title = get(&["og:title", "twitter:title", "title"]).map(|s| clip(&s, 200));
    let description = get(&["og:description", "twitter:description", "description"]).map(|s| clip(&s, 350));
    let site = get(&["og:site_name", "application-name"]).map(|s| clip(&s, 80));
    let image = get(&["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"]).and_then(|i| proxied(&base, &i));
    let large = get(&["twitter:card"]).is_some_and(|c| c == "summary_large_image");
    let color = get(&["theme-color"]).filter(|c| {
        let c = c.trim();
        c.len() == 7 && c.starts_with('#') && c[1..].chars().all(|x| x.is_ascii_hexdigit())
    });
    if title.is_none() && description.is_none() && image.is_none() {
        return None;
    }
    Some(json!({
        "url": u.as_str(),
        "provider": site.or_else(|| base.host_str().map(|h| h.trim_start_matches("www.").to_string())),
        "title": title,
        "description": description,
        "image": image,
        "large": large,
        "color": color,
    }))
}

fn image_type(ctype: &str) -> Option<&'static str> {
    let t = ctype.split(';').next().unwrap_or("").trim();
    Some(match t {
        "image/png" => "image/png",
        "image/jpeg" | "image/jpg" => "image/jpeg",
        "image/gif" => "image/gif",
        "image/webp" => "image/webp",
        "image/avif" => "image/avif",
        _ => return None,
    })
}

pub async fn get_embed(user: AuthUser, Query(q): Query<EmbedQuery>) -> ApiResult<Json<Value>> {
    let raw = q.url.trim().to_string();
    if raw.len() > 2048 || check_url(&raw).is_none() {
        return Err(AppError::bad_request("Lien invalide"));
    }
    if let Some(c) = CACHE.get(&raw) {
        if c.0.elapsed() < TTL {
            return Ok(Json(c.1.clone()));
        }
    }
    {
        let mut b = BUSY.entry(user.id).or_insert(0);
        if *b >= 4 {
            return Err(AppError::too_many("Trop d'aperçus en cours"));
        }
        *b += 1;
    }
    let out = build(&raw).await;
    if let Some(mut b) = BUSY.get_mut(&user.id) {
        *b = b.saturating_sub(1);
    }
    let v = out.unwrap_or(Value::Null);
    CACHE.insert(raw, (Instant::now(), v.clone()));
    // Les deux tables sont vidées ensemble : un aperçu en cache garde toujours son image relayée.
    if CACHE.len() > 3000 || IMAGES.len() > 6000 {
        CACHE.retain(|_, (t, _)| t.elapsed() < TTL);
        IMAGES.retain(|_, (t, _)| t.elapsed() < TTL);
        if CACHE.len() > 3000 || IMAGES.len() > 6000 {
            CACHE.clear();
            IMAGES.clear();
        }
    }
    Ok(Json(v))
}

/// Images déjà récupérées : (date, type, contenu). 64 Mo au plus, gardées une heure.
static BODIES: Lazy<DashMap<String, (Instant, &'static str, bytes::Bytes)>> = Lazy::new(DashMap::new);
const BODIES_MAX: usize = 64 * 1024 * 1024;
const BODIES_TTL: Duration = Duration::from_secs(3600);

fn keep_body(key: &str, t: &'static str, body: &bytes::Bytes) {
    let size: usize = BODIES.iter().map(|e| e.2.len()).sum();
    if size + body.len() > BODIES_MAX {
        BODIES.retain(|_, (at, ..)| at.elapsed() < BODIES_TTL);
        // Toujours plein : on libère d'abord les plus anciennes.
        let mut all: Vec<(Instant, String, usize)> = BODIES.iter().map(|e| (e.0, e.key().clone(), e.2.len())).collect();
        all.sort_by_key(|x| x.0);
        let mut left: usize = all.iter().map(|x| x.2).sum();
        for (_, k, n) in all {
            if left + body.len() <= BODIES_MAX * 3 / 4 {
                break;
            }
            BODIES.remove(&k);
            left -= n;
        }
    }
    BODIES.insert(key.to_string(), (Instant::now(), t, body.clone()));
}

/// Récupérations simultanées par adresse (4) : une seule machine n'occupe pas tout le relais.
static PER_IP: Lazy<DashMap<String, std::sync::Arc<tokio::sync::Semaphore>>> = Lazy::new(DashMap::new);

#[derive(Deserialize)]
pub struct ImageReq {
    url: String,
}

/// Image externe choisie par un bot ou un auteur de note : renvoie son adresse relayée, pour que
/// l'hôte ne voie jamais l'adresse IP des membres.
pub async fn proxy_image(State(st): State<AppState>, user: AuthUser, Json(r): Json<ImageReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, user.id, "embed_image")?;
    let raw = r.url.trim();
    let url = if raw.len() <= 2048 { check_url(raw) } else { None };
    let url = url.and_then(|u| proxied(&u, u.as_str())).ok_or_else(|| AppError::bad_request("Adresse d'image invalide"))?;
    if IMAGES.len() > 6000 {
        IMAGES.retain(|_, (t, _)| t.elapsed() < TTL);
        // Toujours plein : les plus anciennes adresses partent, la mémoire reste bornée.
        if IMAGES.len() > 6000 {
            let mut all: Vec<(Instant, String)> = IMAGES.iter().map(|e| (e.0, e.key().clone())).collect();
            all.sort_by_key(|x| x.0);
            for (_, k) in all.into_iter().take(2000) {
                IMAGES.remove(&k);
            }
        }
    }
    Ok(Json(json!({ "url": url })))
}

pub async fn get_image(
    State(st): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: axum::http::HeaderMap,
    Path(key): Path<String>,
) -> Response {
    let not_found = || StatusCode::NOT_FOUND.into_response();
    if key.len() != 32 || !key.chars().all(|c| c.is_ascii_hexdigit()) {
        return not_found();
    }
    if let Some(hit) = BODIES.get(&key).filter(|e| e.0.elapsed() < BODIES_TTL).map(|e| (e.1, e.2.clone())) {
        return image_response(hit.0, hit.1);
    }
    let Some(target) = IMAGES.get(&key).map(|e| e.1.clone()) else { return not_found() };
    // Requête anonyme : récupérations simultanées bornées (au-delà, 503 ; le client réessaie).
    static FETCHING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(16);
    let ip = crate::security::client_ip(&st, &headers, Some(addr));
    let mine = PER_IP.entry(ip).or_insert_with(|| std::sync::Arc::new(tokio::sync::Semaphore::new(4))).clone();
    if PER_IP.len() > 1000 {
        PER_IP.retain(|_, s| std::sync::Arc::strong_count(s) > 1);
    }
    let Ok(Ok(_turn)) = tokio::time::timeout(Duration::from_secs(20), mine.acquire()).await else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let Ok(_permit) = FETCHING.try_acquire() else { return StatusCode::SERVICE_UNAVAILABLE.into_response() };
    let Some((_, ctype, body)) = fetch(&target, "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9", MAX_IMAGE).await else {
        return not_found();
    };
    let Some(t) = image_type(&ctype) else { return not_found() };
    let body = bytes::Bytes::from(body);
    keep_body(&key, t, &body);
    image_response(t, body)
}

fn image_response(t: &'static str, body: bytes::Bytes) -> Response {
    let mut res = Response::new(Body::from(body));
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(t));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=86400"));
    h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; sandbox"));
    res
}
