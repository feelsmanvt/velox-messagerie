//! Présence Discord (Rich Presence) : tant que Zouplin est ouvert, le profil Discord de
//! l'utilisateur affiche « Joue à Zouplin » avec le logo et un bouton « Rejoindre Zouplin ».
//! - Passe par l'IPC local de Discord (canal nommé `discord-ipc-N`) : rien ne sort du PC
//!   à part ce que Discord affiche lui-même. Aucun jeton, aucun secret.
//! - Discord fermé : on ne fait rien et on réessaie toutes les 15 secondes, sans jamais planter.
//! - Désactivable dans Paramètres → Confidentialité (commande `set_discord_presence`).

use discord_rich_presence::activity::{Activity, Assets, Button, Timestamps};
use discord_rich_presence::{DiscordIpc, DiscordIpcClient};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Application « Zouplin » du portail développeur Discord (identifiant public, pas un secret).
const APP_ID: &str = "1580660201009315916";
/// Clé de l'image « Rich Presence Art Asset » téléversée sur le portail.
const LOGO_ASSET: &str = "velox";
/// Page d'inscription ouverte par le bouton.
const SIGNUP_URL: &str = "https://chat.velox-panel.org/?inscription";

/// Délai entre deux tentatives de connexion quand Discord n'est pas lancé.
const RETRY: Duration = Duration::from_secs(15);
/// Renvoi périodique de l'activité : détecte la fermeture de Discord (écriture refusée).
const REFRESH: Duration = Duration::from_secs(60);

enum Msg {
    Enabled(bool),
    Quit,
}

static TX: OnceLock<Mutex<Sender<Msg>>> = OnceLock::new();

fn send(msg: Msg) {
    if let Some(tx) = TX.get() {
        if let Ok(tx) = tx.lock() {
            let _ = tx.send(msg);
        }
    }
}

/// Active ou coupe la présence (réglage de l'appareil, appliqué au démarrage par l'interface).
pub fn set_enabled(enabled: bool) {
    send(Msg::Enabled(enabled));
}

/// Retire la présence à la fermeture de l'application (Discord la retire aussi tout seul
/// quand le processus disparaît : ceci n'est qu'un nettoyage poli).
pub fn shutdown() {
    send(Msg::Quit);
}

fn activity(start: i64) -> Activity<'static> {
    Activity::new()
        .name("Zouplin")
        .details("Messagerie, salons vocaux et serveurs")
        .assets(Assets::new().large_image(LOGO_ASSET).large_text("Zouplin"))
        .timestamps(Timestamps::new().start(start))
        .buttons(vec![Button::new("Rejoindre Zouplin", SIGNUP_URL)])
}

/// Envoie l'activité et lit la réponse de Discord (garde le canal vidé, et une erreur
/// signale que Discord a été fermé).
fn push(client: &mut DiscordIpcClient, start: i64) -> bool {
    client.set_activity(activity(start)).is_ok() && client.recv().is_ok()
}

/// Démarre le fil de la présence Discord. Activée par défaut.
pub fn start() {
    if APP_ID.is_empty() || TX.get().is_some() {
        return;
    }
    let (tx, rx) = channel::<Msg>();
    if TX.set(Mutex::new(tx)).is_err() {
        return;
    }
    let start = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let _ = std::thread::Builder::new().name("velox-discord".into()).spawn(move || {
        let mut enabled = true;
        let mut client: Option<DiscordIpcClient> = None;
        let mut last_push = Instant::now();
        // Petit délai : l'interface a le temps d'envoyer le réglage « désactivé » avant
        // la première connexion (pas d'apparition furtive sur Discord).
        let mut wait = Duration::from_secs(3);
        loop {
            match rx.recv_timeout(wait) {
                Ok(Msg::Enabled(v)) => enabled = v,
                Ok(Msg::Quit) | Err(RecvTimeoutError::Disconnected) => {
                    if let Some(mut c) = client.take() {
                        let _ = c.clear_activity();
                        let _ = c.close();
                    }
                    return;
                }
                Err(RecvTimeoutError::Timeout) => {}
            }
            wait = RETRY;
            match (enabled, client.is_some()) {
                (true, false) => {
                    let mut c = DiscordIpcClient::new(APP_ID);
                    if c.connect().is_ok() && push(&mut c, start) {
                        client = Some(c);
                        last_push = Instant::now();
                    }
                }
                (true, true) => {
                    if last_push.elapsed() >= REFRESH {
                        let ok = client.as_mut().is_some_and(|c| push(c, start));
                        if ok {
                            last_push = Instant::now();
                        } else {
                            // Discord fermé ou redémarré : on se reconnectera au prochain tour.
                            client = None;
                        }
                    }
                }
                (false, true) => {
                    if let Some(mut c) = client.take() {
                        let _ = c.clear_activity().and_then(|_| c.recv().map(|_| ()));
                        let _ = c.close();
                    }
                }
                (false, false) => {}
            }
        }
    });
}
