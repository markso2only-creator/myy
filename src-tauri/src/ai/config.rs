//! Настройки локального ИИ (SQLite) и управление Ollama: статус, запуск, скачивание моделей.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Notify;

use super::ollama::{self, ModelInfo};
use crate::storage::history::History;

const DEFAULT_HOST: &str = "http://127.0.0.1:11434";
const DEFAULT_PROMPT: &str = "Ты PRISM — дружелюбный ИИ-помощник на рабочем столе Windows.";

#[derive(Serialize, Deserialize, Clone)]
pub struct AiSettings {
    pub host: String,
    pub model: String,
    pub system_prompt: String,
    /// Заполняется в load() для облачных моделей; наружу (в интерфейс) не сериализуется.
    #[serde(skip)]
    pub remote: Option<super::providers::Remote>,
}

#[derive(Default)]
pub struct Pulls(Mutex<Option<Arc<Notify>>>);

#[derive(Serialize)]
pub struct Status {
    state: String, // running | not_running | not_installed
    version: Option<String>,
    models: Vec<ModelInfo>,
    error: Option<String>,
}

pub fn is_local(host: &str) -> bool {
    let rest = host.split("://").nth(1).unwrap_or("");
    let h = rest.split('/').next().unwrap_or("");
    let h = h.rsplit_once(':').map(|(h, _)| h).unwrap_or(h);
    matches!(h, "localhost" | "127.0.0.1" | "[::1]")
}

/// Только http://localhost — внешние адреса запрещены.
pub fn valid_host(host: &str) -> bool {
    host.starts_with("http://") && is_local(host)
}

pub fn load(h: &History) -> AiSettings {
    let g = |k: &str| h.get_setting(k).ok().flatten().unwrap_or_default();
    let mut host = g("ollama.host");
    if !valid_host(&host) {
        host = DEFAULT_HOST.into();
    }
    let mut system_prompt = g("ollama.system_prompt");
    if system_prompt.trim().is_empty() {
        system_prompt = DEFAULT_PROMPT.into();
    }
    let model = g("ollama.model");
    let remote = super::providers::resolve(h, &model);
    AiSettings { host, model, system_prompt, remote }
}

#[tauri::command]
pub fn get_settings(h: State<'_, History>) -> AiSettings {
    load(&h)
}

#[tauri::command]
pub fn save_settings(h: State<'_, History>, settings: AiSettings) -> Result<(), String> {
    let host = settings.host.trim().trim_end_matches('/').to_string();
    if !valid_host(&host) {
        return Err("Адрес Ollama должен быть локальным: http://127.0.0.1:11434".into());
    }
    let e = |e: rusqlite::Error| e.to_string();
    h.set_setting("ollama.host", &host).map_err(e)?;
    h.set_setting("ollama.model", settings.model.trim()).map_err(e)?;
    h.set_setting("ollama.system_prompt", settings.system_prompt.trim()).map_err(e)?;
    Ok(())
}

#[cfg(windows)]
fn exe_path() -> Option<PathBuf> {
    let mut c: Vec<PathBuf> = Vec::new();
    if let Ok(l) = std::env::var("LOCALAPPDATA") {
        c.push(PathBuf::from(l).join("Programs").join("Ollama").join("ollama.exe"));
    }
    if let Ok(p) = std::env::var("ProgramFiles") {
        c.push(PathBuf::from(p).join("Ollama").join("ollama.exe"));
    }
    c.into_iter().find(|p| p.exists())
}

#[cfg(not(windows))]
fn exe_path() -> Option<PathBuf> {
    None
}

/// Проверка Ollama: установлен ли, запущен ли, какие модели есть.
#[tauri::command]
pub async fn ollama_status(app: AppHandle) -> Result<Status, String> {
    let cfg = {
        let h = app.state::<History>();
        load(&h)
    };
    match ollama::version(&cfg.host).await {
        Some(v) => {
            let (models, error) = match ollama::installed_models(&cfg.host).await {
                Ok(m) => (m, None),
                Err(e) => (Vec::new(), Some(e.msg)),
            };
            Ok(Status { state: "running".into(), version: Some(v), models, error })
        }
        None => {
            let state = if exe_path().is_some() { "not_running" } else { "not_installed" };
            Ok(Status { state: state.into(), version: None, models: Vec::new(), error: None })
        }
    }
}

/// Запуск установленного Ollama (по нажатию кнопки пользователем).
#[tauri::command]
pub fn start_ollama(app: AppHandle) -> Result<(), String> {
    let model_root = crate::models::shared_models_dir(&app)?.join("ollama");
    std::fs::create_dir_all(&model_root).map_err(|e| format!("Не удалось создать хранилище Ollama: {e}"))?;
    if std::net::TcpStream::connect_timeout(&"127.0.0.1:11434".parse().map_err(|e| format!("Адрес Ollama: {e}"))?, std::time::Duration::from_millis(250)).is_ok() {
        return Err("Ollama уже запущена. Чтобы применить новое хранилище, полностью закройте Ollama через значок в системном трее и запустите её кнопкой в PRISM.".into());
    }
    let exe = exe_path().ok_or("Ollama не найден. Установите его с ollama.com/download")?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut child = std::process::Command::new(exe)
            .arg("serve")
            .env("OLLAMA_MODELS", &model_root)
            .env("OLLAMA_FLASH_ATTENTION", "1") // быстрее и экономнее по видеопамяти
            .env("OLLAMA_KV_CACHE_TYPE", "q8_0") // КВ-кэш вдвое меньше
            .env("OLLAMA_KEEP_ALIVE", crate::perf::keep_alive())
            .creation_flags(0x0800_0008) // CREATE_NO_WINDOW | DETACHED_PROCESS
            .spawn()
            .map_err(|e| e.to_string())?;
        let marker = app.path().app_data_dir().map_err(|e| e.to_string())?.join("ollama_storage_owner.json");
        let payload = serde_json::json!({"pid": child.id(), "path": model_root.display().to_string()});
        if let Err(e) = std::fs::write(&marker, serde_json::to_vec_pretty(&payload).map_err(|e| e.to_string())?) {
            let _ = child.kill();
            return Err(format!("Не удалось сохранить привязку хранилища Ollama: {e}"));
        }
    }
    #[cfg(not(windows))]
    let _ = exe;
    Ok(())
}

/// Останавливает запущенную Ollama и запускает её заново через PRISM с выбранной папкой моделей.
/// Вызывается только по кнопке пользователя: незавершённые загрузки Ollama прервутся (докачка продолжится).
#[tauri::command]
pub async fn restart_ollama(app: AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::time::Duration;
        for image in ["ollama app.exe", "ollama.exe"] {
            let _ = std::process::Command::new("taskkill").args(["/F", "/IM", image]).creation_flags(0x0800_0000).output(); // CREATE_NO_WINDOW
        }
        let addr: std::net::SocketAddr = "127.0.0.1:11434".parse().map_err(|e| format!("Адрес Ollama: {e}"))?;
        let mut freed = false;
        for _ in 0..25 {
            if std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_err() { freed = true; break; }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        if !freed { return Err("Не удалось остановить Ollama. Закройте её через значок в системном трее и повторите.".into()); }
        start_ollama(app)?;
        for _ in 0..30 {
            if std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok() { return Ok(()); }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        Err("Ollama запущена, но пока не отвечает. Подождите несколько секунд и повторите скачивание.".into())
    }
    #[cfg(not(windows))]
    { let _ = app; Err("Перезапуск Ollama поддерживается только в Windows".into()) }
}

/// Скачивание выбранной пользователем модели. Прогресс — событие `pull-progress`.
#[tauri::command]
pub async fn pull_model(app: AppHandle, name: String) -> Result<(), String> {
    crate::net::require_online()?;
    let host_check = { let h = app.state::<History>(); load(&h).host };
    if is_local(&host_check) { crate::models::ensure_ollama_storage_owner(&app)?; }
    let name = name.trim().to_string();
    let ok = !name.is_empty()
        && name.len() <= 100
        && name.chars().all(|c| c.is_ascii_alphanumeric() || ".:_-/".contains(c));
    if !ok {
        return Err("Некорректное имя модели".into());
    }
    let host = {
        let h = app.state::<History>();
        load(&h).host
    };
    let cancel = Arc::new(Notify::new());
    *app.state::<Pulls>().0.lock().unwrap() = Some(cancel.clone());
    let app2 = app.clone();
    let res = ollama::pull(&host, &name, &cancel, |p| {
        let _ = app2.emit("pull-progress", p);
    })
    .await;
    app.state::<Pulls>().0.lock().unwrap().take();
    match res {
        Ok(ollama::Outcome::Done) => Ok(()),
        Ok(ollama::Outcome::Cancelled) => Err("Скачивание отменено".into()),
        Err(e) => Err(e.msg),
    }
}

#[tauri::command]
pub fn cancel_pull(app: AppHandle) {
    if let Some(n) = app.state::<Pulls>().0.lock().unwrap().take() {
        n.notify_one();
    }
}

/// Поиск в интернете: выключен по умолчанию, включается пользователем.
#[tauri::command]
pub fn get_web(h: State<'_, History>) -> bool {
    h.get_setting("web.enabled").ok().flatten().as_deref() == Some("1")
}

#[tauri::command]
pub fn set_web(h: State<'_, History>, enabled: bool) -> Result<bool, String> {
    h.set_setting("web.enabled", if enabled { "1" } else { "0" }).map_err(|e| e.to_string())?;
    Ok(enabled)
}

/// Режим поиска: auto (по необходимости) | on (всегда, кроме болтовни) | off (никогда).
pub fn web_mode(h: &History) -> String {
    match h.get_setting("web.mode").ok().flatten().as_deref() {
        Some("on") => "on".into(),
        Some("off") => "off".into(),
        Some("auto") => "auto".into(),
        // совместимость со старой настройкой «включено/выключено»
        _ => if h.get_setting("web.enabled").ok().flatten().as_deref() == Some("1") { "on".into() } else { "auto".into() },
    }
}

#[tauri::command]
pub fn get_web_mode(h: State<'_, History>) -> String {
    web_mode(&h)
}

#[tauri::command]
pub fn set_web_mode(h: State<'_, History>, mode: String) -> Result<String, String> {
    if !matches!(mode.as_str(), "auto" | "on" | "off") {
        return Err("Неизвестный режим поиска".into());
    }
    h.set_setting("web.mode", &mode).map_err(|e| e.to_string())?;
    Ok(mode)
}
