//! Notifications signées envoyées aux sites : fermeture de session (OpenID Connect Back-Channel
//! Logout) et demande de suppression des données.

use std::{net::SocketAddr, time::Duration};

use chrono::Utc;
use serde_json::{json, Value};
use uuid::Uuid;

use super::{erasure_ref, issuer, keys, notify_user, signer};
use crate::{
    error::{ApiResult, AppError},
    media::embed::{check_url, is_public},
    state::AppState,
};

pub const LOGOUT_EVENT: &str = "http://schemas.openid.net/event/backchannel-logout";
pub const ERASURE_EVENT: &str = "urn:velox:identity:event:erasure-request";
/// Attente avant chaque nouvel essai ; le premier envoi est immédiat.
const RETRY_SECS: [i32; 5] = [60, 600, 3600, 21600, 86400];
/// Durée de validité d'un message signé.
const MESSAGE_SECS: i64 = 120;

fn local_allowed(st: &AppState) -> bool {
    st.cfg.identity_test_local
        && url::Url::parse(&st.cfg.public_url).ok().and_then(|u| u.host_str().map(|h| h == "localhost" || h == "127.0.0.1")).unwrap_or(false)
}

/// Adresse de réception acceptable : HTTPS, port standard, nom public, sans identifiants ni fragment.
pub fn valid_hook(st: &AppState, raw: &str) -> bool {
    if raw.len() > 500 {
        return false;
    }
    let Ok(u) = url::Url::parse(raw) else { return false };
    if local_allowed(st) && matches!(u.host_str(), Some("localhost" | "127.0.0.1")) {
        return true;
    }
    u.fragment().is_none() && check_url(raw).is_some_and(|u| u.scheme() == "https" && u.port().is_none())
}

/// Envoie un formulaire et ne lit que le code de réponse. L'adresse IP est contrôlée puis figée :
/// un site ne peut pas se servir de Zouplin pour atteindre un réseau interne.
async fn post(st: &AppState, raw: &str, field: &str, jwt: &str) -> Option<u16> {
    if !valid_hook(st, raw) {
        return None;
    }
    let u = url::Url::parse(raw).ok()?;
    let host = u.host_str()?.to_string();
    let port = u.port_or_known_default()?;
    let addrs: Vec<SocketAddr> = tokio::time::timeout(Duration::from_secs(4), tokio::net::lookup_host((host.as_str(), port))).await.ok()?.ok()?.collect();
    let addr = *addrs.first()?;
    if !local_allowed(st) && addrs.iter().any(|a| !is_public(a.ip())) {
        return None;
    }
    let client = reqwest::Client::builder()
        .user_agent("Zouplin-Identity/1.0")
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(Duration::from_secs(8))
        .resolve(&host, addr)
        .build()
        .ok()?;
    client.post(u).form(&[(field, jwt)]).send().await.ok().map(|r| r.status().as_u16())
}

fn message(st: &AppState, client_id: &str, sub: &str, event_id: &str, kind: &str, extra: Value) -> ApiResult<String> {
    let now = Utc::now().timestamp();
    let (typ, event) = if kind == "logout" { ("logout+jwt", LOGOUT_EVENT) } else { ("erasure+jwt", ERASURE_EVENT) };
    let claims = json!({
        "iss": issuer(st), "aud": client_id, "sub": sub, "iat": now, "exp": now + MESSAGE_SECS,
        // Numéro unique du message (contre les répétitions) et numéro de l'événement, le même à chaque essai.
        "jti": Uuid::new_v4().to_string(), "velox_event": event_id,
        "events": { event: extra },
    });
    Ok(signer()?.sign(typ, &claims)?)
}

fn field(kind: &str) -> &'static str {
    if kind == "logout" { "logout_token" } else { "erasure_token" }
}

/// Essai d'une adresse : un vrai message doit être accepté, le même répété et un message mal signé refusés.
pub async fn test_url(st: &AppState, client_id: &str, kind: &str, url: &str) -> ApiResult<()> {
    let ok = |c: Option<u16>| c.is_some_and(|c| (200..300).contains(&c));
    let refused = |c: Option<u16>| c.is_some_and(|c| (400..500).contains(&c));
    let msg = || message(st, client_id, "velox-test", &format!("test-{}", Uuid::new_v4()), kind, json!({"test": true}));
    let good = msg()?;
    let first = post(st, url, field(kind), &good).await;
    if !ok(first) {
        return Err(AppError::bad_request(match first {
            None => "Aucune réponse : vérifiez l'adresse, le certificat HTTPS et que le serveur est joignable".to_string(),
            Some(c) => format!("Le message signé par Zouplin a été refusé (réponse {c}, 200 attendu)"),
        }));
    }
    if !refused(post(st, url, field(kind), &keys::forge(&msg()?)).await) {
        return Err(AppError::bad_request("Un message mal signé n'a pas été refusé (réponse 400 attendue) : contrôlez la signature"));
    }
    if !refused(post(st, url, field(kind), &good).await) {
        return Err(AppError::bad_request("Un message déjà reçu a été accepté de nouveau (réponse 400 attendue) : contrôlez le numéro « jti »"));
    }
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Due {
    id: i64,
    kind: String,
    cause: String,
    sub: String,
    erasure_id: Option<i64>,
    attempts: i32,
    client_id: String,
    url: Option<String>,
    app_name: String,
    user_id: Option<i64>,
    deadline: Option<chrono::DateTime<Utc>>,
}

/// Envoie les notifications dues. Chaque ligne est réservée avant l'envoi : deux passages ne l'envoient pas en double.
pub async fn deliver(st: &AppState) -> ApiResult<()> {
    let due: Vec<Due> = sqlx::query_as(
        "UPDATE identity_events e SET attempts = e.attempts + 1, next_at = now() + interval '2 minutes'
         FROM identity_apps a
         WHERE a.id = e.app_id AND e.id IN (SELECT id FROM identity_events WHERE status = 'pending' AND next_at <= now() ORDER BY next_at LIMIT 20 FOR UPDATE SKIP LOCKED)
         RETURNING e.id, e.kind, e.cause, e.sub, e.erasure_id, e.attempts, a.client_id,
            CASE WHEN a.status <> 'active' THEN NULL
                 WHEN e.kind = 'logout' AND a.logout_tested_at IS NOT NULL THEN a.logout_url
                 WHEN e.kind = 'erasure' AND a.erasure_tested_at IS NOT NULL THEN a.erasure_url END AS url,
            a.name AS app_name, e.user_id, (SELECT deadline FROM identity_erasures x WHERE x.id = e.erasure_id) AS deadline",
    )
    .fetch_all(&st.db)
    .await?;
    futures::future::join_all(due.into_iter().map(|d| async move {
        if let Err(e) = deliver_one(st, d).await {
            tracing::warn!("notification Identity : {e:?}");
        }
    }))
    .await;
    Ok(())
}

async fn deliver_one(st: &AppState, d: Due) -> ApiResult<()> {
    let extra = match (d.erasure_id, d.deadline) {
        (Some(id), Some(end)) => json!({"request": erasure_ref(id), "deadline": end.timestamp(), "reminder": d.cause == "reminder"}),
        _ => json!({}),
    };
    let code = match &d.url {
        Some(url) => {
            let jwt = message(st, &d.client_id, &d.sub, &format!("evt-{}", d.id), &d.kind, extra)?;
            post(st, url, field(&d.kind), &jwt).await
        }
        None => None,
    };
    if code.is_some_and(|c| (200..300).contains(&c)) {
        sqlx::query("UPDATE identity_events SET status = 'confirmed', done_at = now() WHERE id = $1").bind(d.id).execute(&st.db).await?;
        if let Some(eid) = d.erasure_id {
            let first = sqlx::query("UPDATE identity_erasures SET status = 'received', received_at = now() WHERE id = $1 AND status = 'sent'").bind(eid).execute(&st.db).await?;
            if first.rows_affected() == 1 {
                notify_user(st, d.user_id, &format!("{} a reçu votre demande de suppression {}", d.app_name, erasure_ref(eid))).await;
            }
        }
        return Ok(());
    }
    match RETRY_SECS.get(d.attempts as usize - 1).filter(|_| d.url.is_some()) {
        Some(wait) => sqlx::query("UPDATE identity_events SET next_at = now() + make_interval(secs => $2) WHERE id = $1").bind(d.id).bind(*wait as f64),
        None => sqlx::query("UPDATE identity_events SET status = 'no_response', done_at = now() WHERE id = $1").bind(d.id),
    }
    .execute(&st.db)
    .await?;
    Ok(())
}
