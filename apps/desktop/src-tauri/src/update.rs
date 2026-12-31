//! Mise à jour sans réinstallation.
//! - Interface : le site publie `version.json` (date et empreinte SHA-256 de chaque fichier).
//!   L'application télécharge la nouvelle interface, la vérifie, puis la sert à la même adresse
//!   locale que l'interface embarquée : la session et les clés de chiffrement restent en place.
//!   Sans connexion, la dernière interface téléchargée (ou celle d'origine) s'ouvre normalement.
//! - Application (rare) : installateur signé, vérifié puis lancé en silence par tauri-plugin-updater.

use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, RwLock};
use std::time::Duration;
use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::{Assets, Runtime};
use tauri_plugin_updater::UpdaterExt;

const SITE: &str = "https://chat.velox-panel.org";
const MANIFEST: &str = "version.json";
/// Fichier qui contient le nom du dossier de l'interface utilisée.
const POINTER: &str = "actuelle";
/// Présent entre l'application d'une interface et son premier démarrage réussi.
const TRIAL: &str = "essai";
const MAX_FILES: usize = 300;
const MAX_TOTAL: u64 = 80 * 1024 * 1024;

type Files = HashMap<String, Vec<u8>>;

struct Interface {
    built: i64,
    files: Files,
}

#[derive(Deserialize)]
struct Entry {
    path: String,
    size: u64,
    sha256: String,
}

#[derive(Deserialize)]
struct Manifest {
    built: i64,
    files: Vec<Entry>,
}

static DIR: OnceLock<PathBuf> = OnceLock::new();
static ACTIVE: RwLock<Option<Interface>> = RwLock::new(None);
static STAGED: Mutex<Option<Interface>> = Mutex::new(None);
/// Un seul téléchargement à la fois.
static CHECKING: tauri::async_runtime::Mutex<()> = tauri::async_runtime::Mutex::const_new(());

/// Site interrogé ; en développement, `VELOX_UPDATE_SITE` permet un serveur d'essai.
fn site() -> String {
    if cfg!(debug_assertions) {
        if let Ok(s) = std::env::var("VELOX_UPDATE_SITE") {
            return s;
        }
    }
    SITE.into()
}

// ------------------------------------------------------------------ Fichiers servis à la fenêtre

/// Interface téléchargée si elle existe, sinon interface embarquée.
pub struct LiveAssets<R: Runtime> {
    embedded: Box<dyn Assets<R>>,
}

impl<R: Runtime> Assets<R> for LiveAssets<R> {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        let path = key.as_ref().trim_start_matches('/');
        if let Some(data) = ACTIVE.read().ok().and_then(|a| a.as_ref()?.files.get(path).cloned()) {
            return Some(Cow::Owned(data));
        }
        self.embedded.get(key)
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        self.embedded.iter()
    }
    fn csp_hashes(&self, html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        self.embedded.csp_hashes(html_path)
    }
}

/// À appeler avant la création de la fenêtre : choisit l'interface à afficher.
pub fn install<R: Runtime>(ctx: &mut tauri::Context<R>) {
    struct Empty;
    impl<R: Runtime> Assets<R> for Empty {
        fn get(&self, _: &AssetKey) -> Option<Cow<'_, [u8]>> {
            None
        }
        fn iter(&self) -> Box<AssetsIter<'_>> {
            Box::new(std::iter::empty())
        }
        fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
            Box::new(std::iter::empty())
        }
    }
    let embedded = ctx.set_assets(Box::new(Empty));
    let embedded_built = embedded
        .get(&AssetKey::from(MANIFEST))
        .and_then(|d| serde_json::from_slice::<Manifest>(&d).ok())
        .map_or(0, |m| m.built);
    if let Some(base) = data_dir() {
        let dir = base.join(&ctx.config().identifier).join("interface");
        let live = start_interface(&dir, embedded_built);
        if let Ok(mut a) = ACTIVE.write() {
            *a = live;
        }
        let _ = DIR.set(dir);
    }
    ctx.set_assets(Box::new(LiveAssets { embedded }));
}

/// Dossier des données locales de l'utilisateur (le même que celui choisi par Tauri).
fn data_dir() -> Option<PathBuf> {
    let var = |k| std::env::var_os(k).map(PathBuf::from).filter(|p| p.is_absolute());
    if cfg!(windows) {
        var("LOCALAPPDATA")
    } else {
        var("XDG_DATA_HOME").or_else(|| var("HOME").map(|h| h.join(".local/share")))
    }
}

/// Interface téléchargée à utiliser au démarrage. Rien si elle est absente, abîmée, plus ancienne
/// que celle de l'application, ou si son premier démarrage n'a jamais abouti.
fn start_interface(dir: &Path, embedded_built: i64) -> Option<Interface> {
    if dir.join(TRIAL).exists() {
        forget(dir);
        return None;
    }
    let built: i64 = std::fs::read_to_string(dir.join(POINTER)).ok()?.trim().parse().ok()?;
    let loaded = (built > embedded_built).then(|| load(&dir.join(built.to_string()), built)).flatten();
    if loaded.is_none() {
        forget(dir);
    }
    loaded
}

fn forget(dir: &Path) {
    let _ = std::fs::remove_file(dir.join(POINTER));
    let _ = std::fs::remove_file(dir.join(TRIAL));
}

fn load(dir: &Path, built: i64) -> Option<Interface> {
    let m = parse_manifest(&std::fs::read(dir.join(MANIFEST)).ok()?).ok()?;
    if m.built != built {
        return None;
    }
    let mut files = Files::new();
    for e in m.files {
        let data = std::fs::read(dir.join(&e.path)).ok()?;
        if !matches_entry(&data, &e) {
            return None;
        }
        files.insert(e.path, data);
    }
    Some(Interface { built, files })
}

fn save(dir: &Path, manifest: &[u8], files: &Files) -> std::io::Result<()> {
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir_all(dir.join("assets"))?;
    for (path, data) in files {
        std::fs::write(dir.join(path), data)?;
    }
    std::fs::write(dir.join(MANIFEST), manifest)
}

/// Efface les interfaces téléchargées autres que `keep`.
fn clean(dir: &Path, keep: i64) {
    let keep = keep.to_string();
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        // Seulement les dossiers créés ici, nommés par une date en chiffres.
        if name != keep && name.bytes().all(|b| b.is_ascii_digit()) && e.file_type().is_ok_and(|t| t.is_dir()) {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

// ------------------------------------------------------------------ Vérification

/// `nom.ext` ou `assets/nom.ext` : aucun autre chemin n'est accepté.
fn safe_path(p: &str) -> bool {
    let name = p.strip_prefix("assets/").unwrap_or(p);
    !name.is_empty()
        && name.len() <= 150
        && !name.starts_with('.')
        && !name.ends_with('.')
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn parse_manifest(data: &[u8]) -> Result<Manifest, String> {
    let m: Manifest = serde_json::from_slice(data).map_err(|e| e.to_string())?;
    let total = m.files.iter().try_fold(0u64, |n, e| n.checked_add(e.size)).unwrap_or(u64::MAX);
    if m.built <= 0
        || m.files.len() > MAX_FILES
        || total > MAX_TOTAL
        || !m.files.iter().all(|e| safe_path(&e.path) && e.path != MANIFEST)
        || !m.files.iter().any(|e| e.path == "index.html")
    {
        return Err("version.json refusé".into());
    }
    Ok(m)
}

fn matches_entry(data: &[u8], e: &Entry) -> bool {
    let hex: String = Sha256::digest(data).iter().map(|b| format!("{b:02x}")).collect();
    data.len() as u64 == e.size && hex == e.sha256
}

async fn fetch(client: &reqwest::Client, url: &str, max: u64) -> Result<Vec<u8>, String> {
    let mut res = client.get(url).send().await.and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        if (out.len() + chunk.len()) as u64 > max {
            return Err("fichier trop gros".into());
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

/// Télécharge l'interface en ligne si elle est plus récente que `built`. Vrai si elle est prête.
async fn stage(site: &str, dir: &Path, built: i64) -> Result<bool, String> {
    let client = reqwest::Client::builder()
        .user_agent(concat!("Zouplin-Desktop/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let raw = fetch(&client, &format!("{site}/{MANIFEST}"), 1024 * 1024).await?;
    let m = parse_manifest(&raw)?;
    if m.built <= built {
        return Ok(false);
    }
    if STAGED.lock().map_err(|e| e.to_string())?.as_ref().is_some_and(|s| s.built == m.built) {
        return Ok(true);
    }
    let mut files = Files::new();
    for e in m.files {
        let data = fetch(&client, &format!("{site}/{}", e.path), e.size).await?;
        // Site en cours de déploiement ou réponse abîmée : on réessaiera à la prochaine vérification.
        if !matches_entry(&data, &e) {
            return Err(format!("empreinte incorrecte : {}", e.path));
        }
        files.insert(e.path, data);
    }
    save(&dir.join(m.built.to_string()), &raw, &files).map_err(|e| e.to_string())?;
    *STAGED.lock().map_err(|e| e.to_string())? = Some(Interface { built: m.built, files });
    Ok(true)
}

/// L'interface téléchargée devient celle de l'application (affichée au prochain rechargement).
fn activate(dir: &Path) -> Result<(), String> {
    let next = STAGED.lock().map_err(|e| e.to_string())?.take().ok_or("aucune mise à jour prête")?;
    std::fs::write(dir.join(TRIAL), "").map_err(|e| e.to_string())?;
    std::fs::write(dir.join(POINTER), next.built.to_string()).map_err(|e| e.to_string())?;
    clean(dir, next.built);
    *ACTIVE.write().map_err(|e| e.to_string())? = Some(next);
    Ok(())
}

// ------------------------------------------------------------------ Commandes appelées par l'interface

#[tauri::command]
pub async fn ui_update_check(built: i64) -> Result<bool, String> {
    // Zouplin Beta garde son interface : celle du site officiel ne correspond pas à son serveur.
    if cfg!(feature = "beta") {
        return Ok(false);
    }
    let dir = DIR.get().ok_or("dossier de données introuvable")?;
    let _one = CHECKING.lock().await;
    stage(&site(), dir, built).await
}

#[tauri::command]
pub fn ui_update_apply() -> Result<(), String> {
    activate(DIR.get().ok_or("dossier de données introuvable")?)
}

/// L'interface a démarré correctement : elle est gardée pour les prochains lancements.
#[tauri::command]
pub fn ui_update_ok() {
    if let Some(dir) = DIR.get() {
        let _ = std::fs::remove_file(dir.join(TRIAL));
    }
}

/// Installe la nouvelle version de l'application puis la relance. Une erreur ramène l'interface au
/// téléchargement classique (paquet .deb, signature absente, pas de connexion…).
#[tauri::command]
pub async fn native_update(app: tauri::AppHandle) -> Result<(), String> {
    if cfg!(feature = "beta") {
        return Err("Zouplin Beta ne se met pas à jour toute seule".into());
    }
    if cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_none() {
        return Err("mise à jour automatique réservée à la version AppImage".into());
    }
    let update = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("aucune mise à jour publiée")?;
    // Sous Windows, l'installateur ferme Zouplin et le relance lui-même.
    update.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    fn sha(d: &[u8]) -> String {
        Sha256::digest(d).iter().map(|b| format!("{b:02x}")).collect()
    }

    /// Petit site d'essai ; `bad` renvoie un script différent de celui annoncé.
    fn serve(built: i64, bad: bool) -> String {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", l.local_addr().unwrap());
        let (html, js) = (b"<html>v2</html>".to_vec(), b"console.log(2)".to_vec());
        let manifest = format!(
            r#"{{"built":{built},"files":[{{"path":"index.html","size":{},"sha256":"{}"}},{{"path":"assets/a.js","size":{},"sha256":"{}"}}]}}"#,
            html.len(), sha(&html), js.len(), sha(&js)
        );
        std::thread::spawn(move || {
            for s in l.incoming() {
                let mut s = s.unwrap();
                let mut buf = [0u8; 2048];
                let n = s.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]).into_owned();
                let body: Vec<u8> = match req.split(' ').nth(1).unwrap_or("") {
                    "/version.json" => manifest.clone().into_bytes(),
                    "/index.html" => html.clone(),
                    _ if bad => b"console.log(9)".to_vec(),
                    _ => js.clone(),
                };
                let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = s.write_all(&body);
            }
        });
        url
    }

    #[test]
    fn paths() {
        for ok in ["index.html", "assets/index-B_1a.js", "icon-192.png"] {
            assert!(safe_path(ok), "{ok}");
        }
        for ko in ["", "../x", "assets/../x", "/etc", "a/b.js", "C:\\x", "assets/", ".x", "a:b", "assets/assets/x", "x."] {
            assert!(!safe_path(ko), "{ko}");
        }
    }

    // Un seul test pour tout le cycle : l'interface préparée est un état global.
    #[test]
    fn cycle() {
        let dir = std::env::temp_dir().join(format!("velox-maj-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let run = |site: String, built| tauri::async_runtime::block_on(stage(&site, &dir, built));

        assert_eq!(run(serve(200, false), 200), Ok(false), "déjà à jour");
        assert!(run(serve(200, true), 100).is_err(), "fichier modifié refusé");
        assert!(activate(&dir).is_err(), "rien à appliquer");
        assert_eq!(run(serve(200, false), 100), Ok(true));
        activate(&dir).unwrap();
        assert_eq!(ACTIVE.read().unwrap().as_ref().unwrap().files["index.html"], b"<html>v2</html>");

        // Démarrage confirmé : gardée ; application plus récente : ignorée.
        std::fs::remove_file(dir.join(TRIAL)).unwrap();
        assert_eq!(start_interface(&dir, 100).unwrap().built, 200);
        assert!(start_interface(&dir, 300).is_none());

        // Fichier abîmé sur le disque : retour à l'interface embarquée.
        assert_eq!(run(serve(400, false), 100), Ok(true));
        activate(&dir).unwrap();
        assert!(!dir.join("200").exists(), "ancienne interface effacée");
        std::fs::remove_file(dir.join(TRIAL)).unwrap();
        std::fs::write(dir.join("400/assets/a.js"), "x").unwrap();
        assert!(start_interface(&dir, 100).is_none());

        // Interface qui n'a jamais démarré : abandonnée au lancement suivant.
        assert_eq!(run(serve(500, false), 100), Ok(true));
        activate(&dir).unwrap();
        assert!(start_interface(&dir, 100).is_none());
        assert!(!dir.join(POINTER).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
