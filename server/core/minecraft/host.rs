//! Démarrage à distance par l'hébergeur : panneaux Pterodactyl et Pelican (même API client).
//! La clé est chiffrée, jamais renvoyée, et sert seulement à démarrer, arrêter et redémarrer ce serveur.

use axum::{extract::{Path, State}, Json};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{owner_only, Mc};
use crate::{auth::AuthUser, error::{ApiResult, AppError}, security::crypto, servers, state::AppState, webhooks};

#[derive(Deserialize)]
pub struct HostReq {
    url: String,
    server: String,
    /// Vide : garder la clé enregistrée (seulement si l'adresse du panneau ne change pas).
    #[serde(default)]
    key: String,
}

struct Host {
    url: String,
    server: String,
    key: String,
}

fn checked(st: &AppState, mc: &Mc, r: HostReq) -> ApiResult<Host> {
    let mut u = url::Url::parse(r.url.trim()).map_err(|_| AppError::bad_request("Adresse du panneau invalide"))?;
    u.set_query(None);
    u.set_fragment(None);
    u.set_path("");
    let url = u.as_str().trim_end_matches('/').to_string();
    let server = r.server.trim().to_lowercase();
    if server.is_empty() || server.len() > 40 || !server.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(AppError::bad_request("Identifiant du serveur invalide : il est dans l'adresse de la page de votre serveur"));
    }
    let key = r.key.trim().to_string();
    let key = if key.is_empty() {
        // Sans cette règle, changer l'adresse enverrait la clé enregistrée à un autre site.
        if mc.host_url != url {
            return Err(AppError::bad_request("L'adresse du panneau a changé : donnez de nouveau la clé"));
        }
        stored_key(st, mc)?
    } else {
        if key.len() > 200 || !key.chars().all(|c| c.is_ascii_graphic()) {
            return Err(AppError::bad_request("Clé invalide"));
        }
        key
    };
    Ok(Host { url, server, key })
}

fn stored_key(st: &AppState, mc: &Mc) -> ApiResult<String> {
    let enc = mc.host_key.as_deref().ok_or_else(|| AppError::bad_request("Donnez la clé API de votre compte chez l'hébergeur"))?;
    crypto::decrypt(&st.cfg.secret_key, enc).ok().and_then(|b| String::from_utf8(b).ok()).ok_or_else(|| AppError::bad_request("Clé illisible : donnez-la de nouveau"))
}

async fn call(h: &Host, path: &str, body: Option<Value>) -> ApiResult<Value> {
    let (client, url) = webhooks::safe_client(&format!("{}/api/client/servers/{}/{path}", h.url, h.server)).await.map_err(AppError::bad_request)?;
    let req = match &body {
        Some(b) => client.post(url).json(b),
        None => client.get(url),
    };
    let res = req.bearer_auth(&h.key).header("accept", "application/json").send().await.map_err(|_| AppError::bad_request("Le panneau de l'hébergeur ne répond pas"))?;
    match res.status().as_u16() {
        200..=299 => {}
        401 | 403 => return Err(AppError::bad_request("L'hébergeur refuse cette clé")),
        404 => return Err(AppError::bad_request("Serveur introuvable chez l'hébergeur : vérifiez son identifiant")),
        s => return Err(AppError::bad_request(format!("L'hébergeur a répondu par une erreur ({s})"))),
    }
    let raw = webhooks::read_limited(res, 64 * 1024).await.map_err(AppError::bad_request)?;
    Ok(serde_json::from_slice(&raw).unwrap_or(Value::Null))
}

pub async fn test(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<HostReq>) -> ApiResult<Json<Value>> {
    let mc = owner_only(&st, id, u.id).await?;
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    let v = call(&checked(&st, &mc, r)?, "resources", None).await?;
    let state = v["attributes"]["current_state"].as_str().ok_or_else(|| AppError::bad_request("Réponse inattendue : est-ce bien un panneau Pterodactyl ou Pelican ?"))?;
    Ok(Json(json!({ "running": state == "running" })))
}

pub async fn save(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>, Json(r): Json<HostReq>) -> ApiResult<Json<Value>> {
    let mc = owner_only(&st, id, u.id).await?;
    st.actions.check(&st.db, u.id, "webhook_admin")?;
    let h = checked(&st, &mc, r)?;
    webhooks::safe_client(&h.url).await.map_err(AppError::bad_request)?;
    let enc = crypto::encrypt(&st.cfg.secret_key, h.key.as_bytes()).map_err(|_| AppError::internal())?;
    sqlx::query("UPDATE mc_servers SET host_kind = 'pterodactyl', host_url = $2, host_server = $3, host_key = $4 WHERE id = $1").bind(mc.id).bind(&h.url).bind(&h.server).bind(enc).execute(&st.db).await?;
    servers::audit(&st, id, u.id, "mc_host", "server", Some(id), json!({ "url": h.url })).await;
    Ok(Json(json!({ "ok": true })))
}

pub async fn remove(State(st): State<AppState>, u: AuthUser, Path(id): Path<i64>) -> ApiResult<Json<Value>> {
    owner_only(&st, id, u.id).await?;
    sqlx::query("UPDATE mc_servers SET host_kind = '', host_url = '', host_server = '', host_key = NULL WHERE server_id = $1").bind(id).execute(&st.db).await?;
    servers::audit(&st, id, u.id, "mc_host_remove", "server", Some(id), json!({})).await;
    Ok(Json(json!({ "ok": true })))
}

pub async fn signal(st: &AppState, mc: &Mc, action: &str) -> ApiResult<()> {
    let h = Host { url: mc.host_url.clone(), server: mc.host_server.clone(), key: stored_key(st, mc)? };
    call(&h, "power", Some(json!({ "signal": action }))).await.map(|_| ())
}
