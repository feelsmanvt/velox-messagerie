//! Web Push (notifications quand aucune application Zouplin n'est ouverte).
//!
//! * Chiffrement du contenu : RFC 8291 (`aes128gcm`, ECDH P-256 + HKDF-SHA256).
//! * Authentification du serveur : VAPID (RFC 8292), jeton JWT ES256.
//! * La clé VAPID est dérivée de `SERVER_SECRET_KEY` : stable sans stockage supplémentaire.
//! * Les messages chiffrés de bout en bout ne sont jamais lisibles : la notification indique
//!   seulement « Nouveau message privé ». Les aperçus de messages publics ne sont inclus que si
//!   l'utilisateur a activé « Aperçu du contenu ».
//! * Seuls les services de push des navigateurs connus sont contactés (pas de SSRF).

use aes_gcm::{aead::Aead, Aes128Gcm, KeyInit, Nonce};
use axum::{
    extract::State,
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use hkdf::Hkdf;
use once_cell::sync::OnceCell;
use p256::{
    ecdh::EphemeralSecret,
    ecdsa::{signature::Signer, Signature, SigningKey},
    elliptic_curve::sec1::ToEncodedPoint,
    PublicKey, SecretKey,
};
use rand::RngCore;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::Sha256;

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/push/vapid-key", get(vapid_key))
        .route("/me/push", post(subscribe).delete(unsubscribe))
        .route("/me/push/test", post(test_push))
}

// ------------------------------------------------------------------ Clé VAPID

struct Vapid {
    signing: SigningKey,
    /// Clé publique non compressée (65 octets) en base64url.
    public_b64: String,
}

static VAPID: OnceCell<Vapid> = OnceCell::new();

fn vapid(st: &AppState) -> &'static Vapid {
    VAPID.get_or_init(|| {
        let hk = Hkdf::<Sha256>::new(Some(b"velox-vapid-v1"), &st.cfg.secret_key);
        let mut counter = 0u8;
        loop {
            let mut okm = [0u8; 32];
            hk.expand(&[b"vapid-key".as_slice(), &[counter]].concat(), &mut okm).expect("longueur HKDF");
            if let Ok(sk) = SecretKey::from_slice(&okm) {
                let public = sk.public_key().to_encoded_point(false);
                return Vapid { signing: SigningKey::from(sk), public_b64: B64.encode(public.as_bytes()) };
            }
            counter += 1;
        }
    })
}

async fn vapid_key(State(st): State<AppState>) -> Json<Value> {
    Json(json!({ "public_key": vapid(&st).public_b64 }))
}

// ------------------------------------------------------------------ Abonnements

/// Services de push autorisés (Chrome/Edge/Opera, Firefox, Safari, Windows).
fn allowed_endpoint(endpoint: &str) -> bool {
    let Ok(u) = url::Url::parse(endpoint) else { return false };
    if u.scheme() != "https" {
        return false;
    }
    let host = u.host_str().unwrap_or("").to_ascii_lowercase();
    host == "fcm.googleapis.com"
        || host == "updates.push.services.mozilla.com"
        || host == "web.push.apple.com"
        || host.ends_with(".push.apple.com")
        || host.ends_with(".notify.windows.com")
        || host.ends_with(".push.services.mozilla.com")
}

#[derive(Deserialize)]
struct SubKeys {
    p256dh: String,
    auth: String,
}

#[derive(Deserialize)]
struct SubscribeReq {
    endpoint: String,
    keys: SubKeys,
}

async fn subscribe(State(st): State<AppState>, u: AuthUser, headers: axum::http::HeaderMap, Json(r): Json<SubscribeReq>) -> ApiResult<Json<Value>> {
    if r.endpoint.len() > 1024 || !allowed_endpoint(&r.endpoint) {
        return Err(AppError::bad_request("Service de notification non pris en charge"));
    }
    let p256dh = B64.decode(r.keys.p256dh.trim_end_matches('=')).map_err(|_| AppError::bad_request("Clé invalide"))?;
    let auth = B64.decode(r.keys.auth.trim_end_matches('=')).map_err(|_| AppError::bad_request("Clé invalide"))?;
    if PublicKey::from_sec1_bytes(&p256dh).is_err() || auth.len() != 16 {
        return Err(AppError::bad_request("Clés d'abonnement invalides"));
    }
    let ua: String = headers
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .chars()
        .take(200)
        .collect();
    sqlx::query(
        "INSERT INTO push_subscriptions (user_id, session_id, endpoint, p256dh, auth, user_agent) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, session_id = EXCLUDED.session_id,
            p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent",
    )
    .bind(u.id)
    .bind(u.session_id)
    .bind(&r.endpoint)
    .bind(B64.encode(&p256dh))
    .bind(B64.encode(&auth))
    .bind(ua)
    .execute(&st.db)
    .await?;
    // 20 navigateurs par compte : les plus anciens abonnements partent.
    sqlx::query("DELETE FROM push_subscriptions WHERE user_id = $1 AND id NOT IN (SELECT id FROM push_subscriptions WHERE user_id = $1 ORDER BY (endpoint = $2) DESC, id DESC LIMIT 20)")
        .bind(u.id)
        .bind(&r.endpoint)
        .execute(&st.db)
        .await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct UnsubscribeReq {
    endpoint: String,
}

async fn unsubscribe(State(st): State<AppState>, u: AuthUser, Json(r): Json<UnsubscribeReq>) -> ApiResult<Json<Value>> {
    sqlx::query("DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2").bind(u.id).bind(&r.endpoint).execute(&st.db).await?;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ Contenu des notifications

/// Contenu d'une notification persistante (`notify`). `preview` n'est affiché qu'avec l'accord de l'utilisateur.
pub fn notification_payload(kind: &str, d: &Value) -> Value {
    let s = |k: &str| d[k].as_str().unwrap_or("").to_string();
    let (title, body) = match kind {
        "friend_request" => ("Demande d'ami".to_string(), format!("{} vous a envoyé une demande d'ami", s("username"))),
        "server_invite" => ("Invitation".to_string(), format!("{} vous invite sur « {} »", s("username"), s("server_name"))),
        "friend_accepted" => ("Nouvel ami".to_string(), format!("{} a accepté votre demande d'ami", s("username"))),
        "mention" => (s("author"), "Vous a mentionné".to_string()),
        "reply" => (s("author"), "A répondu à votre message".to_string()),
        "flame_proposal" => ("🔥 Flamme".to_string(), format!("{} vous propose une flamme", s("username"))),
        "flame_lost" => ("💀 Flamme perdue".to_string(), "La conversation est gelée pendant 24 h".to_string()),
        "event_reminder" => ("📅 Événement".to_string(), format!("« {} » commence bientôt", s("title"))),
        "achievement" => ("🏆 Succès débloqué".to_string(), d["name"].as_str().unwrap_or("Nouveau succès").to_string()),
        "scheduled_failed" => ("Message programmé".to_string(), "Le message n'a pas pu être envoyé".to_string()),
        "reminder" => (
            "⏰ Rappel".to_string(),
            if !s("note").is_empty() { s("note") } else if !s("preview").is_empty() { s("preview") } else { "Vous aviez demandé un rappel sur ce message".to_string() },
        ),
        "nudge" => ("Toujours pas de réponse".to_string(), "Vous vouliez relancer cette conversation".to_string()),
        "task_assigned" => ("Nouvelle tâche".to_string(), format!("{} vous a confié « {} »", s("username"), s("title"))),
        "task_due" => ("Tâche à terminer".to_string(), format!("« {} » est à rendre {}", s("title"), if d["today"] == true { "aujourd'hui" } else { "demain" })),
        "warn" => (format!("⚠️ Avertissement : {}", s("server_name")), s("reason")),
        "banned" => (s("server_name"), if s("reason").is_empty() { "Vous avez été banni de ce serveur".to_string() } else { format!("Vous avez été banni de ce serveur : {}", s("reason")) }),
        "birthday" => ("Anniversaire".to_string(), format!("C'est l'anniversaire de {} aujourd'hui", s("username"))),
        "quest" => ("Quête terminée".to_string(), s("title")),
        "referral" => ("Parrainage".to_string(), format!("{} s'est inscrit avec votre lien", s("username"))),
        "players_soon" => ("Partie bientôt".to_string(), format!("« {} » commence dans quelques minutes", s("title"))),
        "reviewed" => (
            if d["accepted"] == true { "Proposition acceptée".to_string() } else { "Proposition refusée".to_string() },
            s("title"),
        ),
        "loan" => (
            "Prêt".to_string(),
            match d["what"].as_str().unwrap_or("") {
                "new" => format!("{} vous a prêté « {} »", s("username"), s("item")),
                "ping" => format!("{} vous rappelle de rendre « {} »", s("username"), s("item")),
                "due_mine" => format!("« {} » doit vous être rendu bientôt", s("item")),
                _ => format!("« {} » est à rendre bientôt", s("item")),
            },
        ),
        "server_notice" => (s("server_name"), s("text")),
        "pause_chat" => ("Compte en pause".to_string(), s("text")),
        "identity" => ("Zouplin Connect".to_string(), s("text")),
        "new_login" => ("Nouvelle connexion à votre compte".to_string(), format!("{}, {}. Si c'était vous, vous n'avez rien à faire.", s("device"), s("place"))),
        "gift" => ("🎁 Cadeau de l'équipe Zouplin".to_string(), format!("Vous avez reçu : {}", s("name"))),
        _ => ("Zouplin".to_string(), "Nouvelle notification".to_string()),
    };
    json!({
        "title": title,
        "body": body,
        "preview": d["preview"],
        "kind": kind,
        "channel_id": d["channel_id"],
        "server_id": d["server_id"],
        "tag": d["channel_id"].as_i64().map(|c| format!("velox-ch-{c}")).unwrap_or_else(|| format!("velox-{kind}")),
    })
}

// ------------------------------------------------------------------ Envoi

/// Envoie la notification aux utilisateurs qui n'ont aucune application Zouplin ouverte.
/// Non bloquant : l'envoi se fait dans une tâche de fond.
pub fn push_users(st: &AppState, users: &[i64], payload: Value) {
    let targets: Vec<i64> = users.iter().copied().filter(|u| *u > 0 && !st.hub.has_foreground(*u)).collect();
    if targets.is_empty() {
        return;
    }
    let st = st.clone();
    tokio::spawn(async move {
        let rows: Vec<(i64, i64, String, String, String, bool, bool, bool)> = match sqlx::query_as(
            "SELECT p.id, p.user_id, p.endpoint, p.p256dh, p.auth,
                    (u.settings->'showPreviews') IS DISTINCT FROM 'false'::jsonb AND (u.settings->'privacyMode') IS DISTINCT FROM 'true'::jsonb,
                    (u.settings->'desktopNotifications') IS DISTINCT FROM 'false'::jsonb AND u.status <> 'dnd' AND NOT velox_in_dnd(u.settings, u.timezone)
                    AND NOT coalesce(u.settings->'mutedChannels' @> to_jsonb($2::bigint), false),
                    coalesce(u.settings->'maskedDms' @> to_jsonb($2::bigint), false)
             FROM push_subscriptions p
             JOIN users u ON u.id = p.user_id
             JOIN sessions s ON s.id = p.session_id AND NOT s.revoked
             WHERE p.user_id = ANY($1)",
        )
        .bind(&targets)
        .bind(payload["channel_id"].as_i64().unwrap_or(0))
        .fetch_all(&st.db)
        .await
        {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!("web push : lecture des abonnements impossible : {e}");
                return;
            }
        };
        for (id, uid, endpoint, p256dh, auth, previews, wanted, masked) in rows {
            if !wanted {
                continue;
            }
            // Discussion masquée : ni nom, ni photo, ni contenu, ni conversation.
            let mut p = if masked { json!({ "title": "Zouplin", "body": if payload["kind"] == "call" { "Appel entrant" } else { "Nouveau message" }, "tag": "velox-masked" }) } else { payload.clone() };
            // Message chiffré : on ne garde que la clé enveloppée de ce destinataire (taille d'un
            // push limitée à 4 Ko) ; sans aperçu autorisé, l'enveloppe n'est pas transmise du tout.
            if let Some(e) = p.get_mut("e2ee").and_then(Value::as_object_mut) {
                let mine = e.get("keys").and_then(|k| k.get(uid.to_string())).cloned();
                e.remove("keys");
                match mine {
                    Some(k) if previews => {
                        e.insert("key".into(), k);
                        e.insert("recipient".into(), json!(uid));
                    }
                    _ => {
                        p.as_object_mut().map(|o| o.remove("e2ee"));
                    }
                }
            }
            if p.to_string().len() > 3000 {
                p.as_object_mut().map(|o| o.remove("e2ee"));
            }
            if previews {
                if let Some(pv) = p["preview"].as_str().filter(|s| !s.is_empty()).map(str::to_string) {
                    p["body"] = json!(pv);
                }
            }
            if let Some(o) = p.as_object_mut() {
                o.remove("preview");
            }
            match send_one(&st, &endpoint, &p256dh, &auth, &p.to_string()).await {
                Ok(SendResult::Gone) => {
                    let _ = sqlx::query("DELETE FROM push_subscriptions WHERE id = $1").bind(id).execute(&st.db).await;
                }
                Ok(SendResult::Sent) => {
                    let _ = sqlx::query("UPDATE push_subscriptions SET last_used = now() WHERE id = $1").bind(id).execute(&st.db).await;
                }
                Err(e) => tracing::debug!("web push : échec d'envoi : {e}"),
            }
        }
    });
}

/// Notification de test envoyée à tous les navigateurs abonnés de l'utilisateur, même si une
/// application Zouplin est ouverte. Réponse synchrone pour diagnostiquer la chaîne Web Push.
async fn test_push(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let rows: Vec<(i64, String, String, String)> = sqlx::query_as(
        "SELECT p.id, p.endpoint, p.p256dh, p.auth FROM push_subscriptions p
         JOIN sessions s ON s.id = p.session_id AND NOT s.revoked
         WHERE p.user_id = $1",
    )
    .bind(u.id)
    .fetch_all(&st.db)
    .await?;
    if rows.is_empty() {
        return Err(AppError::bad_request("Aucun navigateur abonné : autorisez les notifications puis réessayez"));
    }
    let payload = json!({
        "title": "Zouplin", "body": "Notification de test : le Web Push fonctionne.",
        "kind": "test", "channel_id": null, "server_id": null, "tag": "velox-test", "force": true,
    })
    .to_string();
    let (mut sent, mut removed, mut errors) = (0, 0, Vec::new());
    for (id, endpoint, p256dh, auth) in rows {
        match send_one(&st, &endpoint, &p256dh, &auth, &payload).await {
            Ok(SendResult::Sent) => {
                sent += 1;
                let _ = sqlx::query("UPDATE push_subscriptions SET last_used = now() WHERE id = $1").bind(id).execute(&st.db).await;
            }
            Ok(SendResult::Gone) => {
                removed += 1;
                let _ = sqlx::query("DELETE FROM push_subscriptions WHERE id = $1").bind(id).execute(&st.db).await;
            }
            Err(e) => errors.push(e.to_string()),
        }
    }
    Ok(Json(json!({ "sent": sent, "removed": removed, "errors": errors })))
}

enum SendResult {
    Sent,
    Gone,
}

async fn send_one(st: &AppState, endpoint: &str, p256dh: &str, auth: &str, payload: &str) -> anyhow::Result<SendResult> {
    if !allowed_endpoint(endpoint) {
        return Ok(SendResult::Gone);
    }
    let ua_public = B64.decode(p256dh)?;
    let auth_secret = B64.decode(auth)?;
    let body = encrypt(&ua_public, &auth_secret, payload.as_bytes())?;

    let url = url::Url::parse(endpoint)?;
    let audience = format!("{}://{}", url.scheme(), url.host_str().unwrap_or_default());
    let v = vapid(st);
    let jwt = vapid_jwt(&v.signing, &audience, &st.cfg.vapid_subject)?;

    let res = st
        .http
        .post(endpoint)
        .header("Content-Encoding", "aes128gcm")
        .header("Content-Type", "application/octet-stream")
        .header("TTL", "86400")
        .header("Urgency", "high")
        .header("Authorization", format!("vapid t={jwt}, k={}", v.public_b64))
        .body(body)
        .send()
        .await?;
    match res.status().as_u16() {
        200..=299 => Ok(SendResult::Sent),
        404 | 410 => Ok(SendResult::Gone),
        s => anyhow::bail!("service de push : statut {s}"),
    }
}

fn vapid_jwt(key: &SigningKey, audience: &str, subject: &str) -> anyhow::Result<String> {
    let header = B64.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
    let exp = chrono::Utc::now().timestamp() + 12 * 3600;
    let claims = B64.encode(json!({ "aud": audience, "exp": exp, "sub": subject }).to_string());
    let signing_input = format!("{header}.{claims}");
    let sig: Signature = key.sign(signing_input.as_bytes());
    Ok(format!("{signing_input}.{}", B64.encode(sig.to_bytes())))
}

/// Chiffrement RFC 8291 (un seul enregistrement `aes128gcm`).
fn encrypt(ua_public: &[u8], auth_secret: &[u8], plaintext: &[u8]) -> anyhow::Result<Vec<u8>> {
    if plaintext.len() > 3800 {
        anyhow::bail!("contenu trop long");
    }
    let ua_key = PublicKey::from_sec1_bytes(ua_public)?;
    let as_secret = EphemeralSecret::random(&mut rand::rngs::OsRng);
    let as_public = as_secret.public_key().to_encoded_point(false);
    let shared = as_secret.diffie_hellman(&ua_key);

    // IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info\0" || ua_public || as_public)
    let mut key_info = b"WebPush: info\0".to_vec();
    key_info.extend_from_slice(ua_public);
    key_info.extend_from_slice(as_public.as_bytes());
    let mut ikm = [0u8; 32];
    Hkdf::<Sha256>::new(Some(auth_secret), shared.raw_secret_bytes().as_slice())
        .expand(&key_info, &mut ikm)
        .map_err(|_| anyhow::anyhow!("HKDF"))?;

    let mut salt = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    let hk = Hkdf::<Sha256>::new(Some(&salt), &ikm);
    let mut cek = [0u8; 16];
    let mut nonce = [0u8; 12];
    hk.expand(b"Content-Encoding: aes128gcm\0", &mut cek).map_err(|_| anyhow::anyhow!("HKDF"))?;
    hk.expand(b"Content-Encoding: nonce\0", &mut nonce).map_err(|_| anyhow::anyhow!("HKDF"))?;

    let mut padded = plaintext.to_vec();
    padded.push(0x02); // délimiteur du dernier enregistrement
    let cipher = Aes128Gcm::new_from_slice(&cek)?;
    let ct = cipher.encrypt(Nonce::from_slice(&nonce), padded.as_slice()).map_err(|_| anyhow::anyhow!("AES-GCM"))?;

    let mut out = Vec::with_capacity(16 + 4 + 1 + 65 + ct.len());
    out.extend_from_slice(&salt);
    out.extend_from_slice(&4096u32.to_be_bytes());
    out.push(as_public.as_bytes().len() as u8);
    out.extend_from_slice(as_public.as_bytes());
    out.extend_from_slice(&ct);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdh::diffie_hellman;

    /// Vérifie le chiffrement en le déchiffrant comme le ferait un navigateur.
    #[test]
    fn rfc8291_roundtrip() {
        let ua_secret = SecretKey::random(&mut rand::rngs::OsRng);
        let ua_public = ua_secret.public_key().to_encoded_point(false);
        let mut auth = [0u8; 16];
        rand::rngs::OsRng.fill_bytes(&mut auth);
        let msg = br#"{"title":"Test","body":"Bonjour"}"#;
        let body = encrypt(ua_public.as_bytes(), &auth, msg).unwrap();

        let salt = &body[..16];
        assert_eq!(u32::from_be_bytes(body[16..20].try_into().unwrap()), 4096);
        let idlen = body[20] as usize;
        let as_public = &body[21..21 + idlen];
        let ct = &body[21 + idlen..];

        let shared = diffie_hellman(ua_secret.to_nonzero_scalar(), PublicKey::from_sec1_bytes(as_public).unwrap().as_affine());
        let mut info = b"WebPush: info\0".to_vec();
        info.extend_from_slice(ua_public.as_bytes());
        info.extend_from_slice(as_public);
        let mut ikm = [0u8; 32];
        Hkdf::<Sha256>::new(Some(&auth), shared.raw_secret_bytes().as_slice()).expand(&info, &mut ikm).unwrap();
        let hk = Hkdf::<Sha256>::new(Some(salt), &ikm);
        let (mut cek, mut nonce) = ([0u8; 16], [0u8; 12]);
        hk.expand(b"Content-Encoding: aes128gcm\0", &mut cek).unwrap();
        hk.expand(b"Content-Encoding: nonce\0", &mut nonce).unwrap();
        let pt = Aes128Gcm::new_from_slice(&cek).unwrap().decrypt(Nonce::from_slice(&nonce), ct).unwrap();
        assert_eq!(&pt[..pt.len() - 1], msg);
        assert_eq!(pt[pt.len() - 1], 0x02);
    }

    #[test]
    fn endpoints() {
        assert!(allowed_endpoint("https://fcm.googleapis.com/fcm/send/abc"));
        assert!(allowed_endpoint("https://wns2-par02p.notify.windows.com/w/?token=x"));
        assert!(!allowed_endpoint("http://fcm.googleapis.com/x"));
        assert!(!allowed_endpoint("https://169.254.169.254/latest"));
        assert!(!allowed_endpoint("https://evil.com/fcm.googleapis.com"));
    }
}
