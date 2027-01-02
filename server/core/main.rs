//! Zouplin — serveur principal.
//!
//! *Communiquez librement. Rapidement. En toute confidentialité.*

mod admin;
mod auth;
mod bots;
mod cards;
mod community;
mod moderation;
mod config;
mod database;
mod discord_import;
mod error;
mod features;
mod flames;
mod identity;
mod mail;
mod media;
mod messaging;
mod minecraft;
mod notifications;
mod push;
mod security;
mod servers;
mod sfu;
mod help;
mod social;
mod state;
mod uptime;
mod users;
mod voice;
mod webhooks;

use std::{net::SocketAddr, sync::atomic::Ordering, time::Duration};

use axum::{
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderValue, Method},
    middleware,
    routing::get,
    Json, Router,
};
use serde_json::{json, Value};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    services::{ServeDir, ServeFile},
    set_header::SetResponseHeaderLayer,
    trace::TraceLayer,
};
use tracing_subscriber::EnvFilter;

use crate::{config::Config, error::ApiResult, state::AppState};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // Secrets locaux non versionnés (ex. jeton du bot d'import Discord) : server/.env.local, prioritaire sur .env.
    let _ = dotenvy::from_filename(".env.local");
    let _ = dotenvy::dotenv();
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("velox_server=info,tower_http=warn")))
        .init();

    let cfg = Config::from_env()?;
    tracing::info!("connexion à PostgreSQL…");
    let db = database::connect(&cfg.database_url).await?;
    tokio::fs::create_dir_all(&cfg.media_dir).await?;

    let st = AppState::new(db, cfg.clone());
    security::load_maintenance(&st).await;
    // Mise à niveau du serveur officiel existant (rôles, salons, emojis) dès que le fondateur existe.
    if sqlx::query_scalar::<_, bool>("SELECT EXISTS (SELECT 1 FROM users WHERE id = 1)").fetch_one(&st.db).await.unwrap_or(false) {
        if let Err(e) = servers::ensure_official_server(&st, 1).await {
            tracing::warn!("serveur officiel : {e:?}");
        }
    }
    if cfg.sfu_enabled {
        match sfu::Sfu::start(&cfg).await {
            Ok(s) => {
                let _ = st.sfu.set(s);
            }
            Err(e) => tracing::warn!("SFU désactivé (port UDP {} indisponible ?) : {e} — les salons vocaux utiliseront le pair-à-pair", cfg.sfu_udp_port),
        }
    }
    identity::init(&cfg);
    spawn_background_tasks(st.clone());
    identity::spawn(st.clone());
    uptime::spawn(st.clone());
    config::UPLOAD_BODY_LIMIT.store((cfg.max_upload_mb + 1) * 1024 * 1024, std::sync::atomic::Ordering::Relaxed);

    let api = Router::new()
        .route("/health", get(|| async { Json(json!({ "status": "ok", "name": "Zouplin", "version": env!("CARGO_PKG_VERSION") })) }))
        .route("/config", get(public_config))
        .merge(auth::routes())
        .merge(users::routes())
        .merge(servers::routes())
        .merge(bots::routes())
        .merge(discord_import::routes())
        .merge(discord_import::link::routes())
        .merge(moderation::routes())
        .merge(messaging::routes())
        .merge(social::routes())
        .merge(help::routes())
        .merge(flames::routes())
        .merge(community::routes())
        .merge(webhooks::routes())
        .merge(voice::routes())
        .merge(media::routes())
        .merge(admin::routes())
        .merge(security::routes())
        .merge(notifications::routes())
        .merge(push::routes())
        .merge(features::routes())
        .merge(mail::routes())
        .merge(identity::routes())
        .merge(cards::routes())
        .merge(uptime::routes())
        .merge(minecraft::routes());

    // Fichiers envoyés : jamais interprétés comme du HTML/JS.
    let media_service = Router::new()
        // Image du rôle « Testeur » du serveur officiel, fournie avec le serveur.
        .route("/badges/testeur.png", axum::routing::get(|| async { ([(header::CONTENT_TYPE, "image/png")], include_bytes!("../assets/badge-testeur.png").as_slice()) }))
        .fallback_service(ServeDir::new(&cfg.media_dir))
        .layer(middleware::from_fn(download_name))
        .layer(SetResponseHeaderLayer::overriding(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff")))
        .layer(SetResponseHeaderLayer::overriding(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'none'; img-src 'self'; media-src 'self'; sandbox"),
        ))
        .layer(middleware::from_fn(media_cache));

    let mut origins: Vec<HeaderValue> = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "https://chat.velox-panel.org",
    ]
    .iter()
    .map(|o| HeaderValue::from_static(o))
    .collect();
    origins.extend(cfg.cors_origins.iter().filter_map(|o| o.parse().ok()));
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::list(origins))
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::PATCH, Method::DELETE, Method::OPTIONS])
        .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, "x-velox-client".parse().unwrap(), "x-velox-device".parse().unwrap()]);

    // Lien public entre le site et l'application Android : liens d'invitation et clés d'accès.
    let certs = cfg.android_certs.clone();
    let assetlinks = Router::new().route(
        "/.well-known/assetlinks.json",
        get(move || async move {
            Json(json!([{ "relation": ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"],
                "target": { "namespace": "android_app", "package_name": "org.velox.app", "sha256_cert_fingerprints": certs } }]))
        }),
    );
    let mut app = Router::new().merge(assetlinks).merge(identity::root_routes()).merge(cards::page_routes()).merge(servers::pages::page_routes()).merge(servers::agenda::page_routes()).nest("/api", api).nest_service("/media", media_service);
    if let Some(dist) = &cfg.web_dist {
        let index = dist.join("index.html");
        app = app.fallback_service(ServeDir::new(dist).not_found_service(ServeFile::new(index)));
    }
    let app = app
        .layer(middleware::from_fn(cache_policy))
        .layer(middleware::from_fn_with_state(st.clone(), security::maintenance_mw))
        .layer(middleware::from_fn_with_state(st.clone(), security::ratelimit::rate_limit_mw))
        // 4 Mio par défaut ; les routes d'envoi de fichiers posent leur propre limite (MAX_UPLOAD_MB).
        .layer(DefaultBodyLimit::max(config::JSON_BODY_LIMIT))
        .layer(SetResponseHeaderLayer::if_not_present(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer")))
        .layer(SetResponseHeaderLayer::if_not_present(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY")))
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(st);

    if !cfg.trust_proxy {
        tracing::warn!("TRUST_PROXY désactivé : derrière Cloudflare, les limites par adresse IP ne voient pas l'adresse réelle des visiteurs");
    }
    let listener = tokio::net::TcpListener::bind(&cfg.bind_addr).await?;
    tracing::info!("Zouplin en écoute sur http://{}", cfg.bind_addr);
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>())
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
            tracing::info!("arrêt demandé");
        })
        .await?;
    Ok(())
}

/// Configuration publique (sans authentification) : captcha, maintenance, annonces, versions.
async fn public_config(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let versions = database::get_config(&st.db, "versions").await?;
    let announcements: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(a ORDER BY a.id DESC), '[]') FROM (SELECT id, title, body, level, created_at FROM announcements WHERE active ORDER BY id DESC LIMIT 5) a",
    )
    .fetch_one(&st.db)
    .await?;
    let (users_count,): (i64,) = sqlx::query_as("SELECT count(*) FROM users").fetch_one(&st.db).await?;
    Ok(Json(json!({
        "turnstile_site_key": st.cfg.turnstile_site_key,
        "public_url": st.cfg.public_url,
        "maintenance": {
            "enabled": st.maintenance.load(Ordering::Relaxed),
            "message": *st.maintenance_message.read().await,
        },
        "announcements": announcements,
        "versions": versions,
        "features": {
            "gifs": !media::gif_sources(&st.cfg).is_empty(),
            "gif_sources": media::gif_sources(&st.cfg),
            "translate": st.cfg.translate_url.is_some(),
            "transcribe": st.cfg.transcribe_url.is_some(),
            "email": crate::mail::enabled(&st),
            "identity": identity::enabled(),
        },
        "initialized": users_count > 0,
        "max_upload_mb": st.cfg.max_upload_mb,
    })))
}

fn spawn_background_tasks(st: AppState) {
    // Messages programmés + messages éphémères : toutes les 5 s
    let s = st.clone();
    tokio::spawn(async move {
        voice::activity::cleanup_at_start(&s).await;
        let mut t = tokio::time::interval(Duration::from_secs(5));
        loop {
            t.tick().await;
            messaging::dispatch_scheduled(&s).await;
            messaging::purge_expired(&s).await;
            messaging::view_once::cleanup(&s).await;
            messaging::close_due_polls(&s).await;
            bots::tick(&s).await;
            features::tick(&s).await;
        }
    });
    // Flammes (passage de minuit, déblocages) : toutes les 15 s
    let s = st.clone();
    tokio::spawn(async move {
        let mut t = tokio::time::interval(Duration::from_secs(15));
        loop {
            t.tick().await;
            flames::tick(&s).await;
        }
    });
    // Flux RSS : toutes les 5 minutes (chaque flux est relevé au plus toutes les 10 minutes)
    let s = st.clone();
    tokio::spawn(async move {
        let mut t = tokio::time::interval(Duration::from_secs(300));
        loop {
            t.tick().await;
            webhooks::poll_feeds(&s).await;
        }
    });
    // Rappels d'événements, flammes de serveur, ménage : toutes les minutes
    tokio::spawn(async move {
        let mut t = tokio::time::interval(Duration::from_secs(60));
        loop {
            t.tick().await;
            servers::event_reminders(&st).await;
            servers::calm::tick(&st).await;
            servers::tournaments::tick(&st).await;
            servers::duels::tick(&st).await;
            moderation::images::cleanup(&st).await;
            messaging::close_idle_threads(&st).await;
            community::tick(&st).await;
            community::free_boosts(&st).await;
            cards::cleanup(&st).await;
            features::slow_tick(&st).await;
            social::tick(&st).await;
            help::cleanup(&st).await;
            security::purge_connections(&st).await;
            minecraft::tick(&st).await;
            st.login_guard.cleanup();
            st.rate_limiter.cleanup();
            st.actions.cleanup();
            auth::passkeys::cleanup();
            auth::devices::tick(&st).await;
            st.mfa_tickets.retain(|_, v| v.created.elapsed() < Duration::from_secs(v.ttl_secs()));
            let _ = sqlx::query(
                "UPDATE users SET custom_status_text = NULL, custom_status_emoji = NULL, custom_status_expires_at = NULL
                 WHERE custom_status_expires_at IS NOT NULL AND custom_status_expires_at < now()",
            )
            .execute(&st.db)
            .await;
        }
    });
}

/// Derrière Cloudflare : la page, le service worker et le manifeste ne doivent jamais être
/// mis en cache (sinon une mise à jour ne serait pas vue) ; les fichiers /assets/ sont
/// nommés par empreinte et peuvent l'être un an.
async fn cache_policy(mut req: axum::extract::Request, next: middleware::Next) -> axum::response::Response {
    let path = req.uri().path().to_string();
    // Le repli répond 404 même quand la page n'a pas changé (« 304 » sans contenu) : sans ces en-têtes,
    // rouvrir un lien (/invite/…, /oauth/authorize…) renvoie toujours la page entière, jamais une page blanche.
    if is_app_route(&path) {
        req.headers_mut().remove(header::IF_MODIFIED_SINCE);
        req.headers_mut().remove(header::IF_NONE_MATCH);
    }
    let mut res = next.run(req).await;
    if path.starts_with("/api") || path.starts_with("/media") {
        return res;
    }
    // Routes de l'application (invitation, lien court d'un serveur) : la page est servie par
    // le repli sur index.html, qui répond 404 ; elle doit répondre 200 pour les aperçus de liens.
    if res.status() == axum::http::StatusCode::NOT_FOUND && is_app_route(&path) {
        *res.status_mut() = axum::http::StatusCode::OK;
    }
    let value = if path.starts_with("/assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(value));
    // Une carte de profil partagée par lien reste hors des moteurs de recherche.
    if path.starts_with("/c/") {
        res.headers_mut().insert("x-robots-tag", HeaderValue::from_static("noindex, nofollow"));
    }
    res
}

/// `/invite/<code>` ou `/<identifiant>` (lien court) : routes gérées par l'application web.
/// Un fichier envoyé ne change jamais : cache d'un an. Un fichier introuvable ne doit pas être gardé,
/// sinon une adresse demandée trop tôt reste « introuvable » un an chez Cloudflare.
async fn media_cache(req: axum::extract::Request, next: middleware::Next) -> axum::response::Response {
    // Dossiers internes (`.uploads`, `.vue-unique`) : jamais servis, même avec leur nom exact.
    if percent_decode(req.uri().path()).split(['/', '\\']).any(|p| p.starts_with('.')) {
        return axum::response::IntoResponse::into_response((axum::http::StatusCode::NOT_FOUND, [(header::CACHE_CONTROL, "no-store")]));
    }
    let mut res = next.run(req).await;
    let ok = res.status().is_success() || res.status() == axum::http::StatusCode::NOT_MODIFIED;
    let value = if ok { "public, max-age=31536000, immutable" } else { "no-store" };
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(value));
    res
}

/// `/media/…?download=nom` : le fichier est envoyé en pièce jointe sous ce nom (l'app PC
/// ouvre ce lien dans le navigateur par défaut pour télécharger un fichier).
async fn download_name(req: axum::extract::Request, next: middleware::Next) -> axum::response::Response {
    let name = req.uri().query().and_then(|q| {
        q.split('&').find_map(|kv| kv.strip_prefix("download=")).map(percent_decode)
    });
    // Extension réelle du fichier stocké : le nom proposé ne peut pas la changer
    // (un fichier envoyé ne peut pas se faire passer pour un « .exe » officiel).
    // Le chemin est décodé comme le fait ServeDir : « %2Ebin » vaut « .bin ».
    let stored = percent_decode(&req.uri().path().replace('+', "%2B"));
    // Dossiers cachés (stories, photos à vue unique) : jamais servis par une adresse publique.
    if stored.contains("/.") {
        return axum::response::IntoResponse::into_response(axum::http::StatusCode::NOT_FOUND);
    }
    let mut res = next.run(req).await;
    let name = name.as_deref().map(|n| bound_filename(n, &stored));
    if let Some(name) = name.filter(|n| !n.is_empty() && !n.starts_with('.')) {
        if res.status().is_success() {
            let ascii: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || " ._-()".contains(c) { c } else { '_' }).collect();
            let v = format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{}", percent_encode(&name));
            if let Ok(h) = HeaderValue::from_str(&v) {
                res.headers_mut().insert(header::CONTENT_DISPOSITION, h);
            }
        }
    }
    res
}

/// Extensions sans danger qu'un fichier de type inconnu (stocké en `.bin`) peut garder. Toute autre
/// extension reçoit « .bin » : une liste d'exécutables interdits serait toujours incomplète.
const SAFE_BIN_EXT: &[&str] = &[
    "bin", "pdf", "txt", "md", "csv", "tsv", "json", "xml", "yml", "yaml", "toml", "ini", "log", "srt", "vtt", "rtf", "epub", "docx", "xlsx", "pptx", "odt", "ods", "odp",
    "zip", "rar", "7z", "gz", "tar", "bz2", "xz", "zst", "png", "jpg", "jpeg", "gif", "webp", "apng", "avif", "bmp", "tif", "tiff", "heic", "heif", "ico", "psd", "xcf",
    "mp4", "webm", "mov", "mkv", "avi", "m4v", "mp3", "m4a", "ogg", "opus", "weba", "wav", "flac", "aac", "mid", "midi", "ttf", "otf", "woff", "woff2", "stl", "obj", "fbx",
    "glb", "gltf", "3mf", "step", "stp",
];

/// Nom de téléchargement dont l'extension correspond au fichier réellement stocké.
fn bound_filename(name: &str, stored: &str) -> String {
    let n = safe_filename(name);
    if n.is_empty() {
        return n;
    }
    let ext = stored.rsplit('/').next().and_then(|f| f.rsplit_once('.')).map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_else(|| "bin".into());
    let proposed = n.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    let ok = if ext == "bin" { SAFE_BIN_EXT.contains(&proposed.as_str()) } else { proposed == ext || (ext == "jpg" && proposed == "jpeg") };
    if ok { n } else { format!("{n}.{ext}") }
}

/// Nom de fichier sans chemin, guillemets ni caractères de contrôle, 150 caractères au plus.
fn safe_filename(n: &str) -> String {
    let base = n.rsplit(['/', '\\']).next().unwrap_or("");
    // Les marques de sens d'écriture (U+202E…) feraient lire « gpj.exe » comme « exe.jpg ».
    let hidden = |c: char| matches!(c, '\u{061C}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}');
    let kept: String = base.chars().filter(|c| !c.is_control() && !hidden(*c) && !matches!(c, '"' | '<' | '>' | ':' | '|' | '?' | '*')).take(150).collect();
    // Windows ignore les points et espaces de fin : « a.exe. » deviendrait « a.exe ».
    kept.trim_end_matches(|c: char| c == '.' || c.is_whitespace()).trim_start().trim_start_matches('.').to_string()
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < b.len() => {
                match u8::from_str_radix(std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or("zz"), 16) {
                    Ok(v) => {
                        out.push(v);
                        i += 2;
                    }
                    Err(_) => out.push(b'%'),
                }
            }
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn percent_encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

fn is_app_route(path: &str) -> bool {
    let p = path.trim_end_matches('/');
    // « /securite » : lien « Ce n'est pas moi » du mail de nouvelle connexion.
    if p == identity::AUTHORIZE_PATH || p == "/securite" || p == "/idees" || p == discord_import::link::PAGE {
        return true;
    }
    if let Some(code) = p.strip_prefix("/invite/") {
        return (4..=32).contains(&code.len()) && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    }
    if let Some(code) = p.strip_prefix("/c/") {
        return cards::is_code(code);
    }
    p.strip_prefix('/').is_some_and(|v| community::check_vanity(v).is_ok() && v == v.to_lowercase())
}

#[cfg(test)]
mod tests {
    /// Un fichier présent est gardé un an, un fichier introuvable jamais.
    #[tokio::test]
    async fn media_cache_header() {
        use super::{media_cache, middleware, Router, ServeDir};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let dir = std::env::temp_dir().join(format!("velox-media-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), "ok").unwrap();
        let app = Router::new().fallback_service(ServeDir::new(&dir)).layer(middleware::from_fn(media_cache));
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(l, app).await });
        for (path, status, cache) in [("/a.txt", "200", "immutable"), ("/b.txt", "404", "no-store")] {
            let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
            s.write_all(format!("GET {path} HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n").as_bytes()).await.unwrap();
            let mut out = String::new();
            s.read_to_string(&mut out).await.unwrap();
            assert!(out.contains(status) && out.contains(cache), "{out}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn download_names() {
        let b = super::bound_filename;
        assert_eq!(b("photo.jpeg", "/media/a.jpg"), "photo.jpeg");
        assert_eq!(b("rapport.docx", "/media/a.bin"), "rapport.docx");
        assert_eq!(b("setup.exe", "/media/a.bin"), "setup.exe.bin");
        assert_eq!(b("setup.exe.", "/media/a.bin"), "setup.exe.bin");
        assert_eq!(b("setup.msc", "/media/a.bin"), "setup.msc.bin");
        assert_eq!(b("setup.exe", "/media/a.png"), "setup.exe.png");
        assert_eq!(b("setup.exe", &super::percent_decode("/media/a%2Ebin")), "setup.exe.bin");
        assert_eq!(b("setup.exe", "/media/a.bin/"), "setup.exe.bin");
        assert_eq!(b("a\u{202E}gpj.exe", "/media/a.bin"), "agpj.exe.bin");
        assert_eq!(b("...", "/media/a.bin"), "");
    }

    #[test]
    fn app_routes() {
        assert_eq!(super::safe_filename(&super::percent_decode("..%2F..%2Fsecret%22.txt")), "secret.txt");
        assert_eq!(super::percent_decode("rapport%20final+v2.pdf"), "rapport final v2.pdf");
        assert_eq!(super::percent_decode("%E2%82%ACuro%"), "€uro%");
        assert_eq!(super::percent_encode("é a.pdf"), "%C3%A9%20a.pdf");
        assert!(super::is_app_route("/invite/abcd2345"));
        assert!(super::is_app_route("/club-test"));
        assert!(super::is_app_route("/connexion/discord"));
        assert!(!super::is_app_route("/connexion/autre"));
        assert!(!super::is_app_route("/api"));
        assert!(!super::is_app_route("/server"));
        assert!(!super::is_app_route("/aide/index.html"));
        assert!(!super::is_app_route("/favicon.ico"));
    }
}
