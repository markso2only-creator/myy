//! Smart Model Router. Режимы: manual (как выбрано), auto (модель по типу запроса),
//! offline (только локальные модели), online (облачная модель из слота «онлайн»).
//! Приватность: облачные запросы разрешаются отдельным переключателем (по умолчанию выключен),
//! память PRISM уходит облаку только если это разрешено отдельно. Есть резервная модель.
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::State;

use super::{agent, caps, config::AiSettings, ollama, providers};
use crate::storage::history::History;

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Kind {
    Fast,
    Code,
    Smart,
    Default,
}

const CODE_WORDS: [&str; 18] = [
    "код", "функци", "скрипт", "python", "rust", "javascript", "typescript", "sql", "баг", "ошибк",
    "компил", "regex", "алгоритм", "```", "def ", "fn ", "import ", "class ",
];

pub fn classify(text: &str, research: bool, task: bool) -> Kind {
    if task || research {
        return Kind::Smart;
    }
    let low = text.to_lowercase();
    if CODE_WORDS.iter().any(|w| low.contains(w)) {
        return Kind::Code;
    }
    let len = text.chars().count();
    if agent::is_smalltalk(text) || len <= 60 {
        return Kind::Fast;
    }
    if len > 500 {
        return Kind::Smart;
    }
    Kind::Default
}

fn kind_label(k: Kind) -> &'static str {
    match k {
        Kind::Fast => "короткий запрос",
        Kind::Code => "запрос про код",
        Kind::Smart => "сложная задача",
        Kind::Default => "обычный запрос",
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct RouterCfg {
    pub mode: String, // manual | auto | offline | online
    pub fast: String,
    pub code: String,
    pub smart: String,
    pub online: String,
    pub fallback: String,
    pub cloud_allowed: bool,
    pub cloud_memory: bool,
}

impl Default for RouterCfg {
    fn default() -> Self {
        Self {
            mode: "manual".into(),
            fast: String::new(),
            code: String::new(),
            smart: String::new(),
            online: String::new(),
            fallback: String::new(),
            cloud_allowed: false,
            cloud_memory: false,
        }
    }
}

pub fn load(h: &History) -> RouterCfg {
    let g = |k: &str| h.get_setting(k).ok().flatten().unwrap_or_default();
    let mode = match g("router.mode").as_str() {
        m @ ("auto" | "offline" | "online" | "manual") => m.to_string(),
        _ => "manual".into(),
    };
    RouterCfg {
        mode,
        fast: g("router.fast"),
        code: g("router.code"),
        smart: g("router.smart"),
        online: g("router.online"),
        fallback: g("router.fallback"),
        cloud_allowed: g("router.cloud") == "1",
        cloud_memory: g("router.cloud_memory") == "1",
    }
}

/// Включает/выключает общий сетевой «рубильник» по сохранённому режиму.
pub fn sync_offline(h: &History) {
    crate::net::set_offline(load(h).mode == "offline");
}

#[tauri::command]
pub fn router_get(h: State<'_, History>) -> RouterCfg {
    load(&h)
}

#[tauri::command]
pub fn router_save(h: State<'_, History>, cfg: RouterCfg) -> Result<(), String> {
    let e = |e: rusqlite::Error| e.to_string();
    let mode = if ["auto", "offline", "online", "manual"].contains(&cfg.mode.as_str()) { cfg.mode.as_str() } else { "manual" };
    h.set_setting("router.mode", mode).map_err(e)?;
    h.set_setting("router.fast", cfg.fast.trim()).map_err(e)?;
    h.set_setting("router.code", cfg.code.trim()).map_err(e)?;
    h.set_setting("router.smart", cfg.smart.trim()).map_err(e)?;
    h.set_setting("router.online", cfg.online.trim()).map_err(e)?;
    h.set_setting("router.fallback", cfg.fallback.trim()).map_err(e)?;
    h.set_setting("router.cloud", if cfg.cloud_allowed { "1" } else { "0" }).map_err(e)?;
    h.set_setting("router.cloud_memory", if cfg.cloud_memory { "1" } else { "0" }).map_err(e)?;
    sync_offline(&h);
    Ok(())
}

/// Облачная ли модель: удалённый https-провайдер (localhost — llama.cpp, LM Studio — считается локальным).
pub fn model_is_cloud(h: &History, model: &str) -> bool {
    providers::resolve(h, model).map_or(false, |r| !r.base_url.starts_with("http://"))
}

pub fn cfg_is_cloud(c: &AiSettings) -> bool {
    c.remote.as_ref().map_or(false, |r| !r.base_url.starts_with("http://"))
}

/// Информация для интерфейса: какая модель отвечает, локальная ли она и почему выбрана.
#[derive(Serialize, Clone)]
pub struct RouterInfo {
    pub conversation_id: i64,
    pub model: String,
    pub cloud: bool,
    pub reason: Option<String>,
}

static LAST: Mutex<Option<RouterInfo>> = Mutex::new(None);

pub fn remember(info: &RouterInfo) {
    *LAST.lock().unwrap() = Some(info.clone());
}

#[tauri::command]
pub fn router_last() -> Option<RouterInfo> {
    LAST.lock().unwrap().clone()
}

pub struct Pick {
    pub model: String,
    pub reason: Option<String>,
}

/// Чистая логика выбора модели (без доступа к БД), поэтому покрыта тестами.
pub fn pick(r: &RouterCfg, current: &str, kind: Kind, is_cloud: &dyn Fn(&str) -> bool) -> Result<Pick, String> {
    let slot = match kind {
        Kind::Fast => r.fast.trim(),
        Kind::Code => r.code.trim(),
        Kind::Smart => r.smart.trim(),
        Kind::Default => "",
    };
    let fb = r.fallback.trim();
    let mut model = current.to_string();
    let mut why: Option<String> = None;

    match r.mode.as_str() {
        "auto" => {
            if !slot.is_empty() {
                model = slot.to_string();
                why = Some(format!("Auto: {}", kind_label(kind)));
            }
        }
        "offline" => {
            if !slot.is_empty() && !is_cloud(slot) {
                model = slot.to_string();
                why = Some(format!("Offline: {}", kind_label(kind)));
            }
            if is_cloud(&model) {
                if !fb.is_empty() && !is_cloud(fb) {
                    model = fb.to_string();
                    why = Some("Offline: облако отключено, использую локальную резервную модель".into());
                } else {
                    return Err("Режим Offline: выбранная модель облачная. Укажите локальную резервную модель в разделе «Роутер».".into());
                }
            }
        }
        "online" => {
            let o = r.online.trim();
            if !o.is_empty() {
                model = o.to_string();
                why = Some("Online: облачная модель из настроек роутера".into());
            }
        }
        _ => {}
    }

    // Приватность: облако только с разрешения пользователя.
    if is_cloud(&model) && !r.cloud_allowed {
        if !is_cloud(current) {
            model = current.to_string();
            why = Some("Облачные запросы отключены в приватности: отвечает локальная модель".into());
        } else if !fb.is_empty() && !is_cloud(fb) {
            model = fb.to_string();
            why = Some("Облачные запросы отключены в приватности: использую локальную резервную модель".into());
        } else {
            return Err("Облачные запросы отключены в настройках приватности. Разрешите их в разделе «Роутер» или выберите локальную модель.".into());
        }
    }
    if model == current && why.as_deref().map_or(false, |w| w.starts_with("Auto") || w.starts_with("Online")) {
        why = None; // выбранная модель совпала с текущей — переключения не было
    }
    Ok(Pick { model, reason: why })
}

pub struct Route {
    pub cfg: AiSettings,
    pub reason: Option<String>,
    pub fallback: Option<AiSettings>,
}

fn with_model(h: &History, base: &AiSettings, m: &str) -> Option<AiSettings> {
    let remote = providers::resolve(h, m);
    if m.starts_with(providers::PREFIX) && remote.is_none() {
        return None;
    }
    let mut c = base.clone();
    c.model = m.to_string();
    c.remote = remote;
    Some(c)
}

pub fn route(h: &History, cfg: AiSettings, text: &str, research: bool, task: bool) -> Result<Route, String> {
    let r = load(h);
    let kind = classify(text, research, task);
    let is_cloud = |m: &str| model_is_cloud(h, m);
    let mut p = pick(&r, &cfg.model, kind, &is_cloud)?;
    // Модель-эмбеддер не умеет вести диалог: в чат её не направляем, остаётся выбранная пользователем.
    if let Some(why) = caps::chat_guard(&p.model, &cfg.model) {
        p.model = cfg.model.clone();
        p.reason = Some(why);
    }
    let chosen = if p.model == cfg.model { cfg.clone() } else { with_model(h, &cfg, &p.model).unwrap_or_else(|| cfg.clone()) };
    let fb = r.fallback.trim();
    let fallback = if !fb.is_empty() && fb != chosen.model && caps::caps_by_name(fb).chat && (r.cloud_allowed || !is_cloud(fb)) {
        with_model(h, &cfg, fb)
    } else {
        None
    };
    Ok(Route { cfg: chosen, reason: p.reason, fallback })
}

/// Что выберет роутер для данного текста (без отправки запроса): для проверки настроек в интерфейсе.
#[derive(Serialize)]
pub struct Preview {
    pub kind: String,
    pub model: String,
    pub cloud: bool,
    pub reason: Option<String>,
    pub fallback: Option<String>,
    pub error: Option<String>,
}

#[tauri::command]
pub fn router_preview(h: State<'_, History>, text: String, research: bool, task: bool) -> Preview {
    let cfg = super::config::load(&h);
    let kind = match classify(&text, research, task) {
        Kind::Fast => "fast",
        Kind::Code => "code",
        Kind::Smart => "smart",
        Kind::Default => "default",
    }
    .to_string();
    match route(&h, cfg, &text, research, task) {
        Ok(r) => Preview {
            kind,
            model: providers::display_name(&r.cfg.model),
            cloud: cfg_is_cloud(&r.cfg),
            reason: r.reason,
            fallback: r.fallback.map(|f| providers::display_name(&f.model)),
            error: None,
        },
        Err(e) => Preview { kind, model: String::new(), cloud: false, reason: None, fallback: None, error: Some(e) },
    }
}

/// Возможности модели: для локальной модели спрашиваем Ollama, иначе — оценка по названию (поле `source`).
#[tauri::command]
pub async fn model_caps(app: tauri::AppHandle, model: String) -> caps::ModelCaps {
    use tauri::Manager;
    let host = super::config::load(&app.state::<History>()).host;
    if !model.starts_with(providers::PREFIX) {
        if let Some(list) = ollama::show_capabilities(&host, &model).await {
            return caps::caps_from_ollama(&model, &list);
        }
    }
    caps::caps_by_name(&model)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cloud(m: &str) -> bool {
        m.starts_with("remote::openai")
    }

    fn cfg(mode: &str) -> RouterCfg {
        RouterCfg {
            mode: mode.into(),
            fast: "tiny".into(),
            code: "coder".into(),
            smart: "remote::openai::big".into(),
            online: "remote::openai::big".into(),
            fallback: "safe".into(),
            cloud_allowed: true,
            cloud_memory: false,
        }
    }

    #[test]
    fn classification() {
        assert_eq!(classify("привет", false, false), Kind::Fast);
        assert_eq!(classify("напиши функцию сортировки на python", false, false), Kind::Code);
        assert_eq!(classify("сравни рынки ноутбуков", true, false), Kind::Smart);
        assert_eq!(classify("x", false, true), Kind::Smart);
        let long = "слово ".repeat(120);
        assert_eq!(classify(&long, false, false), Kind::Smart);
        let mid = "расскажи подробно как устроена память компьютера и зачем нужен кэш процессора";
        assert_eq!(classify(mid, false, false), Kind::Default);
    }

    #[test]
    fn manual_keeps_model() {
        let p = pick(&cfg("manual"), "mine", Kind::Fast, &cloud).unwrap();
        assert_eq!(p.model, "mine");
        assert!(p.reason.is_none());
    }

    #[test]
    fn auto_uses_slots() {
        let p = pick(&cfg("auto"), "mine", Kind::Fast, &cloud).unwrap();
        assert_eq!(p.model, "tiny");
        assert!(p.reason.unwrap().starts_with("Auto"));
        let p = pick(&cfg("auto"), "mine", Kind::Default, &cloud).unwrap();
        assert_eq!(p.model, "mine");
    }

    #[test]
    fn offline_never_cloud() {
        let p = pick(&cfg("offline"), "mine", Kind::Smart, &cloud).unwrap();
        assert_eq!(p.model, "mine"); // облачный слот пропущен
        let p = pick(&cfg("offline"), "remote::openai::x", Kind::Default, &cloud).unwrap();
        assert_eq!(p.model, "safe"); // облачную текущую заменила локальная резервная
        let mut c = cfg("offline");
        c.fallback = String::new();
        assert!(pick(&c, "remote::openai::x", Kind::Default, &cloud).is_err());
    }

    #[test]
    fn privacy_gate() {
        let mut c = cfg("online");
        c.cloud_allowed = false;
        let p = pick(&c, "mine", Kind::Default, &cloud).unwrap();
        assert_eq!(p.model, "mine");
        assert!(p.reason.unwrap().contains("приватности"));
        c.mode = "manual".into();
        assert!(pick(&c, "remote::openai::x", Kind::Default, &cloud).is_ok_and(|p| p.model == "safe"));
        c.fallback = String::new();
        assert!(pick(&c, "remote::openai::x", Kind::Default, &cloud).is_err());
    }
}
