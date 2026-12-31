//! Zouplin Beta : démarre le serveur d'essai placé à côté du programme (dossier `serveur`), l'attend,
//! et l'arrête à la fermeture. Le serveur n'écoute que sur ce PC (127.0.0.1) et a sa propre base.

use std::net::{SocketAddr, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri_plugin_notification::NotificationExt;

const PORT: u16 = 8093;
static SERVER: Mutex<Option<Child>> = Mutex::new(None);

fn ready() -> bool {
    TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], PORT)), Duration::from_millis(300)).is_ok()
}

fn launch() -> std::io::Result<Child> {
    let dir = std::env::current_exe()?.with_file_name("serveur");
    let log = std::fs::File::create(dir.join("journal.log"))?;
    let mut cmd = Command::new(dir.join("velox-server.exe"));
    // Le serveur lit ses réglages dans `serveur/.env`.
    cmd.current_dir(&dir).stdin(Stdio::null()).stderr(log.try_clone()?).stdout(log);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.spawn()
}

/// Avant l'ouverture de la page : elle a besoin du serveur dès sa première requête.
pub fn start(app: &tauri::AppHandle) {
    if ready() {
        return;
    }
    let error = match launch() {
        Ok(child) => {
            if let Ok(mut s) = SERVER.lock() {
                *s = Some(child);
            }
            let begin = Instant::now();
            while begin.elapsed() < Duration::from_secs(25) {
                if ready() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            "Le serveur d'essai ne répond pas. Détails dans serveur\\journal.log.".to_string()
        }
        Err(e) => format!("Serveur d'essai introuvable : gardez velox-beta.exe à côté du dossier « serveur » ({e})."),
    };
    let _ = app.notification().builder().title("Zouplin Beta").body(error).show();
}

pub fn stop() {
    if let Some(mut child) = SERVER.lock().ok().and_then(|mut s| s.take()) {
        let _ = child.kill();
    }
}
