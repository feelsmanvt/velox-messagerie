//! Clés d'accès (WebAuthn) : connexion avec l'empreinte, le visage ou le code de l'appareil.
//! Zouplin ne reçoit qu'une clé publique et des signatures. Le mot de passe reste valable, et il est
//! demandé pour ajouter une clé : une session volée ne suffit pas à s'installer durablement.
//! L'appareil doit avoir vérifié la personne (drapeau UV) : la clé compte donc pour deux facteurs.

use std::{net::SocketAddr, time::Duration, time::Instant};

use axum::{
    extract::{ConnectInfo, Path, State},
    http::HeaderMap,
    routing::{get, patch, post},
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use dashmap::DashMap;
use once_cell::sync::Lazy;
use rand::RngCore;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::{auth_response, check_own_password, guarded_second_factor, record_login, AuthUser};
use crate::{
    error::{ApiResult, AppError},
    security::{self, crypto},
    state::AppState,
};

const TTL: Duration = Duration::from_secs(300);
const MAX_KEYS: i64 = 20;
/// Défis en attente gardés en mémoire (au-delà, les nouveaux sont refusés un instant).
const MAX_PENDING: usize = 20_000;

struct Pending {
    challenge: [u8; 32],
    /// Compte qui ajoute une clé ; vide pour une connexion.
    user: Option<i64>,
    handle: Vec<u8>,
    created: Instant,
}

static PENDING: Lazy<DashMap<String, Pending>> = Lazy::new(DashMap::new);

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/auth/passkey/options", post(login_options))
        .route("/auth/passkey", post(login))
        .route("/me/passkeys", get(list).post(register))
        .route("/me/passkeys/options", post(register_options))
        .route("/me/passkeys/{id}", patch(rename).delete(remove))
}

// ------------------------------------------------------------------ Outils

/// Adresse du site et nom de domaine auquel les clés sont liées.
fn site(st: &AppState) -> (String, String) {
    let url = url::Url::parse(&st.cfg.public_url).ok();
    let host = url.as_ref().and_then(|u| u.host_str()).unwrap_or("localhost").to_string();
    let origin = url.map(|u| u.origin().ascii_serialization()).unwrap_or_default();
    (origin, host)
}

fn start(user: Option<i64>, handle: Vec<u8>) -> ApiResult<(String, String)> {
    if PENDING.len() >= MAX_PENDING {
        PENDING.retain(|_, p| p.created.elapsed() < TTL);
        if PENDING.len() >= MAX_PENDING {
            return Err(AppError::too_many("Trop de connexions en cours. Réessayez dans un instant."));
        }
    }
    let mut challenge = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut challenge);
    let flow = crypto::random_token(24);
    let c = B64.encode(challenge);
    PENDING.insert(flow.clone(), Pending { challenge, user, handle, created: Instant::now() });
    Ok((flow, c))
}

/// Un défi ne sert qu'une fois.
fn take(flow: &str, user: Option<i64>) -> ApiResult<Pending> {
    PENDING
        .remove(flow)
        .map(|(_, p)| p)
        .filter(|p| p.created.elapsed() < TTL && p.user == user)
        .ok_or_else(|| AppError::unauthorized("Demande expirée, recommencez"))
}

pub fn cleanup() {
    PENDING.retain(|_, p| p.created.elapsed() < TTL);
}

fn bad() -> AppError {
    AppError::unauthorized("Clé d'accès refusée")
}

fn decode(s: &str, max: usize) -> ApiResult<Vec<u8>> {
    if s.len() > max * 2 {
        return Err(bad());
    }
    B64.decode(s.trim_end_matches('=')).map_err(|_| bad())
}

/// Lecture CBOR minimale : seulement ce que contient une réponse d'appareil, avec profondeur bornée.
#[derive(Debug, Clone, PartialEq)]
enum Cbor {
    Int(i64),
    Bytes(Vec<u8>),
    Text(String),
    Array,
    Map(Vec<(Cbor, Cbor)>),
    Other,
}

fn cbor(b: &[u8], pos: &mut usize, depth: u8) -> Option<Cbor> {
    if depth > 6 {
        return None;
    }
    let head = *b.get(*pos)?;
    *pos += 1;
    let (major, info) = (head >> 5, head & 31);
    let n: u64 = match info {
        0..=23 => info as u64,
        24..=27 => {
            let len = 1usize << (info - 24);
            let s = b.get(*pos..pos.checked_add(len)?)?;
            *pos += len;
            s.iter().fold(0u64, |a, x| (a << 8) | *x as u64)
        }
        _ => return None, // longueurs indéfinies : refusées
    };
    let slice = |pos: &mut usize| -> Option<Vec<u8>> {
        let end = pos.checked_add(usize::try_from(n).ok()?)?;
        let s = b.get(*pos..end)?.to_vec();
        *pos = end;
        Some(s)
    };
    Some(match major {
        0 => Cbor::Int(i64::try_from(n).ok()?),
        1 => Cbor::Int(-1 - i64::try_from(n).ok()?),
        2 => Cbor::Bytes(slice(pos)?),
        3 => Cbor::Text(String::from_utf8(slice(pos)?).ok()?),
        4 => {
            for _ in 0..n.min(64 + 1) {
                cbor(b, pos, depth + 1)?;
            }
            if n > 64 {
                return None;
            }
            Cbor::Array
        }
        5 => {
            if n > 64 {
                return None;
            }
            let mut m = Vec::new();
            for _ in 0..n {
                m.push((cbor(b, pos, depth + 1)?, cbor(b, pos, depth + 1)?));
            }
            Cbor::Map(m)
        }
        7 => Cbor::Other,
        _ => return None,
    })
}

fn get_key<'a>(m: &'a Cbor, k: &Cbor) -> Option<&'a Cbor> {
    match m {
        Cbor::Map(v) => v.iter().find(|(x, _)| x == k).map(|(_, y)| y),
        _ => None,
    }
}

fn int(m: &Cbor, k: i64) -> Option<i64> {
    match get_key(m, &Cbor::Int(k)) {
        Some(Cbor::Int(i)) => Some(*i),
        _ => None,
    }
}

fn bytes(m: &Cbor, k: i64) -> Option<&[u8]> {
    match get_key(m, &Cbor::Int(k)) {
        Some(Cbor::Bytes(b)) => Some(b),
        _ => None,
    }
}

enum PublicKey {
    Es256(Vec<u8>),
    Rs256(Vec<u8>, Vec<u8>),
}

fn public_key(cose: &[u8]) -> Option<PublicKey> {
    let mut pos = 0;
    let m = cbor(cose, &mut pos, 0)?;
    match (int(&m, 1)?, int(&m, 3)?) {
        (2, -7) if int(&m, -1)? == 1 => {
            let (x, y) = (bytes(&m, -2)?, bytes(&m, -3)?);
            if x.len() != 32 || y.len() != 32 {
                return None;
            }
            let point = [&[4u8][..], x, y].concat();
            // Un point hors de la courbe n'est pas une clé.
            p256::PublicKey::from_sec1_bytes(&point).ok()?;
            Some(PublicKey::Es256(point))
        }
        (3, -257) => {
            let (n, e) = (bytes(&m, -1)?, bytes(&m, -2)?);
            ((256..=512).contains(&n.len()) && (1..=8).contains(&e.len())).then(|| PublicKey::Rs256(n.to_vec(), e.to_vec()))
        }
        _ => None,
    }
}

fn signature_ok(cose: &[u8], message: &[u8], sig: &[u8]) -> bool {
    match public_key(cose) {
        Some(PublicKey::Es256(p)) => ring::signature::UnparsedPublicKey::new(&ring::signature::ECDSA_P256_SHA256_ASN1, p).verify(message, sig).is_ok(),
        Some(PublicKey::Rs256(n, e)) => ring::signature::RsaPublicKeyComponents { n, e }.verify(&ring::signature::RSA_PKCS1_2048_8192_SHA256, message, sig).is_ok(),
        None => false,
    }
}

/// Le navigateur a bien signé pour ce site, ce défi et ce type d'opération.
fn check_client(raw: &[u8], kind: &str, challenge: &[u8; 32], origin: &str, extra: &[String]) -> bool {
    let Ok(v) = serde_json::from_slice::<Value>(raw) else { return false };
    let from = v["origin"].as_str().unwrap_or("");
    v["type"] == kind
        && v["crossOrigin"].as_bool() != Some(true)
        && v["challenge"].as_str().and_then(|c| B64.decode(c.trim_end_matches('=')).ok()).is_some_and(|c| c == challenge)
        && !from.is_empty()
        && (from == origin || extra.iter().any(|e| e == from))
}

/// Données de l'appareil : bon site, personne présente et vérifiée. Renvoie le compteur de signatures.
fn check_auth_data(d: &[u8], host: &str) -> Option<(u8, u32)> {
    if d.len() < 37 || d[..32] != Sha256::digest(host.as_bytes())[..] {
        return None;
    }
    let flags = d[32];
    (flags & 1 != 0 && flags & 4 != 0).then(|| (flags, u32::from_be_bytes([d[33], d[34], d[35], d[36]])))
}

/// Identifiant et clé publique contenus dans la réponse d'inscription.
fn attested(d: &[u8]) -> Option<(Vec<u8>, Vec<u8>)> {
    if d.get(32)? & 0x40 == 0 {
        return None;
    }
    let len = u16::from_be_bytes([*d.get(53)?, *d.get(54)?]) as usize;
    if len == 0 || len > 1023 {
        return None;
    }
    let id = d.get(55..55 + len)?.to_vec();
    let start = 55 + len;
    let mut pos = start;
    cbor(d, &mut pos, 0)?;
    let key = d.get(start..pos)?.to_vec();
    public_key(&key)?;
    Some((id, key))
}

// ------------------------------------------------------------------ Ajouter une clé

#[derive(Deserialize)]
struct OptionsReq {
    password: String,
    #[serde(default)]
    code: String,
}

async fn register_options(State(st): State<AppState>, u: AuthUser, Json(r): Json<OptionsReq>) -> ApiResult<Json<Value>> {
    let (hash, totp, bot): (String, bool, bool) = sqlx::query_as("SELECT password_hash, totp_enabled, is_bot FROM users WHERE id = $1").bind(u.id).fetch_one(&st.db).await?;
    if bot {
        return Err(AppError::forbidden("Réservé aux comptes de personnes"));
    }
    check_own_password(&st, u.id, &r.password, &hash)?;
    if totp {
        if r.code.trim().is_empty() {
            return Ok(Json(json!({ "mfa_required": true })));
        }
        guarded_second_factor(&st, u.id, r.code.trim()).await?;
    }
    let keys: Vec<(Vec<u8>, Vec<u8>)> = sqlx::query_as("SELECT credential_id, user_handle FROM passkeys WHERE user_id = $1").bind(u.id).fetch_all(&st.db).await?;
    if keys.len() as i64 >= MAX_KEYS {
        return Err(AppError::bad_request("20 clés d'accès au plus"));
    }
    // Identifiant au hasard : il ne dit rien du compte, et reste le même pour toutes ses clés.
    let handle = keys.first().map(|k| k.1.clone()).unwrap_or_else(|| {
        let mut h = vec![0u8; 32];
        rand::rngs::OsRng.fill_bytes(&mut h);
        h
    });
    let (_, host) = site(&st);
    let (flow, challenge) = start(Some(u.id), handle.clone())?;
    Ok(Json(json!({ "flow": flow, "publicKey": {
        "challenge": challenge,
        "rp": { "id": host, "name": "Zouplin" },
        "user": { "id": B64.encode(&handle), "name": u.username, "displayName": u.username },
        "pubKeyCredParams": [{ "type": "public-key", "alg": -7 }, { "type": "public-key", "alg": -257 }],
        "excludeCredentials": keys.iter().map(|k| json!({ "type": "public-key", "id": B64.encode(&k.0) })).collect::<Vec<_>>(),
        "authenticatorSelection": { "residentKey": "required", "requireResidentKey": true, "userVerification": "required" },
        "attestation": "none",
        "timeout": 120000,
    }})))
}

fn clean_name(n: &str) -> String {
    let n: String = n.trim().chars().filter(|c| !c.is_control()).take(40).collect();
    if n.is_empty() { "Clé d'accès".into() } else { n }
}

#[derive(Deserialize)]
struct RegisterReq {
    flow: String,
    #[serde(default)]
    name: String,
    client_data: String,
    attestation: String,
}

async fn register(State(st): State<AppState>, u: AuthUser, headers: HeaderMap, Json(r): Json<RegisterReq>) -> ApiResult<Json<Value>> {
    let p = take(&r.flow, Some(u.id))?;
    let (origin, host) = site(&st);
    let client = decode(&r.client_data, 4096)?;
    if !check_client(&client, "webauthn.create", &p.challenge, &origin, &st.cfg.passkey_origins) {
        return Err(bad());
    }
    let att = decode(&r.attestation, 16_384)?;
    let mut pos = 0;
    let obj = cbor(&att, &mut pos, 0).ok_or_else(bad)?;
    let data = match get_key(&obj, &Cbor::Text("authData".into())) {
        Some(Cbor::Bytes(b)) => b.clone(),
        _ => return Err(bad()),
    };
    let (_, count) = check_auth_data(&data, &host).ok_or_else(bad)?;
    let (id, key) = attested(&data).ok_or_else(bad)?;
    let (_, device) = security::device_from(&headers);
    let mobile = device.contains("Android") || device.contains("iOS");
    // Le compte est verrouillé le temps du comptage : la limite tient même avec des envois simultanés.
    let mut tx = st.db.begin().await?;
    sqlx::query("SELECT id FROM users WHERE id = $1 FOR UPDATE").bind(u.id).execute(&mut *tx).await?;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM passkeys WHERE user_id = $1").bind(u.id).fetch_one(&mut *tx).await?;
    if n >= MAX_KEYS {
        return Err(AppError::bad_request("20 clés d'accès au plus"));
    }
    let res = sqlx::query(
        "INSERT INTO passkeys (user_id, credential_id, public_key, sign_count, user_handle, name, mobile) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (credential_id) DO NOTHING",
    )
    .bind(u.id)
    .bind(&id)
    .bind(&key)
    .bind(count as i64)
    .bind(&p.handle)
    .bind(clean_name(&r.name))
    .bind(mobile)
    .execute(&mut *tx)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::conflict("Cette clé est déjà enregistrée"));
    }
    tx.commit().await?;
    security::log_event(&st.db, "passkey_added", Some(u.id), "", json!({ "device": device }));
    list(State(st), u).await
}

// ------------------------------------------------------------------ Gérer ses clés

async fn list(State(st): State<AppState>, u: AuthUser) -> ApiResult<Json<Value>> {
    let v: Value = sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'mobile', mobile, 'created_at', created_at, 'last_used_at', last_used_at) ORDER BY id), '[]'::jsonb)
           FROM passkeys WHERE user_id = $1",
    )
    .bind(u.id)
    .fetch_one(&st.db)
    .await?;
    let (origin, host) = site(&st);
    Ok(Json(json!({ "keys": v, "origin": origin, "rp_id": host })))
}

#[derive(Deserialize)]
struct RenameReq {
    name: String,
}

async fn rename(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<RenameReq>) -> ApiResult<Json<Value>> {
    let n = sqlx::query("UPDATE passkeys SET name = $3 WHERE id = $1 AND user_id = $2").bind(id).bind(u.id).bind(clean_name(&r.name)).execute(&st.db).await?;
    if n.rows_affected() == 0 {
        return Err(AppError::not_found("Clé introuvable"));
    }
    list(State(st), u).await
}

async fn remove(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    let n = sqlx::query("DELETE FROM passkeys WHERE id = $1 AND user_id = $2").bind(id).bind(u.id).execute(&st.db).await?;
    if n.rows_affected() == 0 {
        return Err(AppError::not_found("Clé introuvable"));
    }
    security::log_event(&st.db, "passkey_removed", Some(u.id), "", json!({}));
    list(State(st), u).await
}

// ------------------------------------------------------------------ Se connecter

async fn login_options(State(st): State<AppState>, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let ip = security::client_ip(&st, &headers, Some(addr));
    if let Some(s) = st.login_guard.locked(&format!("loginip:{ip}")) {
        return Err(AppError::too_many(format!("Trop de tentatives. Réessayez dans {} min.", s / 60 + 1)));
    }
    let (_, host) = site(&st);
    let (flow, challenge) = start(None, vec![])?;
    // Aucune liste de clés : l'appareil propose les siennes, et Zouplin ne dit pas quels comptes existent.
    Ok(Json(json!({ "flow": flow, "publicKey": { "challenge": challenge, "rpId": host, "userVerification": "required", "timeout": 120000 } })))
}

#[derive(Deserialize)]
struct LoginReq {
    flow: String,
    id: String,
    client_data: String,
    authenticator_data: String,
    signature: String,
    #[serde(default)]
    user_handle: String,
}

async fn login(State(st): State<AppState>, ConnectInfo(addr): ConnectInfo<SocketAddr>, headers: HeaderMap, Json(r): Json<LoginReq>) -> ApiResult<Json<Value>> {
    let ip = security::client_ip(&st, &headers, Some(addr));
    let ip_key = format!("loginip:{ip}");
    if let Some(s) = st.login_guard.locked(&ip_key) {
        return Err(AppError::too_many(format!("Trop de tentatives. Réessayez dans {} min.", s / 60 + 1)));
    }
    let (client, device) = security::device_from(&headers);
    let p = take(&r.flow, None)?;
    let user = match verify_login(&st, &p, &r).await {
        Ok(uid) => uid,
        Err(e) => {
            st.login_guard.fail_n(&ip_key, 20);
            security::log_event(&st.db, "passkey_refused", None, &ip, json!({}));
            return Err(e);
        }
    };
    // Adresse e-mail jamais confirmée : même règle que la connexion par mot de passe.
    let pending: bool = sqlx::query_scalar("SELECT email_verify_required AND NOT email_verified FROM users WHERE id = $1").bind(user).fetch_one(&st.db).await?;
    if pending && crate::mail::enabled(&st) {
        record_login(&st, user, false, &client, &device, &ip).await;
        return Err(AppError::forbidden("Confirmez d'abord votre adresse e-mail en vous connectant avec votre mot de passe"));
    }
    if super::guard::needs_mail_code(&st, user).await? {
        super::guard::check_paused(&st, user).await?;
        if let Some(s) = st.login_guard.locked(&super::mfa_key(user)) {
            return Err(AppError::too_many(format!("Trop de codes invalides. Réessayez dans {} min.", s / 60 + 1)));
        }
        return super::email_step(&st, user, "email", client, device).await;
    }
    let token = super::guard::open_session(&st, &headers, user, &client, &device, &ip).await?;
    crate::identity::mark_mfa(&st, &token).await;
    auth_response(&st, user, token).await
}

async fn verify_login(st: &AppState, p: &Pending, r: &LoginReq) -> ApiResult<i64> {
    let (origin, host) = site(st);
    let id = decode(&r.id, 1023)?;
    let row: Option<(i64, i64, Vec<u8>, i64, Vec<u8>)> =
        sqlx::query_as("SELECT id, user_id, public_key, sign_count, user_handle FROM passkeys WHERE credential_id = $1").bind(&id).fetch_optional(&st.db).await?;
    let (kid, user, key, stored, handle) = row.ok_or_else(|| AppError::unauthorized("Cette clé d'accès n'est plus enregistrée sur Zouplin"))?;
    if !r.user_handle.is_empty() && decode(&r.user_handle, 64)? != handle {
        return Err(bad());
    }
    let client = decode(&r.client_data, 4096)?;
    if !check_client(&client, "webauthn.get", &p.challenge, &origin, &st.cfg.passkey_origins) {
        return Err(bad());
    }
    let data = decode(&r.authenticator_data, 4096)?;
    let (_, count) = check_auth_data(&data, &host).ok_or_else(bad)?;
    let signed = [&data[..], &Sha256::digest(&client)[..]].concat();
    if !signature_ok(&key, &signed, &decode(&r.signature, 2048)?) {
        return Err(bad());
    }
    // Compteur qui n'avance pas : clé peut-être copiée. (Toujours 0 : appareil qui ne compte pas.)
    let moved = sqlx::query("UPDATE passkeys SET sign_count = $2, last_used_at = now() WHERE id = $1 AND (sign_count < $2 OR (sign_count = 0 AND $2 = 0))")
        .bind(kid)
        .bind(count as i64)
        .execute(&st.db)
        .await?;
    if moved.rows_affected() == 0 {
        security::log_event(&st.db, "passkey_counter", Some(user), "", json!({ "stored": stored, "received": count }));
        return Err(bad());
    }
    Ok(user)
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::{signature::Signer, Signature, SigningKey};

    fn cose(k: &SigningKey) -> Vec<u8> {
        let p = k.verifying_key().to_encoded_point(false);
        let mut v = vec![0xA5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 32];
        v.extend_from_slice(p.x().unwrap());
        v.extend_from_slice(&[0x22, 0x58, 32]);
        v.extend_from_slice(p.y().unwrap());
        v
    }

    fn auth_data(host: &str, flags: u8, count: u32) -> Vec<u8> {
        let mut d = Sha256::digest(host.as_bytes()).to_vec();
        d.push(flags);
        d.extend_from_slice(&count.to_be_bytes());
        d
    }

    #[test]
    fn signature_verifiee_et_falsifiee() {
        let k = SigningKey::from_bytes(&[7u8; 32].into()).unwrap();
        let s: Signature = k.sign(b"message");
        let der = s.to_der();
        assert!(signature_ok(&cose(&k), b"message", der.as_bytes()));
        assert!(!signature_ok(&cose(&k), b"autre", der.as_bytes()));
        let other = SigningKey::from_bytes(&[8u8; 32].into()).unwrap();
        assert!(!signature_ok(&cose(&other), b"message", der.as_bytes()));
    }

    #[test]
    fn donnees_appareil() {
        assert!(check_auth_data(&auth_data("a.fr", 5, 3), "a.fr").is_some());
        assert!(check_auth_data(&auth_data("b.fr", 5, 3), "a.fr").is_none(), "autre site");
        assert!(check_auth_data(&auth_data("a.fr", 1, 3), "a.fr").is_none(), "personne non vérifiée");
        assert!(check_auth_data(&[0; 10], "a.fr").is_none());
    }

    #[test]
    fn origine_defi_et_type() {
        let c = [1u8; 32];
        let j = |t: &str, ch: &[u8], o: &str| json!({ "type": t, "challenge": B64.encode(ch), "origin": o }).to_string().into_bytes();
        let ok = |b: Vec<u8>| check_client(&b, "webauthn.get", &c, "https://a.fr", &[]);
        assert!(ok(j("webauthn.get", &c, "https://a.fr")));
        assert!(!ok(j("webauthn.create", &c, "https://a.fr")));
        assert!(!ok(j("webauthn.get", &[2u8; 32], "https://a.fr")));
        assert!(!ok(j("webauthn.get", &c, "https://a.fr.pirate.com")));
        assert!(!ok(j("webauthn.get", &c, "")));
    }

    #[test]
    fn cbor_malveillant() {
        for b in [&[0x5B, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF][..], &[0xBF][..], &[0x9A, 0xFF, 0xFF, 0xFF, 0xFF][..], &[0x81; 40][..], &[][..]] {
            assert!(cbor(b, &mut 0, 0).is_none());
        }
    }
}
