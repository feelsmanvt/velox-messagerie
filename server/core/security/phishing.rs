//! Analyse heuristique des liens partagés (anti-phishing).

use serde::Serialize;
use url::Url;

#[derive(Serialize)]
pub struct LinkVerdict {
    pub url: String,
    pub host: String,
    /// "safe" | "suspicious" | "dangerous"
    pub risk: &'static str,
    pub reasons: Vec<String>,
}

const BLOCKLIST: &str = include_str!("phishing_blocklist.txt");

/// Marques souvent imitées et leurs domaines officiels.
const BRANDS: &[(&str, &[&str])] = &[
    ("zouplin", &["velox-panel.org"]),
    ("velox", &["velox-panel.org"]),
    ("discord", &["discord.com", "discord.gg", "discordapp.com", "discord.media", "discordapp.net"]),
    ("steam", &["steampowered.com", "steamcommunity.com", "steamstatic.com"]),
    ("paypal", &["paypal.com", "paypal.me"]),
    ("google", &["google.com", "google.fr", "googleusercontent.com", "gstatic.com", "youtube.com"]),
    ("microsoft", &["microsoft.com", "live.com", "office.com", "microsoftonline.com"]),
    ("apple", &["apple.com", "icloud.com"]),
    ("amazon", &["amazon.com", "amazon.fr", "amazonaws.com"]),
    ("netflix", &["netflix.com"]),
    ("binance", &["binance.com"]),
    ("metamask", &["metamask.io"]),
    ("epicgames", &["epicgames.com"]),
    ("instagram", &["instagram.com"]),
    ("facebook", &["facebook.com", "fb.com"]),
];

const SUSPICIOUS_TLDS: &[&str] = &[
    "zip", "mov", "xyz", "top", "tk", "ml", "ga", "cf", "gq", "click", "country", "loan", "work", "rest", "cam",
];
const SHORTENERS: &[&str] = &["bit.ly", "tinyurl.com", "t.co", "goo.gl", "is.gd", "cutt.ly", "rb.gy", "shorturl.at"];
const BAIT_WORDS: &[&str] = &["free-nitro", "nitro-gift", "gift", "airdrop", "claim", "verify-account", "login-verify", "wallet-connect"];

fn ends_with_domain(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

pub fn analyze(raw: &str) -> LinkVerdict {
    let mut reasons = Vec::new();
    let mut score = 0u32;

    let parsed = match Url::parse(raw.trim()) {
        Ok(u) => u,
        Err(_) => {
            return LinkVerdict {
                url: raw.to_string(),
                host: String::new(),
                risk: "suspicious",
                reasons: vec!["Adresse mal formée".into()],
            }
        }
    };
    let host = parsed.host_str().unwrap_or("").to_lowercase();

    if !matches!(parsed.scheme(), "http" | "https") {
        score += 3;
        reasons.push(format!("Protocole inhabituel : {}", parsed.scheme()));
    }
    if parsed.scheme() == "http" {
        score += 1;
        reasons.push("Connexion non chiffrée (http)".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        score += 3;
        reasons.push("Identifiants cachés dans l'adresse (@)".into());
    }
    if matches!(parsed.host(), Some(url::Host::Ipv4(_)) | Some(url::Host::Ipv6(_))) {
        score += 2;
        reasons.push("Adresse IP brute au lieu d'un nom de domaine".into());
    }
    if host.split('.').any(|l| l.starts_with("xn--")) {
        score += 2;
        reasons.push("Nom de domaine internationalisé (risque d'homographe)".into());
    }
    if host.split('.').count() > 5 {
        score += 1;
        reasons.push("Nombre anormal de sous-domaines".into());
    }
    if let Some(tld) = host.rsplit('.').next() {
        if SUSPICIOUS_TLDS.contains(&tld) {
            score += 1;
            reasons.push(format!("Extension de domaine souvent abusée (.{tld})"));
        }
    }
    if SHORTENERS.iter().any(|s| ends_with_domain(&host, s)) {
        score += 1;
        reasons.push("Lien raccourci : destination réelle masquée".into());
    }
    let full = raw.to_lowercase();
    if BAIT_WORDS.iter().any(|w| full.contains(w)) {
        score += 1;
        reasons.push("Contient des termes d'appât fréquents (cadeau, vérification…)".into());
    }
    for (brand, official) in BRANDS {
        let squashed = host.replace(['-', '.'], "");
        if squashed.contains(brand) && !official.iter().any(|d| ends_with_domain(&host, d)) {
            score += 3;
            reasons.push(format!("Imite la marque « {brand} » sans être un domaine officiel"));
        }
    }
    for line in BLOCKLIST.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
        if ends_with_domain(&host, &line.to_lowercase()) {
            score += 10;
            reasons.push("Domaine présent dans la liste noire Zouplin".into());
        }
    }

    let risk = match score {
        0 => "safe",
        1..=2 => "suspicious",
        _ => "dangerous",
    };
    LinkVerdict { url: parsed.to_string(), host, risk, reasons }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verdicts() {
        assert_eq!(analyze("https://chat.velox-panel.org/x").risk, "safe");
        assert_eq!(analyze("https://discord-gift-nitro.xyz/claim").risk, "dangerous");
        assert_eq!(analyze("http://192.168.1.2/login").risk, "dangerous");
        assert_eq!(analyze("https://bit.ly/abc").risk, "suspicious");
    }
}
