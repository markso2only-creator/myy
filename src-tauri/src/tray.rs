use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle,
};
use tauri_plugin_autostart::ManagerExt;

use crate::floating_widget;

pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let toggle = MenuItem::with_id(app, "toggle", "Показать / скрыть сферу", true, None::<&str>)?;
    let chat_item = MenuItem::with_id(app, "chat", "Открыть / закрыть панель", true, None::<&str>)?;
    let full_item = MenuItem::with_id(app, "full", "Открыть полную версию", true, None::<&str>)?;
    let on = app.autolaunch().is_enabled().unwrap_or(false);
    let auto = CheckMenuItem::with_id(app, "autostart", "Запускать с Windows", true, on, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Выход", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&toggle, &chat_item, &full_item, &auto, &sep, &quit])?;

    let auto_item = auto.clone();
    let mut builder = TrayIconBuilder::new().tooltip("PRISM").menu(&menu);
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "toggle" => floating_widget::toggle_sphere(app),
            "chat" => {
                let a = app.clone();
                std::thread::spawn(move || {
                    let _ = floating_widget::toggle_panel_blocking(&a);
                });
            }
            "full" => {
                let a = app.clone();
                std::thread::spawn(move || {
                    let _ = floating_widget::open_full_blocking(&a, "chat");
                });
            }
            "autostart" => {
                let want = !app.autolaunch().is_enabled().unwrap_or(false);
                match crate::autostart::set(app, want) {
                    Ok(actual) => {
                        let _ = auto_item.set_checked(actual);
                    }
                    Err(e) => {
                        eprintln!("{e}");
                        floating_widget::flash_error(app);
                        let _ = auto_item.set_checked(app.autolaunch().is_enabled().unwrap_or(false));
                    }
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(())
}
