use std::{env, path::PathBuf};

/// Taille maximale d'un corps de requête pour les routes d'envoi de fichiers (fixée au démarrage
/// d'après MAX_UPLOAD_MB). Les autres routes sont limitées à `JSON_BODY_LIMIT`.
pub static UPLOAD_BODY_LIMIT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(51 * 1024 * 1024);
pub const JSON_BODY_LIMIT: usize = 4 * 1024 * 1024;

/// Couche à poser sur une route d'envoi de fichiers.
pub fn upload_body_limit() -> axum::extract::DefaultBodyLimit {
    axum::extract::DefaultBodyLimit::max(UPLOAD_BODY_LIMIT.load(std::sync::atomic::Ordering::Relaxed))
}

use serde_json::{json, Value};

/// Configuration lue depuis les variables d'environnement (fichier `.env` en développement).
#[derive(Clone, Debug)]
pub struct Config {
    pub database_url: String,
    pub bind_addr: String,
    pub public_url: String,
    pub trust_proxy: bool,
    /// Adresses exactes des proxys (TRUSTED_PROXIES, séparées par des virgules). Vide : tout le réseau privé.
    pub trusted_proxies: Vec<std::net::IpAddr>,
    pub turnstile_site_key: String,
    pub turnstile_secret: String,
    /// Envoi d'e-mails par Resend (clé API) ; vide = envoi désactivé.
    pub resend_api_key: String,
    /// Expéditeur des e-mails, par ex. « Zouplin <noreply@velox-panel.org> ».
    pub mail_from: String,
    /// Clé AES-256 (32 octets) pour chiffrer au repos les secrets TOTP.
    pub secret_key: [u8; 32],
    pub media_dir: PathBuf,
    pub web_dist: Option<PathBuf>,
    pub max_upload_mb: usize,
    pub translate_url: Option<String>,
    pub translate_api_key: Option<String>,
    pub transcribe_url: Option<String>,
    pub tenor_api_key: Option<String>,
    pub giphy_api_key: Option<String>,
    pub klipy_api_key: Option<String>,
    pub ice_servers: Value,
    pub cors_origins: Vec<String>,
    /// Contact VAPID (Web Push) : `mailto:` ou URL https.
    pub vapid_subject: String,
    /// Relais média (SFU) pour les salons vocaux des serveurs.
    pub sfu_enabled: bool,
    /// Port UDP unique du SFU (multiplexé).
    pub sfu_udp_port: u16,
    /// Adresse IP publique annoncée par le SFU (serveur derrière un NAT / Docker).
    pub sfu_public_ip: Option<String>,
    /// Serveurs TURN (`turn:hote:3478`, …) et secret partagé (identifiants temporaires, RFC « TURN REST »).
    pub turn_urls: Vec<String>,
    pub turn_secret: Option<String>,
    /// Import de serveurs Discord : jeton du bot (secret, jamais envoyé aux clients) et ID de l'application.
    pub discord_bot_token: Option<String>,
    pub discord_client_id: String,
    /// API Discord (modifiable seulement pour les tests locaux).
    pub discord_api: String,
    /// Connexion « Se connecter avec Discord » pour prouver la propriété (secret OAuth2 de l'application).
    pub discord_client_secret: Option<String>,
    /// CDN des images Discord (emojis, stickers ; modifiable seulement pour les tests locaux).
    pub discord_cdn: String,
    /// Adresse de retour OAuth2, à déclarer sur le portail Discord (par défaut PUBLIC_URL/api/discord-import/oauth/callback).
    pub discord_redirect_uri: String,
    /// Autorisations demandées pour lier un compte Discord (« Se connecter au compte » sur l'activité).
    pub discord_link_scopes: String,
    /// Zouplin Connect : clés privées RSA (PEM PKCS#8), séparées par des virgules. La première signe,
    /// les suivantes restent publiées pendant une rotation. Vide : Zouplin Connect est désactivé.
    pub identity_keys: Vec<PathBuf>,
    /// Essais locaux seulement : autorise les notifications vers localhost (ignoré si PUBLIC_URL n'est pas local).
    pub identity_test_local: bool,
    /// Empreintes SHA-256 du certificat de l'application Android (publiques), pour les clés d'accès et les liens.
    pub android_certs: Vec<String>,
    /// Origines acceptées en plus du site pour les clés d'accès (application Android).
    pub passkey_origins: Vec<String>,
}

fn opt(name: &str) -> Option<String> {
    env::var(name).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let key_hex = opt("SERVER_SECRET_KEY")
            .ok_or_else(|| anyhow::anyhow!("SERVER_SECRET_KEY manquant (64 caractères hexadécimaux)"))?;
        let key_bytes = hex::decode(&key_hex)?;
        if key_bytes.len() != 32 {
            anyhow::bail!("SERVER_SECRET_KEY doit faire 32 octets (64 caractères hex)");
        }
        let mut secret_key = [0u8; 32];
        secret_key.copy_from_slice(&key_bytes);

        let ice_servers = opt("ICE_SERVERS")
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_else(|| json!([{ "urls": ["stun:stun.l.google.com:19302"] }]));

        // Certificat public de l'application Android officielle, lisible dans chaque APK.
        let android_certs: Vec<String> = opt("ANDROID_CERT_SHA256").unwrap_or_else(|| "68:4B:78:6A:56:39:24:EA:C4:34:97:E2:FC:5E:32:D5:12:33:74:DF:32:7C:54:2B:74:5A:2E:A0:F3:C8:97:66".into()).split(',').map(|c| c.trim().to_uppercase()).filter(|c| !c.is_empty()).collect();
        let passkey_origins = android_certs
            .iter()
            .filter_map(|c| hex::decode(c.replace(':', "")).ok().filter(|b| b.len() == 32))
            .map(|b| format!("android:apk-key-hash:{}", base64::Engine::encode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, b)))
            .collect();

        Ok(Self {
            android_certs,
            passkey_origins,
            database_url: opt("DATABASE_URL").ok_or_else(|| anyhow::anyhow!("DATABASE_URL manquant"))?,
            bind_addr: opt("BIND_ADDR").unwrap_or_else(|| "127.0.0.1:8080".into()),
            public_url: opt("PUBLIC_URL").unwrap_or_else(|| "http://localhost:5173".into()),
            trust_proxy: opt("TRUST_PROXY").map(|v| v == "true" || v == "1").unwrap_or(false),
            trusted_proxies: opt("TRUSTED_PROXIES")
                .unwrap_or_default()
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.parse::<std::net::IpAddr>().map(|ip| ip.to_canonical()).map_err(|_| anyhow::anyhow!("TRUSTED_PROXIES : adresse IP invalide « {s} »")))
                .collect::<Result<_, _>>()?,
            turnstile_site_key: opt("TURNSTILE_SITE_KEY").unwrap_or_default(),
            turnstile_secret: opt("TURNSTILE_SECRET").unwrap_or_default(),
            resend_api_key: opt("RESEND_API_KEY").unwrap_or_default(),
            mail_from: opt("MAIL_FROM").unwrap_or_else(|| "Zouplin <noreply@velox-panel.org>".into()),
            secret_key,
            media_dir: PathBuf::from(opt("MEDIA_DIR").unwrap_or_else(|| "./data/media".into())),
            web_dist: opt("WEB_DIST").map(PathBuf::from),
            identity_keys: opt("IDENTITY_KEY_FILE").map(|s| s.split(',').map(|p| PathBuf::from(p.trim())).collect()).unwrap_or_default(),
            identity_test_local: opt("IDENTITY_TEST_LOCAL").is_some_and(|v| v == "1"),
            max_upload_mb: opt("MAX_UPLOAD_MB").and_then(|v| v.parse().ok()).unwrap_or(50),
            translate_url: opt("TRANSLATE_URL"),
            translate_api_key: opt("TRANSLATE_API_KEY"),
            transcribe_url: opt("TRANSCRIBE_URL"),
            tenor_api_key: opt("TENOR_API_KEY"),
            giphy_api_key: opt("GIPHY_API_KEY"),
            klipy_api_key: opt("KLIPY_API_KEY"),
            ice_servers,
            cors_origins: opt("CORS_ORIGINS")
                .map(|s| s.split(',').map(|x| x.trim().to_string()).collect())
                .unwrap_or_default(),
            vapid_subject: opt("VAPID_SUBJECT").unwrap_or_else(|| "mailto:admin@velox-panel.org".into()),
            sfu_enabled: opt("SFU_ENABLED").map(|v| v != "false" && v != "0").unwrap_or(true),
            sfu_udp_port: opt("SFU_UDP_PORT").and_then(|v| v.parse().ok()).unwrap_or(50000),
            sfu_public_ip: opt("SFU_PUBLIC_IP"),
            turn_urls: opt("TURN_URLS").map(|s| s.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect()).unwrap_or_default(),
            turn_secret: opt("TURN_SECRET"),
            discord_bot_token: opt("DISCORD_IMPORT_BOT_TOKEN"),
            // Application Discord « Zouplin » (aussi utilisée pour la présence « Joue à Zouplin »).
            discord_client_id: opt("DISCORD_IMPORT_CLIENT_ID").unwrap_or_else(|| "1580660201009315916".into()),
            discord_api: opt("DISCORD_API_BASE").unwrap_or_else(|| "https://discord.com/api/v10".into()),
            discord_client_secret: opt("DISCORD_IMPORT_CLIENT_SECRET"),
            discord_cdn: opt("DISCORD_CDN_BASE").unwrap_or_else(|| "https://cdn.discordapp.com".into()),
            discord_link_scopes: opt("DISCORD_LINK_SCOPES").unwrap_or_else(|| "identify openid sdk.social_layer_presence".into()),
            discord_redirect_uri: opt("DISCORD_IMPORT_REDIRECT_URI").unwrap_or_else(|| {
                format!("{}/api/discord-import/oauth/callback", opt("PUBLIC_URL").unwrap_or_else(|| "http://localhost:5173".into()).trim_end_matches('/'))
            }),
        })
    }
}
