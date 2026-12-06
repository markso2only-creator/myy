pub mod history;

use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub sphere_x: Option<i32>,
    pub sphere_y: Option<i32>,
    pub autostart_initialized: bool,
    pub autostart_disabled: bool,
    /// Пользователь скрыл сферу (приложение доступно из трея и по горячей клавише).
    pub sphere_hidden: bool,
}

pub struct Storage {
    path: Option<PathBuf>,
    data: Mutex<Settings>,
}

/// Никогда не падает: при проблемах с диском работает в памяти.
pub fn init(app: &AppHandle) {
    let dir = app
        .path()
        .app_data_dir()
        .ok()
        .filter(|d| fs::create_dir_all(d).is_ok());

    let settings_path = dir.as_ref().map(|d| d.join("settings.json"));
    let data = settings_path
        .as_ref()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    app.manage(Storage { path: settings_path, data: Mutex::new(data) });

    let hist = dir
        .as_ref()
        .and_then(|d| history::History::open(&d.join("history.db")).ok())
        .or_else(|| {
            eprintln!("storage: history.db недоступна, история только в памяти");
            history::History::in_memory().ok()
        })
        .expect("sqlite in-memory");
    app.manage(hist);
}

impl Storage {
    pub fn get(&self) -> Settings {
        self.data.lock().unwrap().clone()
    }

    pub fn update(&self, f: impl FnOnce(&mut Settings)) {
        let mut d = self.data.lock().unwrap();
        f(&mut d);
        if let (Some(p), Ok(json)) = (&self.path, serde_json::to_string_pretty(&*d)) {
            if let Err(e) = fs::write(p, json) {
                eprintln!("storage: не удалось записать настройки: {e}");
            }
        }
    }
}

/// Простой лог в %APPDATA%\app.prism.desktop\prism.log (без секретов).
pub fn log(app: &AppHandle, msg: &str) {
    use std::io::Write;
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = fs::create_dir_all(&dir);
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(dir.join("prism.log")) {
            let _ = writeln!(f, "{msg}");
        }
    }
}
