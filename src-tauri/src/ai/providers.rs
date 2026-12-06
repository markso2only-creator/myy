//! Облачные провайдеры с OpenAI-совместимым API (OpenAI, OpenRouter, Groq, DeepSeek, Mistral,
//! Together, Gemini-compat, а также локальные LM Studio и т.п.).
//! Ключи хранятся только в Диспетчере учётных данных Windows и никогда не попадают в файлы,
//! журнал или интерфейс. Список моделей запрашивается у самого провайдера, поэтому
//! идентификаторы всегда настоящие. Выбранная модель хранится как `remote::<provider>::<model>`.
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::State;
use tokio::sync::Notify;

use super::config::AiSettings;
use super::ollama::{self, AiErr, Outcome};
use crate::storage::history::History;

const LIST_KEY: &str = "providers.list";
pub const PREFIX: &str = "remote::";

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
struct Stored {
    id: String,
    name: String,
    base_url: String,
    enabled: Vec<String>,
}

#[derive(Serialize)]
pub struct ProviderInfo {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub has_key: bool,
    pub enabled: Vec<String>,
}

/// Всё нужное для запроса к облаку; в интерфейс не отдаётся (serde(skip) в AiSettings).
#[derive(Clone)]
pub struct Remote {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub label: String,
}

// ---------- хранилище ключей ----------
#[cfg(windows)]
mod secret {
    const SERVICE: &str = "PRISM Desktop";
    pub fn set(id: &str, key: &str) -> Result<(), String> {
        keyring::Entry::new(SERVICE, id)
            .and_then(|e| e.set_password(key))
            .map_err(|e| format!("Не удалось сохранить ключ в Диспетчере учётных данных: {e}"))
    }
    pub fn get(id: &str) -> Option<String> {
        keyring::Entry::new(SERVICE, id).ok()?.get_password().ok().filter(|k| !k.is_empty())
    }
    pub fn delete(id: &str) {
        if let Ok(e) = keyring::Entry::new(SERVICE, id) {
            let _ = e.delete_credential();
        }
    }
}
#[cfg(not(windows))]
mod secret {
    pub fn set(_: &str, _: &str) -> Result<(), String> {
        Err("Безопасное хранилище ключей доступно только в Windows".into())
    }
    pub fn get(_: &str) -> Option<String> {
        None
    }
    pub fn delete(_: &str) {}
}

// ---------- список провайдеров ----------
fn load_list(h: &History) -> Vec<Stored> {
    h.get_setting(LIST_KEY)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_list(h: &History, list: &[Stored]) -> Result<(), String> {
    let json = serde_json::to_string(list).map_err(|e| e.to_string())?;
    h.set_setting(LIST_KEY, &json).map_err(|e| e.to_string())
}

fn info(p: &Stored) -> ProviderInfo {
    ProviderInfo {
        id: p.id.clone(),
        name: p.name.clone(),
        base_url: p.base_url.clone(),
        has_key: secret::get(&p.id).is_some(),
        enabled: p.enabled.clone(),
    }
}

/// Только https; http допустим лишь для локальных серверов (LM Studio и т.п.).
fn valid_url(u: &str) -> bool {
    if u.starts_with("https://") && u.len() > 12 {
        return true;
    }
    for local in ["http://localhost", "http://127.0.0.1", "http://[::1]"] {
        if let Some(rest) = u.strip_prefix(local) {
            return rest.is_empty() || rest.starts_with(':') || rest.starts_with('/');
        }
    }
    false
}

fn is_local(u: &str) -> bool {
    u.starts_with("http://")
}

fn slug(name: &str) -> String {
    let s: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let s = s.trim_matches('-').to_string();
    if s.is_empty() { "provider".into() } else { s.chars().take(24).collect() }
}

/// По строке модели `remote::id::model` собирает данные для запроса.
pub fn resolve(h: &History, model: &str) -> Option<Remote> {
    let rest = model.strip_prefix(PREFIX)?;
    let (id, m) = rest.split_once("::")?;
    let p = load_list(h).into_iter().find(|p| p.id == id)?;
    Some(Remote {
        base_url: p.base_url.trim_end_matches('/').to_string(),
        api_key: secret::get(id).unwrap_or_default(),
        model: m.to_string(),
        label: format!("{m} ({})", p.name),
    })
}

/// Человекочитаемое имя модели для статистики и интерфейса.
pub fn display_name(model: &str) -> String {
    match model.strip_prefix(PREFIX).and_then(|r| r.split_once("::")) {
        Some((id, m)) => format!("{m} ({id})"),
        None => model.to_string(),
    }
}

// ---------- команды ----------
#[tauri::command]
pub fn providers_list(h: State<'_, History>) -> Vec<ProviderInfo> {
    load_list(&h).iter().map(info).collect()
}

/// Создать (id = None) или изменить провайдера. Пустой ключ при изменении оставляет прежний.
#[tauri::command]
pub fn provider_save(
    h: State<'_, History>,
    id: Option<String>,
    name: String,
    base_url: String,
    api_key: Option<String>,
) -> Result<ProviderInfo, String> {
    let name = name.trim().to_string();
    let base_url = base_url.trim().trim_end_matches('/').to_string();
    if name.is_empty() {
        return Err("Укажите название провайдера".into());
    }
    if !valid_url(&base_url) {
        return Err("Адрес API должен начинаться с https:// (http допустим только для localhost)".into());
    }
    let key = api_key.map(|k| k.trim().to_string()).filter(|k| !k.is_empty());
    let mut list = load_list(&h);
    let id = match id {
        Some(i) if list.iter().any(|p| p.id == i) => i,
        _ => {
            let base = slug(&name);
            let mut cand = base.clone();
            let mut n = 2;
            while list.iter().any(|p| p.id == cand) {
                cand = format!("{base}-{n}");
                n += 1;
            }
            cand
        }
    };
    if is_local(&base_url) && key.is_none() && secret::get(&id).is_none() {
        // Локальным серверам ключ не нужен — сохраняем без него.
    } else if let Some(k) = &key {
        secret::set(&id, k)?;
    }
    let entry = Stored {
        id: id.clone(),
        name,
        base_url,
        enabled: list.iter().find(|p| p.id == id).map(|p| p.enabled.clone()).unwrap_or_default(),
    };
    match list.iter_mut().find(|p| p.id == id) {
        Some(p) => *p = entry.clone(),
        None => list.push(entry.clone()),
    }
    save_list(&h, &list)?;
    Ok(info(&entry))
}

#[tauri::command]
pub fn provider_delete(h: State<'_, History>, id: String) -> Result<(), String> {
    let mut list = load_list(&h);
    list.retain(|p| p.id != id);
    save_list(&h, &list)?;
    secret::delete(&id);
    Ok(())
}

#[tauri::command]
pub fn provider_set_enabled(h: State<'_, History>, id: String, models: Vec<String>) -> Result<(), String> {
    let mut list = load_list(&h);
    let p = list.iter_mut().find(|p| p.id == id).ok_or("Провайдер не найден")?;
    let mut m = models;
    m.sort();
    m.dedup();
    p.enabled = m;
    save_list(&h, &list)
}

fn http() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())
}

fn auth(rb: reqwest::RequestBuilder, key: &str) -> reqwest::RequestBuilder {
    if key.is_empty() { rb } else { rb.bearer_auth(key) }
}

fn api_error(code: u16, body: &str) -> String {
    let msg = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| {
            v.pointer("/error/message")
                .or_else(|| v.get("error"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_default();
    let msg: String = msg.chars().take(300).collect();
    match code {
        401 | 403 => format!("Провайдер отклонил ключ ({code}). Проверьте API-ключ в настройках."),
        404 => format!("Не найдено ({code}). Проверьте адрес API и название модели. {msg}"),
        429 => format!("Лимит запросов или баланс провайдера исчерпан (429). {msg}"),
        _ if msg.is_empty() => format!("Ошибка провайдера ({code})"),
        _ => format!("Ошибка провайдера ({code}): {msg}"),
    }
}

/// Список моделей, который провайдер сообщает сам (GET {base}/models).
#[tauri::command]
pub async fn provider_models(h: State<'_, History>, id: String) -> Result<Vec<String>, String> {
    let (base, key) = {
        let p = load_list(&h).into_iter().find(|p| p.id == id).ok_or("Провайдер не найден")?;
        (p.base_url.trim_end_matches('/').to_string(), secret::get(&id).unwrap_or_default())
    };
    crate::net::guard_url(&base)?;
    let c = http()?;
    let resp = tokio::time::timeout(
        Duration::from_secs(20),
        auth(c.get(format!("{base}/models")), &key).send(),
    )
    .await
    .map_err(|_| "Провайдер не отвечает (таймаут)".to_string())?
    .map_err(|e| format!("Нет связи с провайдером: {}", e.without_url()))?;
    let code = resp.status().as_u16();
    let body = resp.text().await.map_err(|e| e.to_string())?;
    if !(200..300).contains(&code) {
        return Err(api_error(code, &body));
    }
    let v: Value = serde_json::from_str(&body).map_err(|_| "Провайдер вернул не JSON".to_string())?;
    // Обычно {"data":[{"id":..}]}; у некоторых — сразу массив.
    let arr = v.get("data").and_then(Value::as_array).or_else(|| v.as_array()).ok_or("Неожиданный формат списка моделей")?;
    let mut out: Vec<String> = arr
        .iter()
        .filter_map(|m| m.get("id").and_then(Value::as_str))
        .map(|s| s.strip_prefix("models/").unwrap_or(s).to_string())
        .collect();
    out.sort();
    out.dedup();
    Ok(out)
}

// ---------- чат ----------
/// Единая точка вызова: облако, если выбрана `remote::` модель, иначе локальный Ollama.
pub async fn chat<F: FnMut(&str)>(
    cfg: &AiSettings,
    messages: Vec<Value>,
    num_ctx: u32,
    max_tokens: u32,
    cancel: &Notify,
    mut on_delta: F,
) -> Result<Outcome, AiErr> {
    match &cfg.remote {
        None => ollama::stream_chat(&cfg.host, &cfg.model, messages, num_ctx, max_tokens, cancel, on_delta).await,
        Some(r) => {
            tokio::select! {
                biased;
                _ = cancel.notified() => Ok(Outcome::Cancelled),
                res = remote_chat(r, messages, max_tokens, &mut on_delta) => res,
            }
        }
    }
}

async fn remote_chat<F: FnMut(&str)>(
    r: &Remote,
    messages: Vec<Value>,
    max_tokens: u32,
    on_delta: &mut F,
) -> Result<Outcome, AiErr> {
    let e = |m: String| AiErr::new("api", m);
    crate::net::guard_url(&r.base_url).map_err(|m| AiErr::new("offline", m))?;
    let c = http().map_err(&e)?;
    let mut body = json!({
        "model": r.model,
        "messages": messages,
        "stream": true,
        "max_tokens": max_tokens,
        "stream_options": { "include_usage": true }
    });
    let started = Instant::now();

    // До трёх попыток: часть провайдеров не принимает max_tokens или stream_options.
    let mut resp = None;
    for _ in 0..3 {
        let rs = auth(c.post(format!("{}/chat/completions", r.base_url)), &r.api_key)
            .json(&body)
            .send()
            .await
            .map_err(|er| AiErr::new("api", format!("Нет связи с провайдером: {}", er.without_url())))?;
        if rs.status().is_success() {
            resp = Some(rs);
            break;
        }
        let code = rs.status().as_u16();
        let text = rs.text().await.unwrap_or_default();
        let low = text.to_lowercase();
        if code == 400 && low.contains("max_completion_tokens") && body.get("max_tokens").is_some() {
            body.as_object_mut().map(|o| o.remove("max_tokens"));
            body["max_completion_tokens"] = json!(max_tokens);
        } else if code == 400 && low.contains("stream_options") && body.get("stream_options").is_some() {
            body.as_object_mut().map(|o| o.remove("stream_options"));
        } else {
            return Err(e(api_error(code, &text)));
        }
    }
    let resp = resp.ok_or_else(|| e("Провайдер не принял запрос".into()))?;

    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new();
    let (mut prompt_tokens, mut gen_tokens) = (0_i64, 0_i64);
    let mut first_at: Option<Instant> = None;
    'outer: loop {
        let chunk = match tokio::time::timeout(Duration::from_secs(90), stream.next()).await {
            Err(_) => return Err(e("Провайдер не отвечает (таймаут)".into())),
            Ok(None) => break,
            Ok(Some(Err(er))) => return Err(e(format!("Связь прервана: {}", er.without_url()))),
            Ok(Some(Ok(b))) => b,
        };
        buf.extend_from_slice(&chunk);
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line);
            let line = line.trim();
            let Some(data) = line.strip_prefix("data:") else { continue };
            let data = data.trim();
            if data == "[DONE]" {
                break 'outer;
            }
            let Ok(v) = serde_json::from_str::<Value>(data) else { continue };
            if let Some(msg) = v.pointer("/error/message").and_then(Value::as_str) {
                return Err(e(format!("Ошибка провайдера: {msg}")));
            }
            if let Some(u) = v.get("usage").filter(|u| u.is_object()) {
                prompt_tokens = u.get("prompt_tokens").and_then(Value::as_i64).unwrap_or(prompt_tokens);
                gen_tokens = u.get("completion_tokens").and_then(Value::as_i64).unwrap_or(gen_tokens);
            }
            if let Some(t) = v.pointer("/choices/0/delta/content").and_then(Value::as_str) {
                if !t.is_empty() {
                    first_at.get_or_insert_with(Instant::now);
                    on_delta(t);
                }
            }
        }
    }
    let total_ms = started.elapsed().as_millis() as i64;
    let eval_ms = first_at.map(|t| t.elapsed().as_millis() as i64).unwrap_or(0);
    ollama::set_metrics(total_ms, prompt_tokens, gen_tokens, eval_ms);
    Ok(Outcome::Done)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_rules() {
        assert!(valid_url("https://api.openai.com/v1"));
        assert!(valid_url("http://localhost:1234/v1"));
        assert!(valid_url("http://127.0.0.1:8080"));
        assert!(!valid_url("http://api.example.com/v1"));
        assert!(!valid_url("http://localhost.evil.com/v1"));
        assert!(!valid_url("ftp://x"));
        assert!(!valid_url("https://"));
    }

    #[test]
    fn model_string_roundtrip() {
        assert_eq!(display_name("remote::groq::openai/gpt-oss-20b"), "openai/gpt-oss-20b (groq)");
        assert_eq!(display_name("qwen2.5:1.5b"), "qwen2.5:1.5b");
        assert_eq!(slug("Open Router!"), "open-router");
    }

    #[test]
    fn error_texts() {
        assert!(api_error(401, "{}").contains("ключ"));
        assert!(api_error(500, r#"{"error":{"message":"boom"}}"#).contains("boom"));
    }
}

/// Регистрирует локального OpenAI-совместимого провайдера (llama.cpp) и включает в нём модель.
/// Возвращает строку модели для выбора в PRISM.
pub fn ensure_local(h: &History, id: &str, name: &str, base_url: &str, model: &str) -> Result<String, String> {
    if !valid_url(base_url) {
        return Err("Некорректный адрес локального сервера".into());
    }
    let mut list = load_list(h);
    match list.iter_mut().find(|p| p.id == id) {
        Some(p) => {
            p.base_url = base_url.to_string();
            p.enabled.retain(|m| m != model);
            p.enabled.push(model.to_string());
        }
        None => list.push(Stored { id: id.into(), name: name.into(), base_url: base_url.into(), enabled: vec![model.to_string()] }),
    }
    save_list(h, &list)?;
    Ok(format!("{PREFIX}{id}::{model}"))
}
