//! Envois de fichiers lourds, en morceaux (Cloudflare limite chaque requête à 100 Mo) :
//! 50 Mo par fichier pour tous, 500 Mo avec Zouplin+.
//! 1. POST /media/uploads {name, size, mime} → {id, chunk_size}
//! 2. PUT /media/uploads/{id}/{index} (octets bruts du morceau)
//! 3. POST /media/uploads/{id}/complete → {url, name, size, mime}

use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

use axum::{
    body::Bytes,
    extract::{Path, State},
    routing::{post, put},
    Json, Router,
};
use dashmap::DashMap;
use once_cell::sync::Lazy;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use uuid::Uuid;

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    state::AppState,
};

pub const FREE_MB: u64 = 50;
pub const PLUS_MB: u64 = 500;
const CHUNK: u64 = 16 * 1024 * 1024;

struct Pending {
    user: i64,
    name: String,
    mime: String,
    ext: &'static str,
    size: u64,
    received: Vec<bool>,
    path: PathBuf,
    started: Instant,
    /// Réservation dans le quota du compte.
    quota: Option<i64>,
}

static PENDING: Lazy<DashMap<String, Pending>> = Lazy::new(DashMap::new);

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/media/uploads", post(start))
        .route("/media/uploads/{id}/{index}", put(chunk).layer(axum::extract::DefaultBodyLimit::max(CHUNK as usize + 1024 * 1024)))
        .route("/media/uploads/{id}/complete", post(complete))
        .route("/media/limits", axum::routing::get(limits))
}

/// Taille maximale d'un fichier pour ce compte, en octets.
pub async fn max_bytes(st: &AppState, user_id: i64) -> u64 {
    (if super::is_plus(st, user_id).await { PLUS_MB } else { FREE_MB }) * 1024 * 1024
}

async fn limits(State(st): State<AppState>, u: AuthUser) -> Json<Value> {
    Json(json!({ "max_bytes": max_bytes(&st, u.id).await, "free_mb": FREE_MB, "plus_mb": PLUS_MB, "chunk_size": CHUNK }))
}

#[derive(Deserialize)]
struct StartReq {
    name: String,
    size: u64,
    mime: String,
}

async fn start(State(st): State<AppState>, u: AuthUser, Json(r): Json<StartReq>) -> ApiResult<Json<Value>> {
    let max = max_bytes(&st, u.id).await;
    if r.size == 0 || r.size > max {
        return Err(AppError::bad_request(if max < PLUS_MB * 1024 * 1024 {
            format!("Taille maximale : {FREE_MB} Mo ({PLUS_MB} Mo avec Zouplin+)")
        } else {
            format!("Taille maximale : {PLUS_MB} Mo")
        }));
    }
    if PENDING.iter().filter(|p| p.user == u.id).count() >= 3 {
        return Err(AppError::too_many("Trois envois en cours au maximum"));
    }
    let mime = r.mime.to_lowercase();
    let ext = crate::media::extension_for(&mime).ok_or_else(|| AppError::bad_request(format!("Type de fichier non autorisé : {mime}")))?;
    st.actions.check(&st.db, u.id, "upload")?;
    let quota = crate::security::reserve_upload(&st, u.id, r.size).await?;
    let id = Uuid::new_v4().simple().to_string();
    let dir = st.cfg.media_dir.join(".uploads");
    tokio::fs::create_dir_all(&dir).await.map_err(|_| AppError::internal())?;
    let path = dir.join(&id);
    let f = tokio::fs::File::create(&path).await.map_err(|_| AppError::internal())?;
    f.set_len(r.size).await.map_err(|_| AppError::internal())?;
    let chunks = r.size.div_ceil(CHUNK) as usize;
    PENDING.insert(
        id.clone(),
        Pending {
            user: u.id,
            name: r.name.chars().filter(|c| !c.is_control()).take(120).collect(),
            mime,
            ext,
            size: r.size,
            received: vec![false; chunks],
            path,
            started: Instant::now(),
            quota,
        },
    );
    Ok(Json(json!({ "id": id, "chunk_size": CHUNK, "chunks": chunks })))
}

async fn chunk(State(_st): State<AppState>, u: AuthUser, Path((id, index)): Path<(String, usize)>, body: Bytes) -> ApiResult<Json<Value>> {
    let (path, offset, expected) = {
        let p = PENDING.get(&id).filter(|p| p.user == u.id).ok_or_else(|| AppError::not_found("Envoi introuvable ou expiré"))?;
        if index >= p.received.len() {
            return Err(AppError::bad_request("Morceau invalide"));
        }
        let offset = index as u64 * CHUNK;
        (p.path.clone(), offset, (p.size - offset).min(CHUNK))
    };
    if body.len() as u64 != expected {
        return Err(AppError::bad_request("Morceau incomplet"));
    }
    let mut f = tokio::fs::OpenOptions::new().write(true).open(&path).await.map_err(|_| AppError::internal())?;
    f.seek(std::io::SeekFrom::Start(offset)).await.map_err(|_| AppError::internal())?;
    f.write_all(&body).await.map_err(|_| AppError::internal())?;
    f.flush().await.map_err(|_| AppError::internal())?;
    if let Some(mut p) = PENDING.get_mut(&id) {
        p.received[index] = true;
    }
    Ok(Json(json!({ "ok": true })))
}

async fn complete(State(st): State<AppState>, u: AuthUser, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    let p = match PENDING.remove_if(&id, |_, p| p.user == u.id && p.received.iter().all(|r| *r)) {
        Some((_, p)) => p,
        None => {
            return Err(if PENDING.contains_key(&id) { AppError::bad_request("Envoi incomplet") } else { AppError::not_found("Envoi introuvable ou expiré") });
        }
    };
    let mut head = vec![0u8; 16];
    if let Ok(mut f) = tokio::fs::File::open(&p.path).await {
        use tokio::io::AsyncReadExt;
        let _ = f.read(&mut head).await;
    }
    if !crate::media::sniff_ok(&p.mime, &head) {
        let _ = tokio::fs::remove_file(&p.path).await;
        crate::security::release_upload(&st, p.quota).await;
        return Err(AppError::bad_request("Le contenu du fichier ne correspond pas à son type"));
    }
    let name = format!("{}.{}", Uuid::new_v4().simple(), p.ext);
    tokio::fs::rename(&p.path, st.cfg.media_dir.join(&name)).await.map_err(|_| AppError::internal())?;
    crate::media::note_recent(&name, u.id);
    crate::messaging::files::own(&st, &name, u.id, p.size).await;
    Ok(Json(json!({ "url": format!("/media/{name}"), "name": p.name, "size": p.size, "mime": p.mime })))
}

/// Supprime les envois abandonnés depuis plus de 2 heures.
pub async fn cleanup(st: &AppState) {
    let old: Vec<(String, PathBuf, Option<i64>)> =
        PENDING.iter().filter(|p| p.started.elapsed() > Duration::from_secs(7200)).map(|p| (p.key().clone(), p.path.clone(), p.quota)).collect();
    for (id, path, quota) in old {
        PENDING.remove(&id);
        let _ = tokio::fs::remove_file(path).await;
        crate::security::release_upload(st, quota).await;
    }
}
