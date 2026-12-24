//! Détection locale de l'activité (rich presence).

use serde::Serialize;
use sysinfo::{ProcessesToUpdate, System};

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Activity {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<String>,
}

/// Exécutables reconnus → nom affiché.
const GAMES: &[(&str, &str)] = &[
    ("league of legends.exe", "League of Legends"),
    ("valorant-win64-shipping.exe", "VALORANT"),
    ("fortniteclient-win64-shipping.exe", "Fortnite"),
    ("cs2.exe", "Counter-Strike 2"),
    ("r5apex.exe", "Apex Legends"),
    ("r5apex_dx12.exe", "Apex Legends"),
    ("rocketleague.exe", "Rocket League"),
    ("gta5.exe", "Grand Theft Auto V"),
    ("gta5_enhanced.exe", "Grand Theft Auto V"),
    ("eldenring.exe", "Elden Ring"),
    ("overwatch.exe", "Overwatch 2"),
    ("robloxplayerbeta.exe", "Roblox"),
    ("minecraft.windows.exe", "Minecraft"),
    ("javaw.exe#minecraft", "Minecraft"),
    ("dota2.exe", "Dota 2"),
    ("rainbowsix.exe", "Rainbow Six Siege"),
    ("cod.exe", "Call of Duty"),
    ("fifa23.exe", "EA SPORTS FC"),
    ("fc25.exe", "EA SPORTS FC 25"),
    ("fc26.exe", "EA SPORTS FC 26"),
    ("eurotrucks2.exe", "Euro Truck Simulator 2"),
    ("terraria.exe", "Terraria"),
    ("stardew valley.exe", "Stardew Valley"),
    ("hollow_knight.exe", "Hollow Knight"),
    ("cyberpunk2077.exe", "Cyberpunk 2077"),
    ("bg3.exe", "Baldur's Gate 3"),
    ("bg3_dx11.exe", "Baldur's Gate 3"),
    ("helldivers2.exe", "Helldivers 2"),
    ("palworld-win64-shipping.exe", "Palworld"),
    ("genshinimpact.exe", "Genshin Impact"),
    ("starrail.exe", "Honkai: Star Rail"),
    ("wow.exe", "World of Warcraft"),
    ("hearthstone.exe", "Hearthstone"),
    ("diablo iv.exe", "Diablo IV"),
    ("among us.exe", "Among Us"),
    ("pubg.exe", "PUBG: Battlegrounds"),
    ("tslgame.exe", "PUBG: Battlegrounds"),
    ("destiny2.exe", "Destiny 2"),
    ("warframe.x64.exe", "Warframe"),
    ("thefinals.exe", "THE FINALS"),
    ("marvel-win64-shipping.exe", "Marvel Rivals"),
];

/// Dossiers d'installation qui ne sont pas des jeux (Steam / Epic).
const NOT_GAMES: &[&str] = &[
    "steamworks shared", "steam controller configs", "steamvr", "wallpaper_engine", "wallpaper engine", "soundpad",
    "launcher", "directx", "epic online services", "lively wallpaper", "obs studio", "spacewar",
];

/// Nom de jeu déduit du chemin : …\steamapps\common\<Jeu>\… ou …\Epic Games\<Jeu>\…
fn game_from_path(path: &str) -> Option<String> {
    let low = path.to_lowercase().replace('/', "\\");
    for marker in ["\\steamapps\\common\\", "\\epic games\\", "\\riot games\\", "\\ubisoft game launcher\\games\\", "\\ea games\\", "\\gog galaxy\\games\\"] {
        if let Some(i) = low.find(marker) {
            let start = i + marker.len();
            let full = path.replace('/', "\\");
            // Les minuscules peuvent changer la longueur (accents) : découpe protégée.
            let Some(orig) = full.get(start..) else { return None };
            let name = orig.split('\\').next().unwrap_or("").trim();
            let lname = name.to_lowercase();
            if name.is_empty() || NOT_GAMES.iter().any(|n| lname == *n || lname.starts_with(n)) || lname == "riot client" {
                return None;
            }
            return Some(name.replace('_', " "));
        }
    }
    None
}

/// Onglet de navigateur : « Vidéo - YouTube », « Chaîne - Twitch », Netflix…
fn from_browser_title(t: &str) -> Option<Activity> {
    let clean = |s: &str| -> String {
        // « (3) Titre » : compteur de notifications de YouTube
        let s = s.trim();
        let s = if s.starts_with('(') { s.split_once(") ").map(|x| x.1).unwrap_or(s) } else { s };
        s.chars().take(100).collect()
    };
    // Le navigateur ajoute « - Google Chrome », « — Mozilla Firefox », « et 2 autres pages - Profil 1 - Microsoft Edge »…
    let mut t = t.to_string();
    for b in [" - Google Chrome", " — Mozilla Firefox", " - Mozilla Firefox", " - Microsoft\u{200b} Edge", " - Microsoft Edge", " - Opera", " - Brave", " - Vivaldi"] {
        if let Some(i) = t.find(b) {
            t.truncate(i);
        }
    }
    if let Some(i) = t.find(" et ").filter(|_| t.contains(" autres pages")) {
        t.truncate(i);
    }
    let t = t.trim();
    if let Some(x) = t.strip_suffix(" - YouTube Music") {
        return Some(Activity { kind: "listening", name: "YouTube Music".into(), details: Some(clean(x)) });
    }
    if let Some(x) = t.strip_suffix(" - YouTube") {
        return Some(Activity { kind: "watching", name: "YouTube".into(), details: Some(clean(x)) });
    }
    if let Some(x) = t.strip_suffix(" - Twitch") {
        return Some(Activity { kind: "watching", name: "Twitch".into(), details: Some(clean(x)) });
    }
    if t == "Netflix" || t.ends_with(" | Netflix") || t.ends_with(" - Netflix") {
        return Some(Activity { kind: "watching", name: "Netflix".into(), details: None });
    }
    for (suffix, name) in [(" | Disney+", "Disney+"), (" - Prime Video", "Prime Video"), ("Prime Video", "Prime Video"), (" - Crunchyroll", "Crunchyroll"), (" | Crunchyroll", "Crunchyroll")] {
        if t.ends_with(suffix) {
            let d = t.trim_end_matches(suffix).trim();
            return Some(Activity { kind: "watching", name: name.into(), details: (!d.is_empty()).then(|| clean(d)) });
        }
    }
    if let Some(x) = t.strip_suffix(" - Deezer") {
        return Some(Activity { kind: "listening", name: "Deezer".into(), details: Some(clean(x)) });
    }
    if let Some((track, _)) = t.split_once(" • Spotify") {
        return Some(Activity { kind: "listening", name: "Spotify".into(), details: Some(clean(track)) });
    }
    None
}

pub fn detect() -> Option<Activity> {
    use sysinfo::{ProcessRefreshKind, UpdateKind};
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet));
    let mut names: Vec<(String, u32)> = sys
        .processes()
        .iter()
        .map(|(pid, p)| (p.name().to_string_lossy().to_lowercase(), pid.as_u32()))
        .collect();
    names.sort();
    let titles = window_titles();
    let title_of = |pid: u32| titles.iter().find(|(p, _)| *p == pid).map(|(_, t)| t.clone());

    // 1. Jeux connus
    for (exe, label) in GAMES {
        if let Some((proc_name, marker)) = exe.split_once('#') {
            // Ex. Minecraft Java : javaw.exe dont une fenêtre contient « minecraft ».
            let hit = names.iter().any(|(n, pid)| {
                n == proc_name && titles.iter().any(|(p, t)| p == pid && t.to_lowercase().contains(marker))
            });
            if hit {
                return Some(Activity { kind: "playing", name: label.to_string(), details: None });
            }
        } else if names.iter().any(|(n, _)| n == exe) {
            return Some(Activity { kind: "playing", name: label.to_string(), details: None });
        }
    }

    // 2. Tout autre jeu installé par Steam, Epic, Riot, Ubisoft, EA ou GOG (comme Discord),
    //    seulement s'il a une fenêtre visible (pas un service en arrière-plan).
    for (pid, p) in sys.processes() {
        let Some(path) = p.exe().and_then(|x| x.to_str()) else { continue };
        if let Some(game) = game_from_path(path) {
            if titles.iter().any(|(tp, _)| *tp == pid.as_u32()) {
                return Some(Activity { kind: "playing", name: game, details: None });
            }
        }
    }

    // 3. Musique : Spotify affiche « Artiste - Titre » dans sa fenêtre pendant la lecture.
    for (n, pid) in &names {
        if n == "spotify.exe" {
            if let Some(t) = title_of(*pid) {
                if let Some((artist, track)) = t.split_once(" - ") {
                    return Some(Activity { kind: "listening", name: "Spotify".into(), details: Some(format!("{track} — {artist}")) });
                }
            }
        }
    }

    // 4. Navigateurs : YouTube, Twitch, Netflix, Disney+, Prime Video, Crunchyroll, Deezer, Spotify Web.
    const BROWSERS: &[&str] = &["chrome.exe", "msedge.exe", "firefox.exe", "opera.exe", "opera_gx.exe", "brave.exe", "vivaldi.exe"];
    let mut watching: Option<Activity> = None;
    for (n, pid) in &names {
        if !BROWSERS.contains(&n.as_str()) {
            continue;
        }
        for (p, t) in &titles {
            if p == pid {
                if let Some(a) = from_browser_title(t) {
                    if a.kind == "listening" {
                        return Some(a);
                    }
                    watching.get_or_insert(a);
                }
            }
        }
    }

    // 5. Lecteurs vidéo
    for (n, pid) in &names {
        if n == "vlc.exe" {
            if let Some(t) = title_of(*pid) {
                let media = t.trim_end_matches(" - Lecteur multimédia VLC").trim_end_matches(" - VLC media player");
                if media != t && !media.is_empty() {
                    return Some(Activity { kind: "watching", name: "VLC".into(), details: Some(media.chars().take(100).collect()) });
                }
            }
        }
    }
    watching
}

/// Titres de toutes les fenêtres visibles : (pid, titre).
#[cfg(windows)]
fn window_titles() -> Vec<(u32, String)> {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible};

    unsafe extern "system" fn cb(hwnd: HWND, lp: LPARAM) -> BOOL {
        let out = &mut *(lp as *mut Vec<(u32, String)>);
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let mut owner = 0u32;
        GetWindowThreadProcessId(hwnd, &mut owner);
        let mut buf = [0u16; 512];
        let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if len > 0 {
            out.push((owner, String::from_utf16_lossy(&buf[..len as usize])));
        }
        1
    }

    let mut out: Vec<(u32, String)> = Vec::new();
    unsafe {
        EnumWindows(Some(cb), &mut out as *mut Vec<(u32, String)> as LPARAM);
    }
    out
}

#[cfg(not(windows))]
fn window_titles() -> Vec<(u32, String)> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chemins_de_jeux() {
        assert_eq!(game_from_path(r"D:\SteamLibrary\steamapps\common\Hades II\Hades2.exe").as_deref(), Some("Hades II"));
        assert_eq!(game_from_path(r"C:\Program Files\Epic Games\RocketLeague\Binaries\RL.exe").as_deref(), Some("RocketLeague"));
        assert_eq!(game_from_path(r"C:\Program Files (x86)\Steam\steamapps\common\wallpaper_engine\wallpaper64.exe"), None);
        assert_eq!(game_from_path(r"C:\Windows\explorer.exe"), None);
    }

    #[test]
    fn onglets() {
        let a = from_browser_title("(3) Lofi beats - YouTube - Google Chrome").unwrap();
        assert_eq!((a.kind, a.name.as_str(), a.details.as_deref()), ("watching", "YouTube", Some("Lofi beats")));
        let a = from_browser_title("zerator - Twitch — Mozilla Firefox").unwrap();
        assert_eq!(a.name, "Twitch");
        assert!(from_browser_title("Gmail - Google Chrome").is_none());
    }
}
