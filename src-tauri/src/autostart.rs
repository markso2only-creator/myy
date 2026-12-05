//! Автозапуск вместе с Windows (раздел Run в реестре текущего пользователя).
//! В релизе включается при каждом запуске, пока пользователь сам не выключил его.

use tauri::{AppHandle, Manager};
use tauri_plugin_autostart::ManagerExt;

use crate::storage::Storage;

/// Включает автозапуск (и обновляет путь к exe после переустановки), если пользователь его не отключал.
pub fn ensure_on_start(app: &AppHandle) {
    if cfg!(debug_assertions) || app.state::<Storage>().get().autostart_disabled {
        return;
    }
    if let Err(e) = app.autolaunch().enable() {
        crate::storage::log(app, &format!("autostart: не удалось включить: {e}"));
    }
}

/// Переключает автозапуск и запоминает выбор пользователя. Возвращает реальное состояние.
pub fn set(app: &AppHandle, want: bool) -> Result<bool, String> {
    let m = app.autolaunch();
    let res = if want { m.enable() } else { m.disable() };
    if let Err(e) = &res {
        crate::storage::log(app, &format!("autostart: не удалось изменить: {e}"));
    } else {
        app.state::<Storage>().update(|s| s.autostart_disabled = !want);
    }
    let actual = m.is_enabled().unwrap_or(want && res.is_ok());
    res.map(|_| actual).map_err(|e| format!("Не удалось изменить автозапуск: {e}"))
}

#[tauri::command]
pub fn get_autostart(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
pub fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    set(&app, enabled)
}
