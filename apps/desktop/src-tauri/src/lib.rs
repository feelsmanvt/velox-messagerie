//! Zouplin pour Windows : enveloppe Tauri 2 du client Web.
//! - `detect_activity` : rich presence locale (jeux / musique). Seuls le nom de l'activité et,
//!   pour les lecteurs de musique, le titre de la fenêtre sont transmis — jamais d'autres données.
//! - Présence Discord (« Joue à Zouplin », module `discord`) : désactivable dans Paramètres.
//! - Fermer la fenêtre la masque dans la zone de notification ; « Quitter » ferme l'application.
//! - Démarrage avec Windows et raccourcis clavier globaux (module `startup`).
//! - Mises à jour sans réinstallation (module `update`) : interface rechargée, application signée.
//! - Protection : la fenêtre ne peut afficher que Zouplin. Toute autre adresse web s'ouvre dans le
//!   navigateur du système, et les autres protocoles (fichiers, programmes, `ms-…`) sont bloqués :
//!   un message, un bot ou un webhook ne peut rien lancer sur le PC.

mod activity;
#[cfg(feature = "beta")]
mod beta;
mod discord;
mod overlay;
mod reply;
#[cfg(windows)]
mod shortcut_icon;
mod startup;
mod update;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, WindowEvent};

#[tauri::command]
fn detect_activity() -> Option<activity::Activity> {
    activity::detect()
}

/// Zoom de l'interface (Paramètres → Accessibilité) : zoom natif de la fenêtre, menus bien placés.
#[tauri::command]
fn set_zoom(window: tauri::WebviewWindow, factor: f64) {
    if (0.5..=2.0).contains(&factor) {
        let _ = window.set_zoom(factor);
    }
}

/// Présence Discord activée / désactivée (Paramètres → Confidentialité, réglage de l'appareil).
#[tauri::command]
fn set_discord_presence(enabled: bool) {
    discord::set_enabled(enabled);
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        // Windows perd parfois l'icône du bouton de la barre des tâches quand la fenêtre revient
        // de la zone de notification : on la remet à chaque affichage.
        apply_icon(app, &w);
        let _ = w.set_focus();
    }
}

/// Icône de la fenêtre (barre des tâches, Alt+Tab), posée explicitement au lieu de compter sur Windows.
fn apply_icon(app: &tauri::AppHandle, w: &tauri::WebviewWindow) {
    if let Some(icon) = app.default_window_icon() {
        let _ = w.set_icon(icon.clone());
    }
}

/// Micro, caméra, notifications et presse-papiers accordés d'office : c'est une vraie application,
/// pas un site web, donc aucune fenêtre « autoriser l'accès au micro ? » (comme Discord).
/// Pages de l'application elle-même (fichiers embarqués, ou serveur Vite en développement).
fn is_app_url(url: &tauri::Url) -> bool {
    match (url.scheme(), url.host_str()) {
        ("tauri", Some("localhost")) => true,
        ("http" | "https", Some("tauri.localhost")) => true,
        ("http", Some("localhost" | "127.0.0.1")) => cfg!(debug_assertions),
        ("about", _) => url.as_str() == "about:blank",
        _ => false,
    }
}

/// Garde de navigation : la fenêtre reste sur Zouplin. Un lien web part dans le navigateur
/// du système ; tout autre protocole est refusé (pas d'exécution de programme ni de fichier).
fn navigation_guard<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("velox-navigation")
        .on_navigation(|_webview, url| {
            if is_app_url(url) {
                return true;
            }
            if matches!(url.scheme(), "https" | "http") {
                let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
            }
            false
        })
        .build()
}

#[cfg(windows)]
fn auto_grant_permissions(w: &tauri::WebviewWindow) {
    let _ = w.with_webview(|wv| unsafe {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use webview2_com::PermissionRequestedEventHandler;
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
            if let Some(args) = args {
                // Seule l'application elle-même reçoit micro, caméra et presse-papiers :
                // jamais une page externe ou un cadre intégré (vidéo, lien).
                let mut uri = windows_core::PWSTR::null();
                args.Uri(&mut uri)?;
                let uri = webview2_com::take_pwstr(uri);
                if !tauri::Url::parse(&uri).is_ok_and(|u| is_app_url(&u)) {
                    return Ok(());
                }
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                args.PermissionKind(&mut kind)?;
                if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                    || kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA
                    || kind == COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS
                    || kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ
                {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = core.add_PermissionRequested(&handler, &mut token);
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    #[cfg(not(feature = "beta"))]
    update::install(&mut context);
    // Ouvert par Windows au démarrage : Zouplin reste près de l'horloge.
    if startup::started_small() {
        for w in &mut context.config_mut().app.windows {
            w.visible = false;
        }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if !args.iter().any(|a| a == startup::SMALL) {
                show_main(app);
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(navigation_guard())
        .invoke_handler(tauri::generate_handler![
            detect_activity,
            set_zoom,
            set_discord_presence,
            overlay::overlay_show,
            overlay::overlay_hide,
            reply::reply_show,
            reply::reply_focus,
            reply::reply_done,
            reply::reply_hide,
            startup::autostart_get,
            startup::autostart_set,
            startup::set_hotkeys,
            update::ui_update_check,
            update::ui_update_apply,
            update::ui_update_ok,
            update::native_update
        ])
        .setup(|app| {
            #[cfg(feature = "beta")]
            beta::start(app.handle());
            let open = MenuItem::with_id(app, "open", "Ouvrir Zouplin", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quitter", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let mut tray = TrayIconBuilder::with_id("velox")
                .tooltip(if cfg!(feature = "beta") { "Zouplin Beta" } else { "Zouplin" })
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, e| match e.id.as_ref() {
                    "open" => show_main(app),
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            if let Some(w) = app.get_webview_window("main") {
                apply_icon(app.handle(), &w);
            }
            discord::start();
            #[cfg(windows)]
            if let Ok(dir) = app.path().app_local_data_dir() {
                shortcut_icon::refresh(dir);
            }
            #[cfg(windows)]
            if let Some(w) = app.get_webview_window("main") {
                auto_grant_permissions(&w);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Reste joignable (appels, notifications) : on masque au lieu de quitter.
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(context)
        .expect("échec du démarrage de Zouplin")
        .run(|_app, event| {
            if let RunEvent::Exit = event {
                discord::shutdown();
                #[cfg(feature = "beta")]
                beta::stop();
            }
        });
}
