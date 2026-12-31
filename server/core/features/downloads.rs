//! Page publique /download : liste des installateurs publiés dans media/download (toutes les versions).

use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::{json, Value};

use crate::{error::ApiResult, state::AppState};

pub fn routes() -> Router<AppState> {
    Router::new().route("/downloads", get(list)).route("/desktop/update/{target}/{current}", get(desktop_update))
}

/// Nom de fichier → (plateforme, format, version).
static PATTERNS: Lazy<Vec<(Regex, &'static str, &'static str)>> = Lazy::new(|| {
    vec![
        (Regex::new(r"^(?:VELOX|Zouplin)_(\d+\.\d+\.\d+)_x64-setup\.exe$").unwrap(), "windows", "exe"),
        (Regex::new(r"^(?:VELOX|Zouplin)_(\d+\.\d+\.\d+)_amd64\.deb$").unwrap(), "linux", "deb"),
        (Regex::new(r"^(?:VELOX|Zouplin)_(\d+\.\d+\.\d+)_amd64\.AppImage$").unwrap(), "linux", "appimage"),
        (Regex::new(r"^(?:velox|zouplin)-(\d+\.\d+\.\d+)\.apk$").unwrap(), "android", "apk"),
    ]
});

/// Mise à jour silencieuse de l'application PC (format attendu par tauri-plugin-updater).
/// Seule la version annoncée dans « versions » est proposée, et seulement si sa signature
/// (`<installateur>.sig`) est publiée ; l'application la vérifie avec sa clé publique. Sinon : 204.
async fn desktop_update(State(st): State<AppState>, Path((target, current)): Path<(String, String)>) -> ApiResult<Response> {
    let none = || Ok(StatusCode::NO_CONTENT.into_response());
    let versions = sqlx::query_scalar::<_, Value>("SELECT value FROM app_config WHERE key = 'versions'")
        .fetch_optional(&st.db)
        .await?
        .unwrap_or_default();
    let Some(mut name) = versions[&target]["current"].as_str().and_then(|v| installer_name(&target, v, &current)) else {
        return none();
    };
    let dir = st.cfg.media_dir.join("download");
    // Versions publiées avant le changement de nom (VELOX, jusqu'à la 0.1.47).
    if !tokio::fs::try_exists(dir.join(&name)).await.unwrap_or(false) {
        name = name.replacen("Zouplin_", "VELOX_", 1);
    }
    let Ok(signature) = tokio::fs::read_to_string(dir.join(format!("{name}.sig"))).await else { return none() };
    if !tokio::fs::try_exists(dir.join(&name)).await.unwrap_or(false) {
        return none();
    }
    let base = st.cfg.public_url.trim_end_matches('/');
    Ok(Json(json!({
        "version": versions[&target]["current"],
        "url": format!("{base}/media/download/{name}"),
        "signature": signature.trim(),
    }))
    .into_response())
}

/// Installateur à proposer à une application en version `current`, ou rien si elle est à jour.
fn installer_name(target: &str, latest: &str, current: &str) -> Option<String> {
    let name = match target {
        "windows" => format!("Zouplin_{latest}_x64-setup.exe"),
        "linux" => format!("Zouplin_{latest}_amd64.AppImage"),
        _ => return None,
    };
    // Le nom doit être celui d'un installateur connu : une version mal saisie ne forme jamais un chemin.
    let known = PATTERNS.iter().any(|(re, _, _)| re.is_match(&name));
    (known && version_key(latest) > version_key(current)).then_some(name)
}

fn version_key(v: &str) -> Vec<u32> {
    v.split('.').map(|p| p.parse().unwrap_or(0)).collect()
}

/// Liste publique (sans connexion) : la page de téléchargement l'affiche, du plus récent au plus ancien.
async fn list(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let dir = st.cfg.media_dir.join("download");
    let mut files: Vec<(String, String, String, String, u64, i64)> = Vec::new();
    if let Ok(mut rd) = tokio::fs::read_dir(&dir).await {
        while let Ok(Some(e)) = rd.next_entry().await {
            let name = e.file_name().to_string_lossy().to_string();
            let Ok(meta) = e.metadata().await else { continue };
            if !meta.is_file() {
                continue;
            }
            for (re, platform, kind) in PATTERNS.iter() {
                if let Some(c) = re.captures(&name) {
                    let date = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_secs() as i64)
                        .unwrap_or(0);
                    files.push((platform.to_string(), kind.to_string(), c[1].to_string(), name.clone(), meta.len(), date));
                    break;
                }
            }
        }
    }
    files.sort_by(|a, b| version_key(&b.2).cmp(&version_key(&a.2)).then(a.1.cmp(&b.1)));
    let base = st.cfg.public_url.trim_end_matches('/');
    let versions = sqlx::query_scalar::<_, Value>("SELECT value FROM app_config WHERE key = 'versions'")
        .fetch_optional(&st.db)
        .await?
        .unwrap_or(json!({}));
    Ok(Json(json!({
        "versions": versions,
        "files": files.into_iter().map(|(platform, kind, version, name, size, date)| json!({
            "platform": platform, "kind": kind, "version": version, "name": name, "size": size,
            "date": date, "url": format!("{base}/media/download/{name}"),
        })).collect::<Vec<_>>(),
    })))
}

#[cfg(test)]
mod tests {
    use super::installer_name;

    #[test]
    fn desktop_installer() {
        assert_eq!(installer_name("windows", "0.1.45", "0.1.44").as_deref(), Some("Zouplin_0.1.45_x64-setup.exe"));
        assert_eq!(installer_name("linux", "0.2.0", "0.1.44").as_deref(), Some("Zouplin_0.2.0_amd64.AppImage"));
        assert_eq!(installer_name("windows", "0.1.44", "0.1.44"), None);
        assert_eq!(installer_name("windows", "0.1.9", "0.1.10"), None);
        assert_eq!(installer_name("windows", "../../9.9.9", "0.1.44"), None);
        assert_eq!(installer_name("android", "0.1.45", "0.1.44"), None);
    }
}
