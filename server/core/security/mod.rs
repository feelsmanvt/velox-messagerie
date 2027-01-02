//! Sécurité : anti-spam, anti-brute-force, anti-phishing, journal de sécurité,
//! mode maintenance, signalements et conformité RGPD (export / suppression).

pub mod crypto;
pub mod phishing;
pub mod ratelimit;

use std::{
    collections::hash_map::DefaultHasher,
    collections::VecDeque,
    hash::{Hash, Hasher},
    net::SocketAddr,
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

use axum::{
    extract::{Query, Request, State},
    http::{header, HeaderMap},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use dashmap::DashMap;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::PgPool;

use crate::{
    auth::{self, AuthUser},
    error::{ApiResult, AppError},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/links/check", get(check_link))
        .route("/reports", post(create_report))
        .route("/me/export", get(export_data))
        .route("/me/delete", post(delete_account))
}

// ------------------------------------------------------------------ IP client

/// Données de connexion gardées 12 mois (politique de confidentialité), puis effacées. Une session encore utilisée reste.
pub async fn purge_connections(st: &AppState) {
    for q in [
        "DELETE FROM login_history WHERE created_at < now() - interval '12 months'",
        "DELETE FROM security_events WHERE created_at < now() - interval '12 months'",
        "DELETE FROM sessions WHERE last_seen < now() - interval '12 months'",
    ] {
        if let Err(e) = sqlx::query(q).execute(&st.db).await {
            tracing::warn!("effacement des anciennes connexions : {e}");
        }
    }
}

pub fn client_ip(st: &AppState, headers: &HeaderMap, addr: Option<SocketAddr>) -> String {
    // Les en-têtes ne sont crus que s'ils viennent d'un proxy local (cloudflared, Caddy…) :
    // un client qui joindrait le serveur directement ne peut pas choisir son adresse.
    let peer = addr.map(|a| a.ip().to_canonical());
    let from_proxy = peer.is_some_and(|ip| {
        if !st.cfg.trusted_proxies.is_empty() {
            return st.cfg.trusted_proxies.contains(&ip);
        }
        match ip {
            std::net::IpAddr::V4(v4) => v4.is_loopback() || v4.is_private(),
            std::net::IpAddr::V6(v6) => v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00,
        }
    });
    // Une valeur qui n'est pas une adresse IP est ignorée : on garde alors l'adresse de la connexion.
    let parse = |s: &str| s.trim().parse::<std::net::IpAddr>().ok().map(|ip| ip.to_canonical().to_string());
    if st.cfg.trust_proxy && from_proxy {
        // Cloudflare transmet l'adresse réelle du visiteur dans CF-Connecting-IP.
        if let Some(ip) = headers.get("cf-connecting-ip").and_then(|v| v.to_str().ok()).and_then(parse) {
            // Une seule fois : l'adresse du proxy, à recopier dans TRUSTED_PROXIES.
            static SEEN: std::sync::Once = std::sync::Once::new();
            if st.cfg.trusted_proxies.is_empty() {
                SEEN.call_once(|| tracing::warn!("Proxy vu : {} — ajoutez TRUSTED_PROXIES avec cette adresse pour ne croire que lui", peer.map(|p| p.to_string()).unwrap_or_default()));
            }
            return ip;
        }
        if let Some(ip) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()).and_then(|x| x.split(',').next()).and_then(parse) {
            return ip;
        }
    }
    peer.map(|ip| ip.to_string()).unwrap_or_default()
}

/// Localisation approximative : sans base GeoIP, on distingue réseau local / Internet.
pub fn approx_location(ip: &str) -> String {
    match ip.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(v4)) if v4.is_loopback() || v4.is_private() || v4.is_link_local() => {
            "Réseau local".into()
        }
        Ok(std::net::IpAddr::V6(v6)) if v6.is_loopback() => "Réseau local".into(),
        Ok(_) => "Internet".into(),
        Err(_) => "Inconnue".into(),
    }
}

/// Pays annoncé par Cloudflare (indicatif, jamais utilisé pour autoriser quoi que ce soit).
pub fn country(headers: &HeaderMap) -> Option<String> {
    let code = headers.get("cf-ipcountry")?.to_str().ok()?.to_uppercase();
    let name = match code.as_str() {
        "FR" => "France", "BE" => "Belgique", "CH" => "Suisse", "LU" => "Luxembourg", "MC" => "Monaco", "CA" => "Canada", "US" => "États-Unis",
        "GB" => "Royaume-Uni", "IE" => "Irlande", "DE" => "Allemagne", "ES" => "Espagne", "PT" => "Portugal", "IT" => "Italie", "NL" => "Pays-Bas",
        "PL" => "Pologne", "RO" => "Roumanie", "SE" => "Suède", "NO" => "Norvège", "DK" => "Danemark", "FI" => "Finlande", "AT" => "Autriche",
        "GR" => "Grèce", "CZ" => "Tchéquie", "HU" => "Hongrie", "UA" => "Ukraine", "RU" => "Russie", "TR" => "Turquie", "MA" => "Maroc",
        "DZ" => "Algérie", "TN" => "Tunisie", "EG" => "Égypte", "SN" => "Sénégal", "CI" => "Côte d'Ivoire", "CM" => "Cameroun", "CD" => "RD Congo",
        "MG" => "Madagascar", "RE" => "La Réunion", "GP" => "Guadeloupe", "MQ" => "Martinique", "GF" => "Guyane", "YT" => "Mayotte",
        "NC" => "Nouvelle-Calédonie", "PF" => "Polynésie française", "BR" => "Brésil", "MX" => "Mexique", "AR" => "Argentine", "IN" => "Inde",
        "CN" => "Chine", "JP" => "Japon", "KR" => "Corée du Sud", "VN" => "Viêt Nam", "ID" => "Indonésie", "SG" => "Singapour", "AU" => "Australie",
        "T1" => "Réseau Tor",
        c if c.len() == 2 && c != "XX" && c.bytes().all(|b| b.is_ascii_uppercase()) => return Some(format!("Pays {c}")),
        _ => return None,
    };
    Some(name.into())
}

pub fn device_from(headers: &HeaderMap) -> (String, String) {
    let client = headers
        .get("x-velox-client")
        .and_then(|v| v.to_str().ok())
        .filter(|c| matches!(*c, "web" | "desktop" | "android"))
        .unwrap_or("web")
        .to_string();
    let ua = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok()).unwrap_or("");
    let os = if ua.contains("Android") {
        "Android"
    } else if ua.contains("Windows") {
        "Windows"
    } else if ua.contains("Mac OS") {
        "macOS"
    } else if ua.contains("Linux") {
        "Linux"
    } else if ua.contains("iPhone") || ua.contains("iPad") {
        "iOS"
    } else {
        "Appareil inconnu"
    };
    let browser = if ua.contains("Edg/") {
        "Edge"
    } else if ua.contains("Firefox/") {
        "Firefox"
    } else if ua.contains("Chrome/") {
        "Chrome"
    } else if ua.contains("Safari/") {
        "Safari"
    } else {
        ""
    };
    let device = match client.as_str() {
        "desktop" => format!("Zouplin Windows · {os}"),
        "android" => format!("Zouplin Android · {os}"),
        _ if browser.is_empty() => format!("Navigateur · {os}"),
        _ => format!("{browser} · {os}"),
    };
    (client, device)
}

// ------------------------------------------------------------------ Journal de sécurité

pub fn log_event(db: &PgPool, kind: &str, user_id: Option<i64>, ip: &str, details: Value) {
    let db = db.clone();
    let kind = kind.to_string();
    let ip = ip.to_string();
    tokio::spawn(async move {
        let _ = sqlx::query("INSERT INTO security_events (kind, user_id, ip, details) VALUES ($1,$2,$3,$4)")
            .bind(kind)
            .bind(user_id)
            .bind(ip)
            .bind(details)
            .execute(&db)
            .await;
    });
}

// ------------------------------------------------------------------ Anti-spam

#[derive(Default)]
pub struct SpamGuard {
    recent: DashMap<i64, VecDeque<(Instant, u64)>>,
}

impl SpamGuard {
    /// Vérifie le rythme d'envoi d'un utilisateur. Renvoie un motif si l'envoi est refusé.
    pub fn check(&self, user_id: i64, content: &str) -> Result<(), &'static str> {
        self.check_with(user_id, content, false)
    }

    /// Bots : rythme plus large (10 messages en 5 s) et pas de blocage des messages identiques
    /// (« pong », « Commande enregistrée »…), qui sont normaux pour un bot.
    pub fn check_with(&self, user_id: i64, content: &str, bot: bool) -> Result<(), &'static str> {
        let now = Instant::now();
        let mut h = DefaultHasher::new();
        content.trim().to_lowercase().hash(&mut h);
        let digest = h.finish();
        let mut entry = self.recent.entry(user_id).or_default();
        while entry.front().is_some_and(|(t, _)| now.duration_since(*t) > Duration::from_secs(30)) {
            entry.pop_front();
        }
        let burst = entry.iter().filter(|(t, _)| now.duration_since(*t) < Duration::from_secs(5)).count();
        if burst >= if bot { 10 } else { 6 } {
            return Err("flood");
        }
        if !bot && !content.trim().is_empty() && entry.iter().filter(|(_, d)| *d == digest).count() >= 3 {
            return Err("repeat");
        }
        entry.push_back((now, digest));
        Ok(())
    }
}

// ------------------------------------------------------------------ Anti-automatisation (bots non autorisés)

/// Actions de masse typiques des comptes automatisés (selfbots) : chaque action a ses limites
/// par compte, en plus des limites par adresse IP. Un compte qui bute plusieurs fois sur ces
/// limites est signalé dans le journal de sécurité (« automation_suspected »).
#[derive(Default)]
pub struct ActionGuard {
    hits: DashMap<(i64, &'static str), VecDeque<Instant>>,
    refusals: DashMap<i64, VecDeque<Instant>>,
}

/// (action, [(nombre maximum, fenêtre en secondes)], libellé pour le message d'erreur)
const ACTION_LIMITS: &[(&str, &[(usize, u64)], &str)] = &[
    ("friend", &[(6, 60), (40, 3600)], "demandes d'amis"),
    ("onboarding", &[(10, 60), (60, 3600)], "réponses d'accueil"),
    ("application", &[(3, 60), (15, 3600)], "candidatures"),
    ("review", &[(10, 60), (60, 3600)], "avis"),
    ("backup", &[(5, 60), (20, 3600)], "sauvegardes"),
    ("alliance", &[(6, 60), (30, 3600)], "demandes entre serveurs"),
    ("role_give", &[(30, 60), (300, 3600)], "rôles donnés"),
    ("appeal", &[(3, 60), (10, 86400)], "demandes de retour"),
    ("story", &[(5, 60), (30, 3600)], "stories"),
    ("friend_label", &[(40, 60), (400, 3600)], "changements de listes"),
    ("sticker", &[(10, 60), (60, 3600)], "autocollants"),
    ("form_answer", &[(10, 60), (100, 3600)], "réponses à un formulaire"),
    ("form_edit", &[(20, 60), (200, 3600)], "formulaires modifiés"),
    ("tournament", &[(20, 60), (200, 3600)], "actions de tournoi"),
    ("agenda_read", &[(30, 60), (300, 3600)], "lectures d'agenda"),
    ("social_card", &[(4, 60), (30, 3600)], "cartes publiées"),
    ("raid_test", &[(3, 60), (20, 3600)], "alertes d'essai"),
    ("card_image", &[(40, 60), (300, 3600)], "images de carte"),
    ("dm_open", &[(8, 60), (50, 3600)], "nouvelles conversations privées"),
    ("join", &[(6, 60), (40, 3600)], "serveurs rejoints"),
    ("server_create", &[(3, 600), (10, 86400)], "serveurs créés"),
    ("invite_create", &[(10, 60), (60, 3600)], "invitations créées"),
    ("reaction", &[(30, 10), (400, 3600)], "réactions"),
    ("report", &[(5, 60), (30, 3600)], "signalements"),
    ("webhook_admin", &[(20, 60), (120, 3600)], "modifications d'intégrations"),
    ("mc_command", &[(20, 10), (600, 3600)], "commandes Minecraft"),
    ("mc_code", &[(6, 60), (20, 3600)], "essais de code Minecraft"),
    ("boost_place", &[(10, 60), (60, 3600)], "déplacements de boosts"),
    ("discord_check", &[(20, 60), (120, 3600)], "vérifications de serveurs Discord"),
    ("discord_import", &[(3, 600), (10, 86400)], "imports de serveurs Discord"),
    ("global_search", &[(20, 60), (300, 3600)], "recherches"),
    ("sound_play", &[(8, 10), (200, 3600)], "sons joués"),
    ("theme_publish", &[(5, 600), (20, 86400)], "thèmes publiés"),
    ("bot_create", &[(3, 600), (10, 86400)], "bots créés"),
    ("interaction", &[(20, 10), (600, 3600)], "commandes de bots"),
    ("temp_voice", &[(5, 60), (40, 3600)], "salons temporaires créés"),
    ("note_comment", &[(10, 60), (200, 3600)], "commentaires de notes"),
    ("upload", &[(30, 60), (300, 3600), (1500, 86400)], "fichiers envoyés"),
    ("activity", &[(10, 60), (100, 3600)], "activités lancées"),
    ("voice_wait", &[(10, 60), (120, 3600)], "demandes d'entrée dans un appel"),
    ("activity_add", &[(20, 60), (300, 3600)], "titres ajoutés"),
    ("activity_chat", &[(10, 10), (600, 3600)], "messages d'activité"),
    ("quiz_save", &[(20, 60), (200, 3600)], "quiz enregistrés"),
    ("call_ring", &[(6, 60), (60, 3600)], "appels"),
    ("note_create", &[(60, 60), (600, 3600)], "notes créées"),
    ("poll_close", &[(10, 60), (60, 3600)], "fermetures de sondages"),
    ("checklist_add", &[(30, 60), (300, 3600)], "lignes ajoutées"),
    ("checklist_tick", &[(90, 60), (1500, 3600)], "cases cochées"),
    ("task_create", &[(40, 60), (400, 3600)], "tâches créées"),
    ("automation_edit", &[(10, 60), (100, 3600)], "automatisations"),
    ("economy_play", &[(30, 60), (600, 3600)], "parties"),
    ("sheet_edit", &[(120, 60), (3000, 3600)], "modifications de tableur"),
    ("sheet_here", &[(120, 60), (6000, 3600)], "déplacements dans un tableur"),
    ("deck_edit", &[(10, 60), (100, 3600)], "paquets de cartes"),
    ("template_new", &[(3, 3600), (6, 86400)], "modèles proposés"),
    ("translation_new", &[(10, 600), (60, 86400)], "traductions proposées"),
    ("idea_new", &[(3, 3600), (6, 86400)], "idées proposées"),
    ("idea_vote", &[(30, 60), (400, 3600)], "votes"),
    ("idea_comment", &[(5, 60), (40, 3600)], "commentaires"),
    ("bug_report", &[(3, 600), (15, 86400)], "bugs signalés"),
    ("clock_edit", &[(20, 60), (200, 3600)], "réglages d'horaires"),
    ("daily_turn", &[(6, 60), (30, 3600)], "réglages de la question du jour"),
    ("daily_answer", &[(10, 60), (60, 3600)], "réponses"),
    ("loan_edit", &[(20, 60), (200, 3600)], "prêts modifiés"),
    ("card_review", &[(120, 60), (3000, 3600)], "cartes révisées"),
    ("meeting", &[(3, 60), (20, 3600)], "comptes rendus"),
    ("meeting_line", &[(30, 60), (400, 3600)], "lignes de compte rendu"),
    ("task_edit", &[(120, 60), (3000, 3600)], "modifications de tâches"),
    ("note_restore", &[(10, 60), (60, 3600)], "restaurations de notes"),
    ("group_edit", &[(5, 60), (30, 3600)], "modifications de groupe"),
    ("embed_image", &[(120, 60), (1500, 3600)], "images externes"),
    ("giveaway", &[(10, 60), (100, 3600)], "actions sur des concours"),
    ("ticket_open", &[(3, 600), (15, 86400)], "tickets ouverts"),
    ("flame_propose", &[(3, 600), (15, 86400)], "flammes proposées"),
    ("gif_search", &[(60, 60), (900, 3600)], "recherches de GIF"),
    ("thread_edit", &[(20, 60), (200, 3600)], "modifications de discussions"),
    // Assez large pour la traduction automatique d'un salon (une demande à la fois par compte).
    ("ai_translate", &[(90, 60), (1500, 3600)], "traductions"),
    ("identity_app", &[(5, 600), (15, 86400)], "applications créées"),
    ("identity_edit", &[(40, 60), (400, 3600)], "modifications d'applications"),
    ("identity_hook", &[(6, 60), (60, 3600)], "essais d'adresses"),
    ("identity_authorize", &[(30, 60), (300, 3600)], "connexions à des sites"),
    ("identity_erasure", &[(10, 60), (40, 86400)], "demandes de suppression"),
    ("ai_transcribe", &[(10, 60), (120, 3600)], "transcriptions"),
];

/// Volume envoyé par compte : sur 24 h glissantes, et au total. Gardé en base (table `upload_usage`).
pub const DAILY_UPLOAD_BYTES: i64 = 3 * 1024 * 1024 * 1024;
pub const TOTAL_UPLOAD_BYTES: i64 = 100 * 1024 * 1024 * 1024;

/// Réserve `bytes` dans le quota du compte ; les bots comptent pour leur propriétaire et le fondateur
/// n'a pas de quota. Renvoie la réservation, à rendre avec `release_upload` si l'envoi échoue.
pub async fn reserve_upload(st: &AppState, user_id: i64, bytes: u64) -> ApiResult<Option<i64>> {
    let owner: i64 = sqlx::query_scalar("SELECT coalesce((SELECT owner_id FROM bot_apps WHERE bot_id = $1), $1)").bind(user_id).fetch_one(&st.db).await?;
    if owner == crate::auth::OWNER_ID {
        return Ok(None);
    }
    let bytes = bytes as i64;
    let mut tx = st.db.begin().await?;
    // Un envoi à la fois par propriétaire : deux envois simultanés ne dépassent pas le quota ensemble.
    sqlx::query("SELECT pg_advisory_xact_lock(4243, hashtext($1::bigint::text))").bind(owner).execute(&mut *tx).await?;
    let (day, total): (i64, i64) = sqlx::query_as(
        "SELECT coalesce(sum(size) FILTER (WHERE created_at > now() - interval '24 hours'), 0)::bigint, coalesce(sum(size), 0)::bigint
         FROM upload_usage WHERE owner_id = $1",
    )
    .bind(owner)
    .fetch_one(&mut *tx)
    .await?;
    if day + bytes > DAILY_UPLOAD_BYTES {
        return Err(AppError::too_many("Quota d'envoi de fichiers atteint pour aujourd'hui (3 Go par jour, bots compris)"));
    }
    if total + bytes > TOTAL_UPLOAD_BYTES {
        return Err(AppError::forbidden("Espace de stockage atteint pour ce compte (100 Go) : contactez l'équipe Zouplin"));
    }
    let id: i64 = sqlx::query_scalar("INSERT INTO upload_usage (owner_id, size) VALUES ($1, $2) RETURNING id").bind(owner).bind(bytes).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    Ok(Some(id))
}

/// Rend une réservation (envoi refusé ou abandonné).
pub async fn release_upload(st: &AppState, reservation: Option<i64>) {
    if let Some(id) = reservation {
        let _ = sqlx::query("DELETE FROM upload_usage WHERE id = $1").bind(id).execute(&st.db).await;
    }
}

impl ActionGuard {
    fn limits(action: &str) -> Option<(&'static [(usize, u64)], &'static str)> {
        ACTION_LIMITS.iter().find(|(a, _, _)| *a == action).map(|(_, l, n)| (*l, *n))
    }

    /// Enregistre l'action ou la refuse (429) si le compte dépasse une limite.
    pub fn check(&self, db: &PgPool, user_id: i64, action: &'static str) -> ApiResult<()> {
        let Some((limits, label)) = Self::limits(action) else { return Ok(()) };
        let now = Instant::now();
        let longest = limits.iter().map(|(_, w)| *w).max().unwrap_or(60);
        let mut q = self.hits.entry((user_id, action)).or_default();
        while q.front().is_some_and(|t| now.duration_since(*t) > Duration::from_secs(longest)) {
            q.pop_front();
        }
        for (max, win) in limits {
            let n = q.iter().filter(|t| now.duration_since(**t) <= Duration::from_secs(*win)).count();
            if n >= *max {
                let retry = q.iter().find(|t| now.duration_since(**t) <= Duration::from_secs(*win)).map(|t| win.saturating_sub(now.duration_since(*t).as_secs())).unwrap_or(*win);
                drop(q);
                self.refused(db, user_id, action);
                let wait = if *win >= 3600 { format!("{} h", win / 3600) } else { format!("{} min", (win / 60).max(1)) };
                return Err(AppError::too_many(format!("Trop de {label} en peu de temps : réessayez dans {wait} au plus. Les actions automatisées (bots non autorisés) sont interdites.")).retry(retry, format!("action:{action}")));
            }
        }
        q.push_back(now);
        Ok(())
    }

    fn refused(&self, db: &PgPool, user_id: i64, action: &str) {
        let now = Instant::now();
        let mut r = self.refusals.entry(user_id).or_default();
        while r.front().is_some_and(|t| now.duration_since(*t) > Duration::from_secs(600)) {
            r.pop_front();
        }
        r.push_back(now);
        let n = r.len();
        drop(r);
        log_event(db, "automation_blocked", Some(user_id), "", json!({ "action": action }));
        if n == 5 {
            log_event(db, "automation_suspected", Some(user_id), "", json!({ "action": action, "refusals_10min": n }));
        }
    }

    pub fn cleanup(&self) {
        let now = Instant::now();
        self.hits.retain(|_, q| q.back().is_some_and(|t| now.duration_since(*t) < Duration::from_secs(86400)));
        self.refusals.retain(|_, q| q.back().is_some_and(|t| now.duration_since(*t) < Duration::from_secs(600)));
    }
}

// ------------------------------------------------------------------ Anti-brute-force

#[derive(Default)]
pub struct LoginGuard {
    attempts: DashMap<String, (u32, Instant, Option<Instant>)>,
}

const MAX_FAILS: u32 = 5;
const WINDOW: Duration = Duration::from_secs(15 * 60);
const LOCK: Duration = Duration::from_secs(15 * 60);

impl LoginGuard {
    /// Secondes restantes de blocage, si bloqué.
    pub fn locked(&self, key: &str) -> Option<u64> {
        let e = self.attempts.get(key)?;
        let until = e.2?;
        let now = Instant::now();
        (until > now).then(|| (until - now).as_secs() + 1)
    }
    /// Enregistre un échec ; renvoie true si le compteur vient de déclencher un blocage.
    pub fn fail(&self, key: &str) -> bool {
        self.fail_n(key, MAX_FAILS)
    }
    /// Réserve un essai AVANT de vérifier (atomique) : des essais simultanés ne peuvent pas dépasser
    /// `max`. `Err(secondes)` si bloqué ; `Ok(true)` si cet essai est le dernier autorisé.
    /// Un succès doit ensuite appeler `success`.
    pub fn try_begin(&self, key: &str, max: u32) -> Result<bool, u64> {
        let now = Instant::now();
        let mut e = self.attempts.entry(key.to_string()).or_insert((0, now, None));
        if let Some(until) = e.2 {
            if until > now {
                return Err((until - now).as_secs() + 1);
            }
        }
        if now.duration_since(e.1) > WINDOW {
            *e = (0, now, None);
        }
        if e.0 >= max {
            e.2 = Some(now + LOCK);
            return Err(LOCK.as_secs());
        }
        e.0 += 1;
        if e.0 >= max {
            e.2 = Some(now + LOCK);
            return Ok(true);
        }
        Ok(false)
    }
    pub fn fail_n(&self, key: &str, max: u32) -> bool {
        let now = Instant::now();
        let mut e = self.attempts.entry(key.to_string()).or_insert((0, now, None));
        if now.duration_since(e.1) > WINDOW {
            *e = (0, now, None);
        }
        e.0 += 1;
        if e.0 >= max && e.2.is_none() {
            e.2 = Some(now + LOCK);
            return true;
        }
        false
    }
    pub fn success(&self, key: &str) {
        self.attempts.remove(key);
    }
    pub fn cleanup(&self) {
        let now = Instant::now();
        self.attempts.retain(|_, v| now.duration_since(v.1) < WINDOW || v.2.is_some_and(|u| u > now));
    }
}

// ------------------------------------------------------------------ Maintenance

pub async fn load_maintenance(st: &AppState) {
    if let Ok(v) = crate::database::get_config(&st.db, "maintenance").await {
        st.maintenance.store(v["enabled"].as_bool().unwrap_or(false), Ordering::Relaxed);
        *st.maintenance_message.write().await = v["message"].as_str().unwrap_or("").to_string();
    }
}

pub async fn maintenance_mw(State(st): State<AppState>, req: Request, next: Next) -> Response {
    if !st.maintenance.load(Ordering::Relaxed) {
        return next.run(req).await;
    }
    let path = req.uri().path();
    let open = !path.starts_with("/api")
        || path.starts_with("/api/auth/login")
        || path == "/api/config"
        || path == "/api/uptime"
        || path == "/api/health"
        || path == "/api/ws"
        || path.starts_with("/api/admin");
    if open {
        return next.run(req).await;
    }
    if let Some(tok) = auth::bearer(req.headers()) {
        if let Ok(u) = auth::authenticate_token(&st, &tok).await {
            if u.is_owner() {
                return next.run(req).await;
            }
        }
    }
    let msg = st.maintenance_message.read().await.clone();
    let msg = if msg.is_empty() { "Zouplin est en maintenance. Revenez dans quelques instants.".to_string() } else { msg };
    AppError::new(axum::http::StatusCode::SERVICE_UNAVAILABLE, "maintenance", msg).into_response()
}

// ------------------------------------------------------------------ Routes

#[derive(Deserialize)]
struct LinkQuery {
    url: String,
}

async fn check_link(_u: AuthUser, Query(q): Query<LinkQuery>) -> Json<phishing::LinkVerdict> {
    Json(phishing::analyze(&q.url))
}

#[derive(Deserialize)]
struct ReportReq {
    target_type: String,
    target_id: i64,
    reason: String,
    #[serde(default)]
    details: String,
    /// Serveur d'où vient le signalement.
    server_id: Option<i64>,
    /// Qui doit regarder : `server` (l'équipe de ce serveur) ou `velox` (par défaut).
    #[serde(default)]
    to: String,
}

async fn create_report(State(st): State<AppState>, u: AuthUser, Json(r): Json<ReportReq>) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "report")?;
    if !matches!(r.target_type.as_str(), "user" | "message" | "server" | "review") {
        return Err(AppError::bad_request("Type de cible invalide"));
    }
    if r.reason.trim().is_empty() || r.reason.len() > 200 || r.details.len() > 4000 {
        return Err(AppError::bad_request("Motif invalide"));
    }
    // Équipe du serveur : pour un message ou un membre, et seulement si la personne fait partie du serveur.
    let mut sid = r.server_id;
    if r.target_type == "message" {
        sid = sqlx::query_scalar("SELECT c.server_id FROM messages m JOIN channels c ON c.id = m.channel_id WHERE m.id = $1").bind(r.target_id).fetch_optional(&st.db).await?.flatten();
    }
    let member = match sid {
        Some(s) => crate::servers::member_perms(&st, s, u.id).await?.is_some(),
        None => false,
    };
    let to_server = r.to == "server" && member && matches!(r.target_type.as_str(), "user" | "message");
    // Menaces et contenus illégaux : toujours aussi l'équipe Zouplin.
    let velox = !to_server || crate::moderation::reports::serious(&r.reason);
    let (id,): (i64,) = sqlx::query_as(
        "INSERT INTO reports (reporter_id, target_type, target_id, reason, details, velox) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    )
    .bind(u.id)
    .bind(&r.target_type)
    .bind(r.target_id)
    .bind(r.reason.trim())
    .bind(&r.details)
    .bind(velox)
    .fetch_one(&st.db)
    .await?;
    if velox {
        st.hub.send_user(1, &json!({"t": "ADMIN_REPORT", "d": {"id": id}}));
    }
    // Dossier figé (profil + derniers messages), et cas dans la file du serveur.
    crate::bots::attach_report(&st, id, u.id, &r.target_type, r.target_id, sid, r.reason.trim(), to_server, velox).await;
    Ok(Json(json!({ "id": id, "message": "Signalement transmis. Merci !" })))
}

/// Export RGPD : archive JSON de toutes les données personnelles de l'utilisateur.
async fn export_data(State(st): State<AppState>, u: AuthUser) -> ApiResult<Response> {
    let db = &st.db;
    let q = |sql: &'static str| sqlx::query_scalar::<_, Value>(sql).bind(u.id);
    let account = q("SELECT to_jsonb(x) - 'password_hash' - 'totp_secret_enc' - 'totp_pending_enc' - 'totp_backup_codes' - 'e2ee_private_key_enc' FROM users x WHERE id = $1")
        .fetch_one(db).await?;
    let agg = |sql: &'static str| async move {
        sqlx::query_scalar::<_, Option<Value>>(sql).bind(u.id).fetch_one(db).await.map(|v| v.unwrap_or(json!([])))
    };
    let profiles = agg("SELECT jsonb_agg(p) FROM user_profiles p WHERE user_id = $1").await?;
    let sessions = agg("SELECT jsonb_agg(to_jsonb(s) - 'token_hash') FROM sessions s WHERE user_id = $1").await?;
    let logins = agg("SELECT jsonb_agg(l) FROM login_history l WHERE user_id = $1").await?;
    let relationships = agg("SELECT jsonb_agg(r) FROM relationships r WHERE user_id = $1").await?;
    let achievements = agg("SELECT jsonb_agg(a) FROM achievements a WHERE user_id = $1").await?;
    let servers = agg("SELECT jsonb_agg(jsonb_build_object('server_id', m.server_id, 'name', s.name, 'joined_at', m.joined_at, 'nickname', m.nickname)) FROM server_members m JOIN servers s ON s.id = m.server_id WHERE m.user_id = $1").await?;
    let messages = agg("SELECT jsonb_agg(jsonb_build_object('id', id, 'channel_id', channel_id, 'content', content, 'encrypted', encrypted, 'attachments', attachments, 'created_at', created_at) ORDER BY id) FROM messages WHERE author_id = $1").await?;
    let bookmarks = agg("SELECT jsonb_agg(b) FROM bookmarks b WHERE user_id = $1").await?;
    // Sans le dossier figé : il contient des messages d'autres personnes destinés à la modération.
    let reports = agg("SELECT jsonb_agg(to_jsonb(r) - 'snapshot') FROM reports r WHERE reporter_id = $1").await?;
    let flames = agg("SELECT jsonb_agg(f) FROM flames f JOIN flame_members m ON m.flame_id = f.id WHERE m.user_id = $1").await?;
    let notifications = agg("SELECT jsonb_agg(n) FROM notifications n WHERE user_id = $1").await?;

    let identity = crate::identity::export(&st, u.id).await?;
    let cards = agg("SELECT jsonb_agg(to_jsonb(c)) FROM profile_cards c WHERE user_id = $1").await?;

    let discord = agg("SELECT jsonb_agg(to_jsonb(d) - 'user_id') FROM discord_links d WHERE user_id = $1").await?;
    let reviews = agg("SELECT jsonb_agg(to_jsonb(v) - 'user_id') FROM server_reviews v WHERE user_id = $1").await?;

    let social = q("SELECT jsonb_build_object(
            'friend_lists', (SELECT jsonb_agg(jsonb_build_object('name', l.name, 'members', (SELECT jsonb_agg(m.user_id) FROM friend_list_members m WHERE m.list_id = l.id))) FROM friend_lists l WHERE l.user_id = $1),
            'private_names', (SELECT jsonb_agg(jsonb_build_object('user_id', target_id, 'name', name)) FROM private_names WHERE user_id = $1),
            'birthday', (SELECT jsonb_build_object('day', day, 'month', month) FROM birthdays WHERE user_id = $1),
            'stories', (SELECT jsonb_agg(to_jsonb(s) - 'file') FROM stories s WHERE s.user_id = $1),
            'quests', (SELECT jsonb_agg(to_jsonb(d) - 'user_id') FROM quest_done d WHERE d.user_id = $1),
            'hare', (SELECT hare FROM users WHERE id = $1),
            'hare_items', (SELECT jsonb_agg(h.code) FROM hare_items h WHERE h.user_id = $1),
            'stickers', (SELECT jsonb_agg(jsonb_build_object('name', e.name, 'url', e.url)) FROM emojis e WHERE e.owner_id = $1),
            'referrals', (SELECT jsonb_agg(r.created_at) FROM referrals r WHERE r.sponsor_id = $1))").fetch_one(db).await?;

    let archive = json!({
        "format": "velox-export-v1",
        "generated_at": chrono::Utc::now(),
        "note": "Les messages chiffrés de bout en bout sont exportés tels que stockés (chiffrés). Seuls vos appareils possèdent les clés.",
        "account": account,
        "profiles": profiles,
        "sessions": sessions,
        "login_history": logins,
        "relationships": relationships,
        "achievements": achievements,
        "servers": servers,
        "messages": messages,
        "bookmarks": bookmarks,
        "reports": reports,
        "flames": flames,
        "notifications": notifications,
        "identity": identity,
        "profile_cards": cards,
        "discord": discord,
        "server_reviews": reviews,
        "social": social,
    });
    let body = serde_json::to_vec_pretty(&archive).map_err(|_| AppError::internal())?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/json".to_string()),
            (header::CONTENT_DISPOSITION, format!("attachment; filename=\"velox-export-{}.json\"", u.id)),
        ],
        body,
    )
        .into_response())
}

#[derive(Deserialize)]
struct DeleteReq {
    password: String,
    /// Demander aussi aux sites connectés avec Zouplin Connect d'effacer leurs données.
    #[serde(default)]
    erase_sites: bool,
}

/// Suppression complète et définitive du compte (droit à l'effacement).
async fn delete_account(State(st): State<AppState>, u: AuthUser, Json(r): Json<DeleteReq>) -> ApiResult<Json<Value>> {
    if u.is_owner() {
        return Err(AppError::forbidden("Le compte fondateur ne peut pas être supprimé"));
    }
    let (hash,): (String,) = sqlx::query_as("SELECT password_hash FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    auth::check_own_password(&st, u.id, &r.password, &hash)?;
    crate::features::botapi::delete_owned_bots(&st, u.id).await?;
    crate::identity::before_account_delete(&st, u.id, r.erase_sites).await?;
    let mut tx = st.db.begin().await?;
    sqlx::query("DELETE FROM servers WHERE owner_id = $1 AND NOT is_official").bind(u.id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM users WHERE id = $1").bind(u.id).execute(&mut *tx).await?;
    tx.commit().await?;
    st.hub.disconnect_user(u.id);
    Ok(Json(json!({ "deleted": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn actions_de_masse_limitees_par_compte() {
        let db = PgPool::connect_lazy("postgres://test@127.0.0.1:1/test").unwrap();
        let g = ActionGuard::default();
        for _ in 0..6 {
            assert!(g.check(&db, 7, "friend").is_ok());
        }
        assert!(g.check(&db, 7, "friend").is_err(), "7e demande d'ami en une minute refusée");
        assert!(g.check(&db, 8, "friend").is_ok(), "un autre compte n'est pas touché");
        assert!(g.check(&db, 7, "join").is_ok(), "une autre action n'est pas touchée");
        assert!(g.check(&db, 7, "inconnue").is_ok());
    }
}
