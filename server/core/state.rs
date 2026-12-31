use std::{
    ops::Deref,
    sync::{
        atomic::{AtomicBool, AtomicU64},
        Arc,
    },
    time::Instant,
};

use dashmap::DashMap;
use serde_json::Value;
use sqlx::PgPool;
use tokio::sync::RwLock;

use crate::{
    config::Config,
    notifications::Hub,
    security::{LoginGuard, SpamGuard},
    sfu::Sfu,
    voice::VoiceRooms,
};

#[derive(Clone)]
pub struct AppState(pub Arc<Inner>);

pub struct MfaTicket {
    pub user_id: i64,
    pub client: String,
    pub device: String,
    pub created: Instant,
    pub attempts: u32,
    /// Étape attendue : "totp" (application 2FA), "email" (code de connexion reçu par e-mail)
    /// ou "verify" (vérification de l'adresse e-mail).
    pub kind: &'static str,
}

impl MfaTicket {
    /// Un code TOTP change toutes les 30 s ; un code e-mail reste valable 15 min.
    pub fn ttl_secs(&self) -> u64 {
        if self.kind == "totp" { 300 } else { 900 }
    }
}

pub struct Inner {
    pub db: PgPool,
    pub cfg: Config,
    pub hub: Hub,
    pub voice: VoiceRooms,
    pub spam: SpamGuard,
    pub actions: crate::security::ActionGuard,
    pub login_guard: LoginGuard,
    pub rate_limiter: crate::security::ratelimit::RateLimiter,
    pub mfa_tickets: DashMap<String, MfaTicket>,
    pub http: reqwest::Client,
    pub gif_cache: DashMap<String, (Instant, Value)>,
    /// Import Discord : (compte Zouplin, serveur Discord) dont la propriété a été prouvée par la connexion Discord.
    pub discord_verified: DashMap<(i64, String), Instant>,
    pub started: Instant,
    pub messages_since_start: AtomicU64,
    pub maintenance: AtomicBool,
    pub maintenance_message: RwLock<String>,
    /// Relais média des salons vocaux (absent si désactivé ou si le port UDP est indisponible).
    pub sfu: once_cell::sync::OnceCell<Arc<Sfu>>,
}

impl Deref for AppState {
    type Target = Inner;
    fn deref(&self) -> &Inner {
        &self.0
    }
}

impl AppState {
    pub fn new(db: PgPool, cfg: Config) -> Self {
        let http = reqwest::Client::builder()
            .user_agent("Zouplin-Server/0.1")
            .timeout(std::time::Duration::from_secs(60))
            .build()
            .expect("client HTTP");
        Self(Arc::new(Inner {
            db,
            cfg,
            hub: Hub::default(),
            voice: VoiceRooms::default(),
            spam: SpamGuard::default(),
            actions: Default::default(),
            login_guard: LoginGuard::default(),
            rate_limiter: Default::default(),
            mfa_tickets: DashMap::new(),
            http,
            gif_cache: DashMap::new(),
            discord_verified: DashMap::new(),
            started: Instant::now(),
            messages_since_start: AtomicU64::new(0),
            maintenance: AtomicBool::new(false),
            maintenance_message: RwLock::new(String::new()),
            sfu: once_cell::sync::OnceCell::new(),
        }))
    }
}
