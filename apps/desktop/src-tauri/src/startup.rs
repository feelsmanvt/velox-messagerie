//! Démarrage avec Windows (clé « Run » de la personne, sans droits d'administrateur) et raccourcis
//! clavier qui marchent quand Zouplin n'est pas au premier plan.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// Argument ajouté au démarrage de Windows : aucune fenêtre ne s'ouvre.
pub const SMALL: &str = "--reduit";

pub fn started_small() -> bool {
    std::env::args().skip(1).any(|a| a == SMALL)
}

#[derive(Serialize, Deserialize)]
pub struct Autostart {
    on: bool,
    small: bool,
}

#[cfg(windows)]
mod run_key {
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::*;

    const PATH: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const NAME: &str = if cfg!(feature = "beta") { "Zouplin Beta" } else { "Zouplin" };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    pub fn read() -> Option<String> {
        let mut buf = [0u16; 1024];
        let mut len = std::mem::size_of_val(&buf) as u32;
        // SAFETY : `buf` et `len` décrivent la même mémoire, valable pendant l'appel.
        let r = unsafe { RegGetValueW(HKEY_CURRENT_USER, wide(PATH).as_ptr(), wide(NAME).as_ptr(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut len) };
        (r == ERROR_SUCCESS).then(|| String::from_utf16_lossy(&buf[..(len as usize / 2).saturating_sub(1)]))
    }

    pub fn write(value: Option<&str>) -> Result<(), String> {
        let (path, name) = (wide(PATH), wide(NAME));
        // SAFETY : chaînes terminées par zéro, vivantes pendant l'appel.
        let r = unsafe {
            match value {
                Some(v) => {
                    let v = wide(v);
                    RegSetKeyValueW(HKEY_CURRENT_USER, path.as_ptr(), name.as_ptr(), REG_SZ, v.as_ptr().cast(), (v.len() * 2) as u32)
                }
                None => RegDeleteKeyValueW(HKEY_CURRENT_USER, path.as_ptr(), name.as_ptr()),
            }
        };
        if r == ERROR_SUCCESS || (value.is_none() && r == ERROR_FILE_NOT_FOUND) { Ok(()) } else { Err(format!("Windows a refusé ce réglage (erreur {r})")) }
    }
}

#[tauri::command]
pub fn autostart_get() -> Autostart {
    #[cfg(windows)]
    if let Some(v) = run_key::read() {
        return Autostart { on: true, small: v.contains(SMALL) };
    }
    Autostart { on: false, small: true }
}

#[tauri::command]
pub fn autostart_set(on: bool, small: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let line = format!("\"{}\"{}", exe.display(), if small { format!(" {SMALL}") } else { String::new() });
        return run_key::write(on.then_some(line.as_str()));
    }
    #[cfg(not(windows))]
    {
        let _ = (on, small);
        Err("Réglage disponible sous Windows".into())
    }
}

#[derive(Deserialize)]
pub struct Hotkey {
    id: String,
    keys: String,
}

/// Remplace les touches réservées ; renvoie celles que Windows a refusées (prises par un autre programme).
/// La page reçoit seulement le nom de l'action, parmi une liste fixe.
#[tauri::command]
pub fn set_hotkeys(app: AppHandle, list: Vec<Hotkey>) -> Vec<String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let mut taken = Vec::new();
    for h in list.into_iter().take(5) {
        let Some(id) = ["mute", "deafen", "overlay", "reply"].into_iter().find(|x| *x == h.id) else { continue };
        // Une touche seule serait volée à tous les programmes, sauf F1 à F24.
        let f_key = h.keys.rsplit('+').next().is_some_and(|k| k.len() > 1 && k.starts_with('f') && k[1..].parse::<u8>().is_ok());
        if !f_key && !h.keys.contains("ctrl+") && !h.keys.contains("alt+") {
            continue;
        }
        let ok = gs.on_shortcut(h.keys.as_str(), move |app, _, e| {
            if e.state == ShortcutState::Pressed {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.eval(format!("window.__veloxHotkey && window.__veloxHotkey('{id}')"));
                }
            }
        });
        if ok.is_err() {
            taken.push(id.to_string());
        }
    }
    taken
}
