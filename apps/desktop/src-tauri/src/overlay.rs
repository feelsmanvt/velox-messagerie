//! Affichage en jeu : une petite fenêtre transparente, toujours au premier plan, montre qui parle.
//! Elle ne touche pas au jeu (rien n'est injecté), les clics et le clavier passent au travers, et elle
//! n'existe que pendant un appel. En plein écran exclusif, Windows ne l'affiche pas.

use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindowBuilder};

const LABEL: &str = "overlay";

/// Crée la fenêtre au besoin, la place dans un coin de l'écran où se trouve le jeu et met la liste à jour.
/// `state` : données seulement ; la page les affiche en texte, jamais comme du code.
#[tauri::command]
pub async fn overlay_show(app: AppHandle, corner: String, width: f64, height: f64, state: serde_json::Value) -> Result<(), String> {
    let err = |e: tauri::Error| e.to_string();
    let w = match app.get_webview_window(LABEL) {
        Some(w) => w,
        None => {
            let w = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("overlay.html".into()))
                .title("Zouplin en jeu")
                .inner_size(260.0, 200.0)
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
            w
        }
    };
    let (width, height) = (width.clamp(80.0, 500.0), height.clamp(20.0, 900.0));
    w.set_size(LogicalSize::new(width, height)).map_err(err)?;
    let game = active_center().and_then(|(x, y)| app.monitor_from_point(x, y).ok().flatten());
    let monitor = match game {
        Some(m) => Some(m),
        None => app.primary_monitor().map_err(err)?,
    };
    if let Some(m) = monitor {
        let (pos, size) = (m.position().to_logical::<f64>(m.scale_factor()), m.size().to_logical::<f64>(m.scale_factor()));
        let gap = 20.0;
        let x = if corner.ends_with("right") { pos.x + size.width - width - gap } else { pos.x + gap };
        let y = if corner.starts_with("bottom") { pos.y + size.height - height - gap } else { pos.y + gap };
        w.set_position(LogicalPosition::new(x, y)).map_err(err)?;
    }
    raise(&w);
    let data = serde_json::to_string(&state).map_err(|e| e.to_string())?;
    w.eval(format!("window.veloxOverlay && window.veloxOverlay({data})")).map_err(err)
}

/// Centre de la fenêtre utilisée en ce moment (le jeu), en pixels de l'écran.
#[cfg(windows)]
pub(crate) fn active_center() -> Option<(f64, f64)> {
    use windows_sys::Win32::{Foundation::RECT, UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowRect}};
    let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    // SAFETY : simple lecture, `r` vit pendant l'appel.
    let ok = unsafe {
        let h = GetForegroundWindow();
        !h.is_null() && GetWindowRect(h, &mut r) != 0
    };
    ok.then(|| ((r.left + r.right) as f64 / 2.0, (r.top + r.bottom) as f64 / 2.0))
}
#[cfg(not(windows))]
pub(crate) fn active_center() -> Option<(f64, f64)> {
    None
}

/// Un jeu ouvert après l'appel, ou lui aussi « toujours au premier plan », passait devant : on se remet au-dessus.
pub(crate) fn raise(_w: &tauri::WebviewWindow) {
    #[cfg(windows)]
    if let Ok(h) = _w.hwnd() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW};
        // SAFETY : fenêtre qui nous appartient ; ni déplacée, ni activée.
        unsafe { SetWindowPos(h.0 as _, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW) };
    }
}

/// Fin de l'appel ou option coupée. La fenêtre est détruite : la fermer la masquerait seulement.
#[tauri::command]
pub async fn overlay_hide(app: AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.destroy();
    }
}
