//! Médias : envoi de fichiers (images, vidéos, audio, documents, blobs chiffrés E2EE),
//! service statique sécurisé et proxy GIF (Tenor / Giphy) avec cache.

use std::time::{Duration, Instant};

use axum::{
    extract::{Multipart, Query, State},
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

pub(crate) mod embed;

use crate::{
    auth::AuthUser,
    error::{ApiResult, AppError},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/media", post(upload).layer(crate::config::upload_body_limit()))
        .route("/gifs/search", get(gif_search))
        .route("/gifs/trending", get(gif_trending))
        .route("/embed", get(embed::get_embed))
        .route("/embed/image", post(embed::proxy_image))
        .route("/embed/img/{key}", get(embed::get_image))
}

/// Types acceptés et extension de stockage. Le HTML/SVG/JS est refusé (risque XSS).
pub(crate) fn extension_for(mime: &str) -> Option<&'static str> {
    Some(match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/apng" => "apng",
        "image/avif" => "avif",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        "audio/webm" => "weba",
        "audio/ogg" => "ogg",
        "audio/mpeg" => "mp3",
        "audio/mp4" => "m4a",
        "audio/wav" | "audio/x-wav" => "wav",
        "application/pdf" => "pdf",
        "application/zip" => "zip",
        "text/plain" => "txt",
        "application/octet-stream" => "bin",
        _ => return None,
    })
}

/// Fichier hébergé sur VELOX : chemin simple sous /media/. Les autres caractères sont refusés, car
/// une parenthèse ou un guillemet ajouterait une image externe là où l'adresse sert de fond CSS.
pub(crate) fn is_own(u: &str) -> bool {
    u.len() < 300
        && u.strip_prefix("/media/").is_some_and(|f| {
            !f.is_empty() && !f.contains("..") && !f.starts_with('/') && f.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'))
        })
}

/// Image de profil, de serveur ou de groupe : toujours envoyée sur VELOX. Une adresse externe
/// montrerait à son hôte l'adresse IP de chaque personne qui l'affiche. Vide = image retirée.
/// `current` : valeur déjà enregistrée, acceptée telle quelle (sinon une ancienne adresse externe
/// empêcherait d'enregistrer le reste du profil).
pub(crate) fn check_own(u: &Option<String>, current: Option<&str>) -> ApiResult<()> {
    match u.as_deref() {
        Some(u) if !u.is_empty() && Some(u) != current && !is_own(u) => Err(AppError::bad_request("Image invalide : envoyez le fichier sur VELOX, les adresses externes ne sont plus acceptées")),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn images_hebergees_seulement() {
        for ok in ["/media/abc-1.png", "/media/download/x_1.webp"] {
            assert!(super::is_own(ok));
        }
        for bad in ["https://evil.example/a.png", "/media/x),url(https://evil.example/", "/media/../api/me", "//evil.example/media/a", "/media/", "/media//evil"] {
            assert!(!super::is_own(bad), "{bad}");
        }
        let old = Some("https://evil.example/a.png".to_string());
        assert!(super::check_own(&old, None).is_err());
        assert!(super::check_own(&old, old.as_deref()).is_ok());
    }
}

/// Vérification des signatures binaires (« magic bytes ») des images déclarées.
pub(crate) fn sniff_ok(mime: &str, data: &[u8]) -> bool {
    let starts = |sig: &[u8]| data.starts_with(sig);
    match mime {
        "image/png" | "image/apng" => starts(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => starts(&[0xFF, 0xD8, 0xFF]),
        "image/gif" => starts(b"GIF87a") || starts(b"GIF89a"),
        "image/webp" => data.len() > 12 && &data[0..4] == b"RIFF" && &data[8..12] == b"WEBP",
        "application/pdf" => starts(b"%PDF"),
        _ => true,
    }
}

/// Fichiers envoyés depuis moins d'une heure : (compte, instant). Sert à prouver qu'une personne est
/// bien à l'origine d'un fichier avant de le relier à une activité d'appel, qui l'effacera.
static RECENT: once_cell::sync::Lazy<dashmap::DashMap<String, (i64, Instant)>> = once_cell::sync::Lazy::new(dashmap::DashMap::new);

pub(crate) fn note_recent(name: &str, user_id: i64) {
    if RECENT.len() > 5000 {
        RECENT.retain(|_, v| v.1.elapsed() < Duration::from_secs(3600));
    }
    RECENT.insert(name.to_string(), (user_id, Instant::now()));
}

pub(crate) fn take_recent(name: &str, user_id: i64) -> bool {
    RECENT.remove_if(name, |_, v| v.0 == user_id && v.1.elapsed() < Duration::from_secs(3600)).is_some()
}

async fn upload(State(st): State<AppState>, u: AuthUser, mut mp: Multipart) -> ApiResult<Json<Value>> {
    st.actions.check(&st.db, u.id, "upload")?;
    let max = st.cfg.max_upload_mb * 1024 * 1024;
    while let Some(field) = mp.next_field().await.map_err(|e| AppError::bad_request(format!("Envoi invalide : {e}")))? {
        if field.name() != Some("file") {
            continue;
        }
        let original = field.file_name().unwrap_or("fichier").chars().filter(|c| !c.is_control()).take(120).collect::<String>();
        let mime = field.content_type().unwrap_or("application/octet-stream").to_lowercase();
        let ext = extension_for(&mime).ok_or_else(|| AppError::bad_request(format!("Type de fichier non autorisé : {mime}")))?;
        let data = field.bytes().await.map_err(|_| AppError::bad_request("Fichier trop volumineux ou interrompu"))?;
        if data.is_empty() || data.len() > max {
            return Err(AppError::bad_request(format!("Taille maximale : {} Mo", st.cfg.max_upload_mb)));
        }
        if !sniff_ok(&mime, &data) {
            return Err(AppError::bad_request("Le contenu du fichier ne correspond pas à son type"));
        }
        let quota = crate::security::reserve_upload(&st, u.id, data.len() as u64).await?;
        let name = format!("{}.{}", Uuid::new_v4().simple(), ext);
        let path = st.cfg.media_dir.join(&name);
        if tokio::fs::create_dir_all(&st.cfg.media_dir).await.is_err() || tokio::fs::write(&path, &data).await.is_err() {
            let _ = tokio::fs::remove_file(&path).await;
            crate::security::release_upload(&st, quota).await;
            return Err(AppError::internal());
        }
        note_recent(&name, u.id);
        return Ok(Json(json!({
            "url": format!("/media/{name}"),
            "name": original,
            "size": data.len(),
            "mime": mime,
        })));
    }
    Err(AppError::bad_request("Champ « file » manquant"))
}

// ------------------------------------------------------------------ GIFs

#[derive(Deserialize)]
struct GifQ {
    q: Option<String>,
}

async fn gif_search(State(st): State<AppState>, u: AuthUser, Query(q): Query<GifQ>) -> ApiResult<Json<Value>> {
    let term = q.q.unwrap_or_default().trim().chars().take(80).collect::<String>();
    if term.is_empty() {
        return gif_fetch(&st, None).await;
    }
    st.actions.check(&st.db, u.id, "gif_search")?;
    gif_fetch(&st, Some(term)).await
}

async fn gif_trending(State(st): State<AppState>, _u: AuthUser) -> ApiResult<Json<Value>> {
    gif_fetch(&st, None).await
}

async fn gif_fetch(st: &AppState, term: Option<String>) -> ApiResult<Json<Value>> {
    let key = format!("gif:{}", term.clone().unwrap_or_default().to_lowercase());
    if let Some(c) = st.gif_cache.get(&key) {
        if c.0.elapsed() < Duration::from_secs(600) {
            return Ok(Json(c.1.clone()));
        }
    }
    let results = if let Some(k) = &st.cfg.tenor_api_key {
        let url = match &term {
            Some(t) => format!("https://tenor.googleapis.com/v2/search?key={k}&client_key=velox&limit=30&media_filter=gif,tinygif&locale=fr_FR&q={}", urlencode(t)),
            None => format!("https://tenor.googleapis.com/v2/featured?key={k}&client_key=velox&limit=30&media_filter=gif,tinygif&locale=fr_FR"),
        };
        let v: Value = st.http.get(url).send().await?.json().await?;
        v["results"]
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|g| {
                        json!({
                            "id": g["id"], "title": g["content_description"],
                            "url": g["media_formats"]["gif"]["url"], "preview": g["media_formats"]["tinygif"]["url"],
                            "width": g["media_formats"]["gif"]["dims"][0], "height": g["media_formats"]["gif"]["dims"][1],
                        })
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    } else if let Some(k) = &st.cfg.giphy_api_key {
        let url = match &term {
            Some(t) => format!("https://api.giphy.com/v1/gifs/search?api_key={k}&limit=30&rating=pg-13&lang=fr&q={}", urlencode(t)),
            None => format!("https://api.giphy.com/v1/gifs/trending?api_key={k}&limit=30&rating=pg-13"),
        };
        let v: Value = st.http.get(url).send().await?.json().await?;
        v["data"]
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|g| {
                        json!({
                            "id": g["id"], "title": g["title"],
                            "url": g["images"]["original"]["url"], "preview": g["images"]["fixed_width_small"]["url"],
                            "width": g["images"]["original"]["width"], "height": g["images"]["original"]["height"],
                        })
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    } else {
        return Err(AppError::unavailable("GIFs non configurés (TENOR_API_KEY ou GIPHY_API_KEY)"));
    };
    let out = Value::Array(results);
    st.gif_cache.insert(key, (Instant::now(), out.clone()));
    if st.gif_cache.len() > 500 {
        st.gif_cache.retain(|_, v| v.0.elapsed() < Duration::from_secs(600));
        // Toujours trop plein : on repart de zéro plutôt que de laisser la mémoire grossir.
        if st.gif_cache.len() > 500 {
            st.gif_cache.clear();
        }
    }
    Ok(Json(out))
}

fn urlencode(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}
