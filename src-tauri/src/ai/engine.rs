//! PRISM Dual Engine: единая абстракция локальных и облачных моделей.
//!
//! Модель в настройках по-прежнему хранится одной строкой (ключ `ollama.model`), чтобы старые
//! установки продолжали работать: `qwen2.5:1.5b` — локальная модель, `remote::<провайдер>::<модель>` —
//! облачная. `ModelRef` разбирает эту строку, `Backend` выполняет запрос выбранным движком.
//! Остальные части приложения (чат, планировщик) вызывают только `Backend::chat`.

use serde::Serialize;
use serde_json::Value;
use tauri::State;
use tokio::sync::Notify;

use super::config::{self, AiSettings};
use super::ollama::{self, AiErr, Outcome};
use super::llamacpp::{self, GGUF_PREFIX};
use super::providers::{self, Remote, PREFIX};
use crate::storage::history::History;

#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum EngineKind {
    Local,
    Cloud,
}

/// Разобранная строка модели из настроек.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModelRef {
    pub kind: EngineKind,
    pub provider: Option<String>,
    pub model: String,
    /// Модель запускается встроенным движком llama.cpp (`gguf::<файл>`), а не Ollama.
    pub gguf: bool,
}

impl ModelRef {
    pub fn parse(s: &str) -> ModelRef {
        if let Some((id, m)) = s.strip_prefix(PREFIX).and_then(|r| r.split_once("::")) {
            return ModelRef { kind: EngineKind::Cloud, provider: Some(id.to_string()), model: m.to_string(), gguf: false };
        }
        if let Some(f) = s.strip_prefix(GGUF_PREFIX) {
            return ModelRef { kind: EngineKind::Local, provider: None, model: f.to_string(), gguf: true };
        }
        ModelRef { kind: EngineKind::Local, provider: None, model: s.to_string(), gguf: false }
    }

    pub fn encode(&self) -> String {
        match &self.provider {
            Some(p) => format!("{}{}::{}", PREFIX, p, self.model),
            None if self.gguf => format!("{}{}", GGUF_PREFIX, self.model),
            None => self.model.clone(),
        }
    }
}

/// Конкретная реализация движка. Новые локальные рантаймы добавляются как варианты.
#[derive(Clone)]
pub enum Backend {
    /// Локальный Ollama (только localhost).
    Ollama { host: String, model: String },
    /// Встроенный движок llama.cpp: файл GGUF из папки моделей PRISM (сервер запускается лениво).
    LlamaCpp { file: String },
    /// Любой OpenAI-совместимый сервер: облачный провайдер или локальный сервер (llama.cpp, LM Studio).
    OpenAi { remote: Remote, kind: EngineKind },
}

impl Backend {
    pub fn kind(&self) -> EngineKind {
        match self {
            Backend::Ollama { .. } | Backend::LlamaCpp { .. } => EngineKind::Local,
            Backend::OpenAi { kind, .. } => *kind,
        }
    }

    /// Короткое имя модели для интерфейса и журнала (без ключей и адресов).
    pub fn label(&self) -> String {
        match self {
            Backend::Ollama { model, .. } => model.clone(),
            Backend::LlamaCpp { file } => format!("{file} (встроенный)"),
            Backend::OpenAi { remote, .. } => remote.label.clone(),
        }
    }

    /// Потоковый запрос. Отмена через `cancel` прерывает и ожидание, и генерацию.
    pub async fn chat<F: FnMut(&str)>(
        &self,
        messages: Vec<Value>,
        num_ctx: u32,
        max_tokens: u32,
        cancel: &Notify,
        mut on_delta: F,
    ) -> Result<Outcome, AiErr> {
        match self {
            Backend::Ollama { host, model } => {
                ollama::stream_chat(host, model, messages, num_ctx, max_tokens, cancel, on_delta).await
            }
            Backend::LlamaCpp { file } => {
                let work = async {
                    let base_url = llamacpp::ensure_started(file).await?;
                    let remote = Remote { base_url, api_key: String::new(), model: file.clone(), label: file.clone(), consent: true };
                    let mut wrapped = |d: &str| {
                        llamacpp::touch();
                        on_delta(d);
                    };
                    providers::remote_chat(&remote, messages, max_tokens, &mut wrapped).await
                };
                tokio::select! {
                    biased;
                    _ = cancel.notified() => Ok(Outcome::Cancelled),
                    res = work => res,
                }
            }
            Backend::OpenAi { remote, kind } => {
                if *kind == EngineKind::Cloud && !remote.consent {
                    return Err(AiErr::new(
                        "no_consent",
                        "Отправка сообщений этому облачному провайдеру не разрешена. Включите разрешение в настройках провайдера.",
                    ));
                }
                tokio::select! {
                    biased;
                    _ = cancel.notified() => Ok(Outcome::Cancelled),
                    res = providers::remote_chat(remote, messages, max_tokens, &mut on_delta) => res,
                }
            }
        }
    }
}

impl Backend {
    /// Можно ли отправлять сообщения этому движку (для облака нужно согласие пользователя).
    pub fn allowed(&self) -> bool {
        match self {
            Backend::OpenAi { remote, kind } => *kind == EngineKind::Local || remote.consent,
            _ => true,
        }
    }
}

fn kind_of_remote(r: &Remote) -> EngineKind {
    // Локальные OpenAI-совместимые серверы (http://localhost…) — не облако.
    if r.base_url.starts_with("http://") { EngineKind::Local } else { EngineKind::Cloud }
}

/// Движок для произвольной строки модели из настроек. None — облачный провайдер удалён.
pub fn backend_for_model(h: &History, host: &str, model: &str) -> Option<Backend> {
    let m = model.trim();
    if m.is_empty() {
        return None;
    }
    if m.starts_with(PREFIX) {
        let r = providers::resolve(h, m)?;
        let kind = kind_of_remote(&r);
        return Some(Backend::OpenAi { remote: r, kind });
    }
    if let Some(file) = m.strip_prefix(GGUF_PREFIX) {
        return Some(Backend::LlamaCpp { file: file.to_string() });
    }
    Some(Backend::Ollama { host: host.to_string(), model: m.to_string() })
}

/// Движок, соответствующий выбранной в настройках модели.
pub fn backend_for(cfg: &AiSettings) -> Backend {
    if let Some(r) = &cfg.remote {
        return Backend::OpenAi { remote: r.clone(), kind: kind_of_remote(r) };
    }
    if let Some(file) = cfg.model.strip_prefix(GGUF_PREFIX) {
        return Backend::LlamaCpp { file: file.to_string() };
    }
    Backend::Ollama { host: cfg.host.clone(), model: cfg.model.clone() }
}

#[derive(Serialize)]
pub struct EngineInfo {
    pub kind: EngineKind,
    /// Читаемое имя модели (для облака — вместе с провайдером).
    pub model: String,
    /// Выбрана ли какая-нибудь модель.
    pub configured: bool,
}

/// Текущий движок и модель — для индикатора LOCAL / CLOUD в интерфейсе.
#[tauri::command]
pub fn engine_info(h: State<'_, History>) -> EngineInfo {
    let cfg = config::load(&h);
    let configured = !cfg.model.trim().is_empty();
    let backend = backend_for(&cfg);
    EngineInfo { kind: backend.kind(), model: backend.label(), configured }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_local_and_cloud() {
        let l = ModelRef::parse("qwen2.5:1.5b");
        assert_eq!(l.kind, EngineKind::Local);
        assert_eq!(l.provider, None);
        assert_eq!(l.encode(), "qwen2.5:1.5b");

        let c = ModelRef::parse("remote::groq::openai/gpt-oss-20b");
        assert_eq!(c.kind, EngineKind::Cloud);
        assert_eq!(c.provider.as_deref(), Some("groq"));
        assert_eq!(c.model, "openai/gpt-oss-20b");
        assert_eq!(c.encode(), "remote::groq::openai/gpt-oss-20b");

        let g = ModelRef::parse("gguf::qwen2.5-1.5b-instruct-q4_k_m.gguf");
        assert_eq!(g.kind, EngineKind::Local);
        assert!(g.gguf);
        assert_eq!(g.encode(), "gguf::qwen2.5-1.5b-instruct-q4_k_m.gguf");
    }

    #[test]
    fn malformed_remote_is_treated_as_local_name() {
        // Без второго «::» это не облачная ссылка — не падаем и не отправляем в облако.
        assert_eq!(ModelRef::parse("remote::broken").kind, EngineKind::Local);
    }
}
