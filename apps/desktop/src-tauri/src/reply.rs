//! Répondre depuis le jeu : la carte d'un message, au-dessus du jeu. Les clics et le clavier passent au
//! travers tant que la personne n'a pas appuyé sur son raccourci ; ensuite le jeu retrouve la main.

use std::sync::atomic::{AtomicIsize, Ordering};
use tauri::{AppHandle, LogicalPosition, Manager, WebviewUrl, WebviewWindowBuilder};

const LABEL: &str = "reply";
/// Fenêtre utilisée avant la réponse (le jeu).
static GAME: AtomicIsize = AtomicIsize::new(0);

/// `state` : données seulement ; la page les affiche en texte, jamais comme du code.
#[tauri::command]
pub async fn reply_show(app: AppHandle, state: serde_json::Value) -> Result<(), String> {
    let err = |e: tauri::Error| e.to_string();
    let data = serde_json::to_string(&state).map_err(|e| e.to_string())?;
    if let Some(w) = app.get_webview_window(LABEL) {
        return w.eval(format!("window.veloxReply && window.veloxReply({data})")).map_err(err);
    }
    let (width, height) = (420.0, 190.0);
    let w = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("reply.html".into()))
        .title("Zouplin, répondre")
        .inner_size(width, height)
        .initialization_script(format!("window.__veloxState = {data};"))
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .build()
        .map_err(err)?;
    w.set_ignore_cursor_events(true).map_err(err)?;
    let game = crate::overlay::active_center().and_then(|(x, y)| app.monitor_from_point(x, y).ok().flatten());
    if let Some(m) = game.or(app.primary_monitor().map_err(err)?) {
        let (pos, size) = (m.position().to_logical::<f64>(m.scale_factor()), m.size().to_logical::<f64>(m.scale_factor()));
        w.set_position(LogicalPosition::new(pos.x + (size.width - width) / 2.0, pos.y + size.height - height - 60.0)).map_err(err)?;
    }
    crate::overlay::raise(&w);
    Ok(())
}

/// Le raccourci a été pressé : la carte prend le clavier.
#[tauri::command]
pub async fn reply_focus(app: AppHandle) -> Result<(), String> {
    let Some(w) = app.get_webview_window(LABEL) else { return Ok(()) };
    let err = |e: tauri::Error| e.to_string();
    #[cfg(windows)]
    // SAFETY : simple lecture de la fenêtre au premier plan.
    GAME.store(unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() } as isize, Ordering::Relaxed);
    w.set_focusable(true).map_err(err)?;
    w.set_ignore_cursor_events(false).map_err(err)?;
    w.set_focus().map_err(err)?;
    w.eval("window.veloxWrite && window.veloxWrite()").map_err(err)
}

/// Réponse écrite (ou rien) : transmise à la fenêtre principale, seule à pouvoir envoyer un message.
#[tauri::command]
pub async fn reply_done(app: AppHandle, window: tauri::WebviewWindow, text: Option<String>) {
    if window.label() == LABEL {
        let text: Option<String> = text.map(|t| t.chars().take(2000).collect());
        if let (Some(m), Ok(data)) = (app.get_webview_window("main"), serde_json::to_string(&text)) {
            let _ = m.eval(format!("window.__veloxReply && window.__veloxReply({data})"));
        }
    }
    close(&app);
}

#[tauri::command]
pub async fn reply_hide(app: AppHandle) {
    close(&app);
}

fn close(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.destroy();
    }
    let game = GAME.swap(0, Ordering::Relaxed);
    #[cfg(windows)]
    if game != 0 {
        use windows_sys::Win32::UI::WindowsAndMessaging::{IsWindow, SetForegroundWindow};
        // SAFETY : la fenêtre est vérifiée juste avant ; si elle vient de se fermer, Windows ne fait rien.
        unsafe {
            if IsWindow(game as _) != 0 {
                SetForegroundWindow(game as _);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = game;
}
