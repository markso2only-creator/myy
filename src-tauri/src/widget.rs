//! Виджет рабочего стола: отдельное лёгкое окно под остальными окнами.
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
pub async fn widget_show(app: AppHandle, on: bool) -> Result<(), String> {
    match (app.get_webview_window("widget"), on) {
        (Some(w), false) => w.destroy().map_err(|e| e.to_string()),
        (None, true) => WebviewWindowBuilder::new(&app, "widget", WebviewUrl::App("index.html".into()))
            .title("PRISM виджет")
            .inner_size(230.0, 160.0)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .skip_taskbar(true)
            .always_on_bottom(true)
            .focused(false)
            .build()
            .map(|_| ())
            .map_err(|e| e.to_string()),
        _ => Ok(()),
    }
}

/// Загрузка процессора и памяти в процентах.
#[tauri::command]
pub fn widget_stats() -> (u32, u32) {
    static SYS: OnceLock<Mutex<sysinfo::System>> = OnceLock::new();
    let mut s = SYS.get_or_init(|| Mutex::new(sysinfo::System::new())).lock().unwrap_or_else(|e| e.into_inner());
    s.refresh_cpu_usage();
    s.refresh_memory();
    let ram = s.used_memory() * 100 / s.total_memory().max(1);
    (s.global_cpu_usage().round() as u32, ram as u32)
}
