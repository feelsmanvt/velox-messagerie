//! Anti-DDoS applicatif : limite de débit par adresse IP (seau à jetons) et bannissement
//! temporaire des adresses qui inondent le serveur. Cloudflare filtre déjà les grosses
//! attaques en amont ; ceci protège le serveur et la base contre une seule source abusive.

use std::{
    net::{IpAddr, SocketAddr},
    time::{Duration, Instant},
};

use axum::{
    extract::{ConnectInfo, Request, State},
    http::{header, HeaderValue, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use dashmap::DashMap;
use serde_json::json;

use crate::state::AppState;

/// Catégorie de requête : chacune a son propre débit.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Class {
    /// Connexion, inscription, codes : très peu de requêtes légitimes.
    Auth,
    /// Ouverture de la connexion temps réel.
    Ws,
    /// Envoi de fichiers.
    Upload,
    /// Reste de l'API.
    Api,
    /// Images, vidéos et fichiers du site (une page en charge beaucoup d'un coup).
    Static,
}

impl Class {
    /// (jetons par seconde, réserve maximale)
    fn rate(self) -> (f64, f64) {
        match self {
            Class::Auth => (0.2, 12.0),   // 12 d'un coup, puis 1 toutes les 5 s
            Class::Ws => (0.5, 10.0),     // 10 connexions d'un coup, puis 1 toutes les 2 s
            Class::Upload => (1.0, 20.0), // 20 fichiers d'un coup, puis 1 par seconde
            Class::Api => (25.0, 250.0),
            Class::Static => (60.0, 600.0),
        }
    }
    fn of(path: &str, method: &axum::http::Method) -> Class {
        if path.starts_with("/api/auth/") {
            Class::Auth
        } else if path == "/api/ws" || path == "/api/minecraft/ws" {
            Class::Ws
        } else if path == "/api/media" && method == axum::http::Method::POST {
            Class::Upload
        } else if path.starts_with("/api/") {
            Class::Api
        } else {
            Class::Static
        }
    }
}

struct Bucket {
    tokens: f64,
    last: Instant,
}

struct Abuse {
    refused: u32,
    since: Instant,
    banned_until: Option<Instant>,
}

/// Refus en une minute au-delà desquels l'adresse est bannie.
const BAN_AFTER: u32 = 300;
const BAN_FOR: Duration = Duration::from_secs(15 * 60);

#[derive(Default)]
pub struct RateLimiter {
    buckets: DashMap<(IpAddr, Class), Bucket>,
    abuse: DashMap<IpAddr, Abuse>,
}

pub enum Verdict {
    /// Accepté : (réserve maximale, jetons restants, secondes avant réserve pleine).
    Ok(u32, u32, u64),
    Slow(u64),
    Banned(u64),
}

impl RateLimiter {
    fn check(&self, ip: IpAddr, class: Class) -> Verdict {
        let now = Instant::now();
        if let Some(a) = self.abuse.get(&ip) {
            if let Some(until) = a.banned_until.filter(|u| *u > now) {
                return Verdict::Banned((until - now).as_secs() + 1);
            }
        }
        let (rate, burst) = class.rate();
        let mut b = self.buckets.entry((ip, class)).or_insert(Bucket { tokens: burst, last: now });
        b.tokens = (b.tokens + now.duration_since(b.last).as_secs_f64() * rate).min(burst);
        b.last = now;
        if b.tokens >= 1.0 {
            b.tokens -= 1.0;
            return Verdict::Ok(burst as u32, b.tokens.floor() as u32, ((burst - b.tokens) / rate).ceil() as u64);
        }
        let wait = ((1.0 - b.tokens) / rate).ceil().max(1.0) as u64;
        drop(b);
        // Comptage des refus : une source qui insiste est bannie un moment.
        let mut a = self.abuse.entry(ip).or_insert(Abuse { refused: 0, since: now, banned_until: None });
        if now.duration_since(a.since) > Duration::from_secs(60) {
            a.refused = 0;
            a.since = now;
        }
        a.refused += 1;
        if a.refused >= BAN_AFTER && a.banned_until.is_none_or(|u| u <= now) {
            a.banned_until = Some(now + BAN_FOR);
            return Verdict::Banned(BAN_FOR.as_secs());
        }
        Verdict::Slow(wait)
    }

    /// Ménage périodique : seaux pleins et bannissements expirés.
    pub fn cleanup(&self) {
        let now = Instant::now();
        self.buckets.retain(|(_, c), b| now.duration_since(b.last).as_secs_f64() * c.rate().0 < c.rate().1);
        self.abuse.retain(|_, a| a.banned_until.is_some_and(|u| u > now) || now.duration_since(a.since) < Duration::from_secs(120));
    }
}

/// Adresses jamais limitées : le serveur lui-même et le réseau local (sans adresse réelle
/// de visiteur, toutes les requêtes passées par le tunnel sembleraient venir d'ici).
fn exempt(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_unspecified(),
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unspecified(),
    }
}

/// Un abonné IPv6 dispose de tout un /64 : la limite porte sur ce bloc, pas sur chaque adresse.
pub fn limit_key(ip: IpAddr) -> IpAddr {
    match ip.to_canonical() {
        IpAddr::V6(v6) if !v6.is_loopback() && !v6.is_unspecified() => {
            let s = v6.segments();
            IpAddr::V6(std::net::Ipv6Addr::new(s[0], s[1], s[2], s[3], 0, 0, 0, 0))
        }
        other => other,
    }
}

pub async fn rate_limit_mw(State(st): State<AppState>, req: Request, next: Next) -> Response {
    let addr = req.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0);
    let ip_str = super::client_ip(&st, req.headers(), addr);
    // Adresse illisible : toutes ces requêtes partagent une même limite au lieu d'y échapper.
    let ip = ip_str.parse::<IpAddr>().map(limit_key).unwrap_or(IpAddr::V4(std::net::Ipv4Addr::BROADCAST));
    if exempt(ip) {
        return next.run(req).await;
    }
    let class = Class::of(req.uri().path(), req.method());
    match st.rate_limiter.check(ip, class) {
        Verdict::Ok(limit, remaining, reset) => {
            let mut r = next.run(req).await;
            // En-têtes de débit sur l'API (utile aux bots pour ralentir avant un 429).
            if class == Class::Api || class == Class::Upload {
                let h = r.headers_mut();
                h.insert("x-ratelimit-limit", HeaderValue::from(limit));
                if !h.contains_key("x-ratelimit-remaining") {
                    h.insert("x-ratelimit-remaining", HeaderValue::from(remaining));
                    h.insert("x-ratelimit-reset-after", HeaderValue::from(reset));
                    h.insert("x-ratelimit-scope", HeaderValue::from_static("global"));
                }
            }
            r
        }
        Verdict::Slow(s) => refuse(s, "rate_limited", "Trop de requêtes. Patientez un instant."),
        Verdict::Banned(s) => {
            if s == BAN_FOR.as_secs() {
                tracing::warn!("adresse {ip} bannie {} min (inondation)", BAN_FOR.as_secs() / 60);
                super::log_event(&st.db, "ip_banned_flood", None, &ip_str, json!({"minutes": BAN_FOR.as_secs() / 60}));
            }
            refuse(s, "ip_banned", "Trop de requêtes depuis votre adresse. Accès suspendu temporairement.")
        }
    }
}

fn refuse(secs: u64, code: &str, msg: &str) -> Response {
    let mut r = (StatusCode::TOO_MANY_REQUESTS, Json(json!({ "error": code, "message": msg, "retry_after": secs, "scope": "global" }))).into_response();
    let h = r.headers_mut();
    h.insert(header::RETRY_AFTER, HeaderValue::from(secs));
    h.insert("x-ratelimit-remaining", HeaderValue::from_static("0"));
    h.insert("x-ratelimit-reset-after", HeaderValue::from(secs));
    h.insert("x-ratelimit-scope", HeaderValue::from_static("global"));
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn connexion_limitee_apres_la_reserve() {
        let rl = RateLimiter::default();
        let a = ip("203.0.113.7");
        for _ in 0..12 {
            assert!(matches!(rl.check(a, Class::Auth), Verdict::Ok(..)));
        }
        assert!(matches!(rl.check(a, Class::Auth), Verdict::Slow(_)));
        // Une autre adresse n'est pas touchée.
        assert!(matches!(rl.check(ip("198.51.100.1"), Class::Auth), Verdict::Ok(..)));
    }

    #[test]
    fn inondation_bannie() {
        let rl = RateLimiter::default();
        let a = ip("203.0.113.8");
        let mut banned = false;
        for _ in 0..(250 + BAN_AFTER + 5) {
            if let Verdict::Banned(_) = rl.check(a, Class::Api) {
                banned = true;
                break;
            }
        }
        assert!(banned);
        // Une fois bannie, même les fichiers sont refusés.
        assert!(matches!(rl.check(a, Class::Static), Verdict::Banned(_)));
    }

    #[test]
    fn classes_des_chemins() {
        use axum::http::Method;
        assert!(Class::of("/api/auth/login", &Method::POST) == Class::Auth);
        assert!(Class::of("/api/ws", &Method::GET) == Class::Ws);
        assert!(Class::of("/api/media", &Method::POST) == Class::Upload);
        assert!(Class::of("/api/channels/1/messages", &Method::GET) == Class::Api);
        assert!(Class::of("/media/abc.png", &Method::GET) == Class::Static);
    }

    #[test]
    fn ipv6_groupee_par_64() {
        assert_eq!(limit_key(ip("2001:db8:1:2:aaaa::1")), limit_key(ip("2001:db8:1:2:bbbb::9")));
        assert_ne!(limit_key(ip("2001:db8:1:2::1")), limit_key(ip("2001:db8:1:3::1")));
        assert_eq!(limit_key(ip("::ffff:203.0.113.7")), ip("203.0.113.7"));
    }

    #[test]
    fn reseau_local_exempte() {
        assert!(exempt(ip("127.0.0.1")));
        assert!(exempt(ip("192.168.1.32")));
        assert!(!exempt(ip("198.51.100.7")));
    }

    #[test]
    fn verrou_compte_apres_30_erreurs() {
        let g = crate::security::LoginGuard::default();
        for _ in 0..29 {
            assert!(!g.fail_n("loginacct:x", 30));
        }
        assert!(g.fail_n("loginacct:x", 30));
        assert!(g.locked("loginacct:x").is_some());
    }
}
