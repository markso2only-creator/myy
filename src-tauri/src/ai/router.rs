//! Smart Model Router: выбор движка (локальный / облачный) для каждого запроса.
//!
//! Режимы: Auto, Offline (только локальные), Online (только облачные), Manual (ровно выбранная модель).
//! Правила безопасности: облако используется только при явном согласии пользователя для провайдера;
//! запрос к облаку не отправляется, если интернета нет (проверка кэшируется на 30 с, фоновых опросов нет);
//! при ошибке выполняется ровно одна попытка на запасном движке и только пока ответ не начал приходить;
//! после ошибки облака оно «отдыхает» 60 с. История диалога собирается из SQLite заново на каждый запрос,
//! поэтому контекст не теряется при переключении.

use serde::Serialize;
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Notify;

use super::config::AiSettings;
use super::engine::{self, Backend, EngineKind};
use super::llamacpp;
use super::ollama::{AiErr, Outcome};
use crate::storage::history::History;

const COOLDOWN: Duration = Duration::from_secs(60);
const NET_TTL: Duration = Duration::from_secs(30);

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Auto,
    Offline,
    Online,
    Manual,
}

impl Mode {
    pub fn parse(s: &str) -> Option<Mode> {
        match s {
            "auto" => Some(Mode::Auto),
            "offline" => Some(Mode::Offline),
            "online" => Some(Mode::Online),
            "manual" => Some(Mode::Manual),
            _ => None,
        }
    }
    pub fn as_str(&self) -> &'static str {
        match self {
            Mode::Auto => "auto",
            Mode::Offline => "offline",
            Mode::Online => "online",
            Mode::Manual => "manual",
        }
    }
}

const KEY_MODE: &str = "engine.mode";
const KEY_LOCAL_DEFAULT: &str = "engine.local_default";
const KEY_CLOUD_DEFAULT: &str = "engine.cloud_default";
/// Последняя выбранная пользователем локальная модель — запасной вариант для Auto.
pub const KEY_LAST_LOCAL: &str = "engine.last_local";

pub fn mode(h: &History) -> Mode {
    h.get_setting(KEY_MODE).ok().flatten().and_then(|s| Mode::parse(&s)).unwrap_or(Mode::Auto)
}

static CLOUD_DOWN: Mutex<Option<Instant>> = Mutex::new(None);
static NET: Mutex<Option<(Instant, bool)>> = Mutex::new(None);

fn cooling_down() -> bool {
    matches!(*CLOUD_DOWN.lock().unwrap(), Some(t) if t.elapsed() < COOLDOWN)
}

fn start_cooldown() {
    *CLOUD_DOWN.lock().unwrap() = Some(Instant::now());
}

fn clear_cooldown() {
    *CLOUD_DOWN.lock().unwrap() = None;
}

/// host:port из адреса API.
fn host_port(base_url: &str) -> Option<(String, u16)> {
    let rest = base_url.strip_prefix("https://").map(|r| (r, 443)).or_else(|| base_url.strip_prefix("http://").map(|r| (r, 80)))?;
    let authority = rest.0.split('/').next()?;
    match authority.rsplit_once(':') {
        Some((h, p)) if p.chars().all(|c| c.is_ascii_digit()) && !p.is_empty() => Some((h.to_string(), p.parse().ok()?)),
        _ => Some((authority.to_string(), rest.1)),
    }
}

/// Достижим ли сервер провайдера (TCP-соединение, 2 с). Результат кэшируется на 30 с.
async fn reachable(base_url: &str) -> bool {
    if let Some((t, ok)) = *NET.lock().unwrap() {
        if t.elapsed() < NET_TTL {
            return ok;
        }
    }
    let Some((host, port)) = host_port(base_url) else { return false };
    let ok = matches!(
        tokio::time::timeout(Duration::from_secs(2), tokio::net::TcpStream::connect((host.as_str(), port))).await,
        Ok(Ok(_))
    );
    *NET.lock().unwrap() = Some((Instant::now(), ok));
    ok
}

pub struct Plan {
    pub primary: Backend,
    pub fallback: Option<Backend>,
    pub notice: Option<String>,
}

/// Кандидаты, собранные синхронно из настроек.
struct Inputs {
    mode: Mode,
    selected: Option<Backend>,
    local: Option<Backend>,
    cloud: Option<Backend>,
}

fn inputs(h: &History, cfg: &AiSettings) -> Inputs {
    let get = |k: &str| h.get_setting(k).ok().flatten().unwrap_or_default();
    let selected = engine::backend_for_model(h, &cfg.host, &cfg.model);
    let local = match &selected {
        Some(b) if b.kind() == EngineKind::Local => selected.clone(),
        _ => {
            let mut cand = None;
            for key in [KEY_LOCAL_DEFAULT, KEY_LAST_LOCAL] {
                let m = get(key);
                if let Some(b) = engine::backend_for_model(h, &cfg.host, &m) {
                    if b.kind() == EngineKind::Local {
                        cand = Some(b);
                        break;
                    }
                }
            }
            cand.or_else(|| llamacpp::list_models().first().map(|m| Backend::LlamaCpp { file: m.file.clone() }))
        }
    };
    let cloud = match &selected {
        Some(b) if b.kind() == EngineKind::Cloud => selected.clone(),
        _ => engine::backend_for_model(h, &cfg.host, &get(KEY_CLOUD_DEFAULT)).filter(|b| b.kind() == EngineKind::Cloud),
    };
    Inputs { mode: mode(h), selected, local, cloud }
}

fn base_url_of(b: &Backend) -> Option<String> {
    match b {
        Backend::OpenAi { remote, .. } => Some(remote.base_url.clone()),
        _ => None,
    }
}

async fn decide(i: Inputs) -> Result<Plan, AiErr> {
    let no_model = || AiErr::new("no_model", "Не выбрана модель. Откройте «Модели» и выберите или скачайте модель.");
    match i.mode {
        Mode::Manual => {
            let p = i.selected.ok_or_else(no_model)?;
            Ok(Plan { primary: p, fallback: None, notice: None })
        }
        Mode::Offline => {
            let p = i.local.ok_or_else(|| {
                AiErr::new("no_model", "Режим «Офлайн»: локальная модель не выбрана. Скачайте или выберите локальную модель.")
            })?;
            Ok(Plan { primary: p, fallback: None, notice: None })
        }
        Mode::Online => {
            let p = i.cloud.ok_or_else(|| {
                AiErr::new("no_model", "Режим «Онлайн»: облачная модель не выбрана. Добавьте провайдера и выберите модель.")
            })?;
            Ok(Plan { primary: p, fallback: None, notice: None })
        }
        Mode::Auto => {
            let sel_cloud = i.selected.as_ref().map(|b| b.kind() == EngineKind::Cloud).unwrap_or(false);
            if sel_cloud {
                let cloud = i.cloud.clone().expect("cloud selected");
                let local = i.local.clone();
                let mut why: Option<&str> = None;
                if !cloud.allowed() {
                    why = Some("отправка облаку не разрешена");
                } else if cooling_down() {
                    why = Some("облако недавно не отвечало");
                } else if let Some(u) = base_url_of(&cloud) {
                    if !reachable(&u).await {
                        why = Some("нет подключения к интернету");
                    }
                }
                match (why, local) {
                    (None, local) => Ok(Plan { primary: cloud, fallback: local, notice: None }),
                    (Some(w), Some(l)) => Ok(Plan {
                        primary: l,
                        fallback: None,
                        notice: Some(format!("Облако пропущено ({w}) — отвечает локальная модель.")),
                    }),
                    (Some(w), None) => {
                        if cloud.allowed() {
                            // Локальной модели нет — пробуем облако, пусть даже оно «отдыхало».
                            Ok(Plan { primary: cloud, fallback: None, notice: None })
                        } else {
                            Err(AiErr::new("no_consent", format!("Облако недоступно ({w}), а локальной модели нет.")))
                        }
                    }
                }
            } else {
                match (i.local, i.cloud) {
                    (Some(l), c) => {
                        let fb = c.filter(|b| b.allowed());
                        Ok(Plan { primary: l, fallback: fb, notice: None })
                    }
                    (None, Some(c)) if c.allowed() => Ok(Plan { primary: c, fallback: None, notice: None }),
                    _ => Err(no_model()),
                }
            }
        }
    }
}

pub struct Routed {
    pub res: Result<Outcome, AiErr>,
    /// Какой движок реально отвечал (None — не удалось даже выбрать).
    pub used: Option<Backend>,
    /// Пояснение для пользователя о переключении.
    pub notice: Option<String>,
}

#[derive(Serialize, Clone)]
struct UsedEvent {
    kind: EngineKind,
    model: String,
    switched: bool,
    notice: Option<String>,
}

fn emit_used(app: &AppHandle, b: &Backend, switched: bool, notice: Option<String>) {
    let _ = app.emit("engine-used", UsedEvent { kind: b.kind(), model: b.label(), switched, notice });
}

/// Выполняет запрос с учётом режима. Единственная точка вызова моделей для чата и планировщика.
pub async fn chat<F: FnMut(&str)>(
    app: &AppHandle,
    cfg: &AiSettings,
    messages: Vec<Value>,
    num_ctx: u32,
    max_tokens: u32,
    cancel: &Notify,
    mut on_delta: F,
) -> Routed {
    let inp = {
        let h = app.state::<History>();
        inputs(&h, cfg)
    };
    let plan = match decide(inp).await {
        Ok(p) => p,
        Err(e) => return Routed { res: Err(e), used: None, notice: None },
    };
    if !plan.primary.allowed() {
        let e = AiErr::new(
            "no_consent",
            "Отправка сообщений этому облачному провайдеру не разрешена. Включите разрешение в настройках провайдера.",
        );
        return Routed { res: Err(e), used: Some(plan.primary), notice: None };
    }

    let streamed = AtomicBool::new(false);
    let mut cb = |d: &str| {
        streamed.store(true, Ordering::Relaxed);
        on_delta(d);
    };
    emit_used(app, &plan.primary, false, plan.notice.clone());
    let first = plan.primary.chat(messages.clone(), num_ctx, max_tokens, cancel, &mut cb).await;
    match first {
        Ok(o) => {
            if plan.primary.kind() == EngineKind::Cloud && matches!(o, Outcome::Done) {
                clear_cooldown();
            }
            Routed { res: Ok(o), used: Some(plan.primary), notice: plan.notice }
        }
        Err(e) => {
            if plan.primary.kind() == EngineKind::Cloud {
                start_cooldown();
            }
            match plan.fallback {
                Some(fb) if !streamed.load(Ordering::Relaxed) && fb.allowed() => {
                    let note = format!(
                        "Не удалось получить ответ от «{}» ({}). Переключаюсь на «{}».",
                        plan.primary.label(),
                        e.msg.chars().take(120).collect::<String>(),
                        fb.label()
                    );
                    emit_used(app, &fb, true, Some(note.clone()));
                    let second = fb.chat(messages, num_ctx, max_tokens, cancel, &mut cb).await;
                    if fb.kind() == EngineKind::Cloud && matches!(second, Ok(Outcome::Done)) {
                        clear_cooldown();
                    } else if fb.kind() == EngineKind::Cloud && second.is_err() {
                        start_cooldown();
                    }
                    Routed { res: second, used: Some(fb), notice: Some(note) }
                }
                _ => Routed { res: Err(e), used: Some(plan.primary), notice: plan.notice },
            }
        }
    }
}

// ---------- команды ----------
#[derive(Serialize)]
pub struct EngineConfig {
    pub mode: Mode,
    pub local_default: String,
    pub cloud_default: String,
}

#[tauri::command]
pub fn engine_get_config(h: State<'_, History>) -> EngineConfig {
    let get = |k: &str| h.get_setting(k).ok().flatten().unwrap_or_default();
    EngineConfig { mode: mode(&h), local_default: get(KEY_LOCAL_DEFAULT), cloud_default: get(KEY_CLOUD_DEFAULT) }
}

#[tauri::command]
pub fn engine_set_mode(h: State<'_, History>, mode: String) -> Result<String, String> {
    let m = Mode::parse(&mode).ok_or("Неизвестный режим")?;
    h.set_setting(KEY_MODE, m.as_str()).map_err(|e| e.to_string())?;
    Ok(m.as_str().to_string())
}

/// Модели по умолчанию для автоматического выбора: локальная (`qwen2.5:1.5b` / `gguf::…`) и облачная (`remote::…`).
#[tauri::command]
pub fn engine_set_defaults(h: State<'_, History>, local: String, cloud: String) -> Result<(), String> {
    let (local, cloud) = (local.trim().to_string(), cloud.trim().to_string());
    if !local.is_empty() && (local.starts_with(super::providers::PREFIX) || local.len() > 200) {
        return Err("Локальная модель указана неверно".into());
    }
    if !cloud.is_empty() && !cloud.starts_with(super::providers::PREFIX) {
        return Err("Облачная модель указана неверно".into());
    }
    let e = |e: rusqlite::Error| e.to_string();
    h.set_setting(KEY_LOCAL_DEFAULT, &local).map_err(e)?;
    h.set_setting(KEY_CLOUD_DEFAULT, &cloud).map_err(e)?;
    Ok(())
}

#[derive(Serialize)]
pub struct EngineHealth {
    pub internet: bool,
    pub cloud_cooldown: bool,
}

/// Ручная проверка: есть ли связь с выбранным облачным провайдером (по нажатию, без фонового опроса).
#[tauri::command]
pub async fn engine_check(app: AppHandle) -> EngineHealth {
    let url = {
        let h = app.state::<History>();
        let cfg = super::config::load(&h);
        let inp = inputs(&h, &cfg);
        inp.cloud.as_ref().and_then(base_url_of)
    };
    *NET.lock().unwrap() = None; // принудительно перепроверить
    let internet = match url {
        Some(u) => reachable(&u).await,
        None => reachable("https://api.mistral.ai").await,
    };
    EngineHealth { internet, cloud_cooldown: cooling_down() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mode_roundtrip() {
        for m in [Mode::Auto, Mode::Offline, Mode::Online, Mode::Manual] {
            assert_eq!(Mode::parse(m.as_str()), Some(m));
        }
        assert_eq!(Mode::parse("x"), None);
    }

    #[test]
    fn host_port_parsing() {
        assert_eq!(host_port("https://api.mistral.ai/v1"), Some(("api.mistral.ai".into(), 443)));
        assert_eq!(host_port("http://localhost:1234/v1"), Some(("localhost".into(), 1234)));
        assert_eq!(host_port("ftp://x"), None);
    }

    #[test]
    fn cooldown_expires_logic() {
        clear_cooldown();
        assert!(!cooling_down());
        start_cooldown();
        assert!(cooling_down());
        clear_cooldown();
    }
}
