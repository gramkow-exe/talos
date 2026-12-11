//! Talos desktop shell. The UI is a web app (React) talking to the local daemon (talosd); this
//! crate adds what a browser can't: native window chrome (vibrancy / Liquid Glass, inset traffic
//! lights), the Quick Launcher panel, the menu-bar item, global shortcuts, native menus and a few
//! AppKit services (haptics, Quick Look, share sheet, Touch ID, Dock badge).
use serde::Serialize;
use std::path::PathBuf;
use tauri::{
    menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewWindow, WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

#[cfg(target_os = "macos")]
mod mac;

#[derive(Serialize)]
struct DaemonConfig {
    url: String,
    token: Option<String>,
    data_dir: String,
    platform: &'static str,
}

fn data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("TALOS_DATA_DIR") {
        return PathBuf::from(d);
    }
    #[cfg(target_os = "macos")]
    {
        dirs::home_dir().unwrap_or_default().join("Library/Application Support/Talos")
    }
    #[cfg(not(target_os = "macos"))]
    {
        dirs::data_dir().unwrap_or_default().join("Talos")
    }
}

/// Where the daemon listens and its API token (read fresh each call: `talos setup` may rotate it).
#[tauri::command]
fn daemon_config() -> DaemonConfig {
    let dir = data_dir();
    let port = std::env::var("TALOS_PORT").unwrap_or_else(|_| "7777".into());
    let url = std::env::var("TALOS_URL").unwrap_or_else(|_| format!("http://127.0.0.1:{port}"));
    let token = std::fs::read_to_string(dir.join("token")).ok().map(|t| t.trim().to_string());
    DaemonConfig {
        url,
        token,
        data_dir: dir.to_string_lossy().into(),
        platform: std::env::consts::OS,
    }
}

#[tauri::command]
fn haptic(app: AppHandle, kind: i64) {
    #[cfg(target_os = "macos")]
    let _ = app.run_on_main_thread(move || mac::haptic(kind));
    #[cfg(not(target_os = "macos"))]
    let _ = (app, kind);
}

#[tauri::command]
fn quick_look(app: AppHandle, path: String) {
    #[cfg(target_os = "macos")]
    let _ = app.run_on_main_thread(move || mac::quick_look(&path));
    #[cfg(not(target_os = "macos"))]
    {
        use tauri_plugin_opener::OpenerExt;
        let _ = app.opener().open_path(path, None::<&str>);
    }
}

#[tauri::command]
fn share(window: WebviewWindow, text: String, path: String) {
    #[cfg(target_os = "macos")]
    {
        let w = window.clone();
        let _ = window.run_on_main_thread(move || mac::share(&w, &text, &path));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (window, text, path);
}

#[tauri::command]
async fn authenticate(reason: String) -> bool {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || mac::authenticate(&reason)).await.unwrap_or(false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = reason;
        true
    }
}

#[tauri::command]
fn dock_badge(app: AppHandle, label: String) {
    #[cfg(target_os = "macos")]
    let _ = app.run_on_main_thread(move || mac::dock_badge(&label));
    #[cfg(not(target_os = "macos"))]
    let _ = (app, label);
}

#[tauri::command]
fn system_accent() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        Some(mac::accent_color())
    }
    #[cfg(not(target_os = "macos"))]
    None
}

#[tauri::command]
fn toggle_launcher(app: AppHandle) {
    toggle_window(&app, "launcher");
}

#[tauri::command]
fn hide_window(window: WebviewWindow) {
    let _ = window.hide();
}

/// Brings the main window forward and tells the UI where to go (e.g. "today", "note:<id>").
#[tauri::command]
fn open_main(app: AppHandle, route: Option<String>) {
    show_main(&app, route);
}

fn show_main(app: &AppHandle, route: Option<String>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        if let Some(r) = route {
            let _ = w.emit("navigate", r);
        }
    }
}

fn toggle_window(app: &AppHandle, label: &str) {
    let Some(w) = app.get_webview_window(label) else { return };
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
        return;
    }
    #[cfg(target_os = "macos")]
    if label == "launcher" {
        let w2 = w.clone();
        let _ = w.run_on_main_thread(move || mac::show_panel(&w2));
        let _ = w.emit("launcher:open", ());
        return;
    }
    let _ = w.center();
    let _ = w.show();
    let _ = w.set_focus();
    let _ = w.emit("launcher:open", ());
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, text: &str, accel: Option<&str>| MenuItem::with_id(app, id, text, true, accel);
    let app_menu = Submenu::with_items(
        app,
        "Talos",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("Sobre o Talos"), Some(AboutMetadata { name: Some("Talos".into()), ..Default::default() }))?,
            &PredefinedMenuItem::separator(app)?,
            &item("go:settings", "Ajustes…", Some("CmdOrCtrl+,"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, Some("Serviços"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some("Ocultar Talos"))?,
            &PredefinedMenuItem::hide_others(app, Some("Ocultar outros"))?,
            &PredefinedMenuItem::show_all(app, Some("Mostrar tudo"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, Some("Sair do Talos"))?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "Arquivo",
        true,
        &[
            &item("new:task", "Nova tarefa", Some("CmdOrCtrl+N"))?,
            &item("new:note", "Nova nota", Some("CmdOrCtrl+Shift+N"))?,
            &item("new:event", "Novo evento", Some("CmdOrCtrl+Shift+E"))?,
            &item("new:audio", "Gravar áudio", Some("CmdOrCtrl+Shift+R"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("launcher", "Buscar ou criar…", Some("CmdOrCtrl+K"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, Some("Fechar janela"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Editar",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("Desfazer"))?,
            &PredefinedMenuItem::redo(app, Some("Refazer"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("Recortar"))?,
            &PredefinedMenuItem::copy(app, Some("Copiar"))?,
            &PredefinedMenuItem::paste(app, Some("Colar"))?,
            &PredefinedMenuItem::select_all(app, Some("Selecionar tudo"))?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "Visualizar",
        true,
        &[
            &item("go:today", "Hoje", Some("CmdOrCtrl+1"))?,
            &item("go:upcoming", "Próximos", Some("CmdOrCtrl+2"))?,
            &item("go:inbox", "Inbox", Some("CmdOrCtrl+3"))?,
            &item("go:calendar", "Calendário", Some("CmdOrCtrl+4"))?,
            &item("go:notes", "Notas", Some("CmdOrCtrl+5"))?,
            &item("go:agents", "Agentes", Some("CmdOrCtrl+6"))?,
            &item("go:chat", "Chat", Some("CmdOrCtrl+7"))?,
            &item("go:overview", "Resumo", Some("CmdOrCtrl+8"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("toggle:sidebar", "Mostrar/ocultar barra lateral", Some("CmdOrCtrl+\\"))?,
            &item("toggle:ai", "Painel de IA", Some("CmdOrCtrl+J"))?,
            &PredefinedMenuItem::separator(app)?,
            &item("zoom:in", "Aumentar", Some("CmdOrCtrl+="))?,
            &item("zoom:out", "Diminuir", Some("CmdOrCtrl+-"))?,
            &item("zoom:reset", "Tamanho real", Some("CmdOrCtrl+0"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::fullscreen(app, Some("Tela cheia"))?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Janela",
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some("Minimizar"))?,
            &PredefinedMenuItem::maximize(app, Some("Zoom"))?,
        ],
    )?;
    Menu::with_items(app, &[&app_menu, &file, &edit, &view, &window])
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "tray:open", "Abrir Talos", true, None::<&str>)?;
    let capture = MenuItem::with_id(app, "tray:capture", "Captura rápida…", true, Some("Alt+Space"))?;
    let record = MenuItem::with_id(app, "tray:record", "Gravar áudio", true, None::<&str>)?;
    let quit = PredefinedMenuItem::quit(app, Some("Sair"))?;
    let menu = Menu::with_items(app, &[&open, &capture, &record, &PredefinedMenuItem::separator(app)?, &quit])?;
    let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;
    TrayIconBuilder::with_id("talos")
        .icon(icon)
        .icon_as_template(true)
        .tooltip("Talos")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "tray:open" => show_main(app, None),
            "tray:capture" => toggle_window(app, "launcher"),
            "tray:record" => show_main(app, Some("record".into())),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = e {
                let app = tray.app_handle();
                if let Some(w) = app.get_webview_window("tray") {
                    if w.is_visible().unwrap_or(false) {
                        let _ = w.hide();
                    } else {
                        let scale = w.scale_factor().unwrap_or(1.0);
                        let pos = rect.position.to_physical::<f64>(scale);
                        let size = rect.size.to_physical::<f64>(scale);
                        let width = w.outer_size().map(|s| s.width as f64).unwrap_or(360.0 * scale);
                        let _ = w.set_position(tauri::PhysicalPosition::new(pos.x + size.width / 2.0 - width / 2.0, pos.y + size.height + 4.0));
                        let _ = w.show();
                        let _ = w.set_focus();
                        let _ = w.emit("tray:open", ());
                    }
                }
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let launcher_shortcut: Shortcut = "Alt+Space".parse().expect("shortcut");
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| show_main(app, None)))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_denylist(&["launcher", "tray"])
                .build(),
        )
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, sc, e| {
                    if e.state == ShortcutState::Pressed && sc == &launcher_shortcut {
                        toggle_window(app, "launcher");
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            daemon_config, haptic, quick_look, share, authenticate, dock_badge, system_accent,
            toggle_launcher, hide_window, open_main
        ])
        .menu(|app| build_menu(app))
        .on_menu_event(|app, e| {
            let id = e.id.as_ref().to_string();
            if id == "launcher" {
                toggle_window(app, "launcher");
            } else {
                show_main(app, None);
                let _ = app.emit_to("main", "menu", id);
            }
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            let _ = app.global_shortcut().register(launcher_shortcut);
            build_tray(&handle)?;
            #[cfg(target_os = "macos")]
            {
                if let Some(main) = app.get_webview_window("main") {
                    mac::style_main(&main);
                }
                if let Some(l) = app.get_webview_window("launcher") {
                    mac::style_panel(&l);
                }
                if let Some(t) = app.get_webview_window("tray") {
                    mac::style_popover(&t);
                }
            }
            #[cfg(windows)]
            if let Some(main) = app.get_webview_window("main") {
                let _ = window_vibrancy::apply_mica(&main, Some(true));
            }
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let h = handle.clone();
                app.deep_link().on_open_url(move |e| {
                    if let Some(u) = e.urls().first() {
                        show_main(&h, Some(format!("link:{u}")));
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|window, e| match e {
            // Closing the main window keeps Talos in the menu bar (like Mail/Things).
            WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                api.prevent_close();
                let _ = window.hide();
            }
            // The launcher and popover are transient: hide when they lose focus.
            WindowEvent::Focused(false) if window.label() == "launcher" || window.label() == "tray" => {
                let _ = window.hide();
            }
            #[cfg(target_os = "macos")]
            WindowEvent::Resized(_) | WindowEvent::ThemeChanged(_) if window.label() == "main" => {
                if let Some(w) = window.app_handle().get_webview_window("main") {
                    mac::position_traffic_lights(&w);
                }
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("erro ao iniciar o Talos")
        .run(|app, e| {
            // Clicking the Dock icon with no window visible reopens the main window.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { has_visible_windows: false, .. } = e {
                show_main(app, None);
            }
            let _ = (app, e);
        });
}
