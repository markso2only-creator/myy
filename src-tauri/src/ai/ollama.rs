//! Клиент локального Ollama. Работает только с localhost: переписка не покидает компьютер.
//! Скачивание модели (pull) выполняет сам Ollama по явной команде пользователя.

use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;
use tokio::sync::Notify;

/// Сколько Ollama держит модель в видеопамяти после ответа (по умолчанию — всего 5 минут).
const KEEP_ALIVE: &str = "30m";

/// Скорость последнего ответа (из финального пакета Ollama) — для журнала prism.log.
static LAST_STATS: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
/// (total_ms, prompt_tokens, gen_tokens, eval_ms) последнего успешного ответа.
static LAST_METRICS: std::sync::Mutex<Option<(i64, i64, i64, i64)>> = std::sync::Mutex::new(None);
pub fn set_metrics(total_ms: i64, prompt: i64, gen: i64, eval_ms: i64) {
    *LAST_METRICS.lock().unwrap() = Some((total_ms, prompt, gen, eval_ms));
}
pub fn take_metrics() -> Option<(i64, i64, i64, i64)> {
    LAST_METRICS.lock().unwrap().take()
}
pub fn take_stats() -> String {
    std::mem::take(&mut *LAST_STATS.lock().unwrap())
}
fn record_stats(v: &Value) {
    let n_of = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    *LAST_METRICS.lock().unwrap() = Some((
        n_of("total_duration") / 1_000_000,
        n_of("prompt_eval_count"),
        n_of("eval_count"),
        n_of("eval_duration") / 1_000_000,
    ));
    let ms = |k: &str| v.get(k).and_then(Value::as_u64).unwrap_or(0) as f64 / 1e6;
    let n = v.get("eval_count").and_then(Value::as_u64).unwrap_or(0);
    let ev = ms("eval_duration");
    let tps = if ev > 0.0 { n as f64 / (ev / 1000.0) } else { 0.0 };
    *LAST_STATS.lock().unwrap() = format!(
        "загрузка {:.1} с, обработка запроса {:.1} с ({} ток.), генерация {:.1} ток/с, всего {:.1} с",
        ms("load_duration") / 1000.0, ms("prompt_eval_duration") / 1000.0,
        v.get("prompt_eval_count").and_then(Value::as_u64).unwrap_or(0), tps, ms("total_duration") / 1000.0
    );
}

pub struct AiErr {
    pub kind: &'static str,
    pub msg: String,
}

impl AiErr {
    pub fn new(kind: &'static str, msg: impl Into<String>) -> Self {
        Self { kind, msg: msg.into() }
    }
}

pub enum Outcome {
    Done,
    Cancelled,
}

#[derive(Serialize, Clone)]
pub struct ModelInfo {
    pub name: String,
    pub size: u64,
}

#[derive(Serialize, Clone)]
pub struct PullProgress {
    pub name: String,
    pub status: String,
    pub total: u64,
    pub completed: u64,
}

fn client(connect_secs: u64) -> Result<reqwest::Client, AiErr> {
    reqwest::Client::builder()
        .no_proxy() // localhost никогда не должен идти через прокси
        .connect_timeout(Duration::from_secs(connect_secs))
        .build()
        .map_err(|e| AiErr::new("api", e.to_string()))
}

fn url(host: &str, path: &str) -> String {
    format!("{}/{}", host.trim_end_matches('/'), path)
}

fn conn_err(e: reqwest::Error) -> AiErr {
    if e.is_connect() || e.is_timeout() {
        AiErr::new("not_running", "Ollama не запущен или не установлен. Откройте настройки.")
    } else {
        AiErr::new("api", format!("Ошибка связи с Ollama: {}", e.without_url()))
    }
}

async fn error_text(resp: reqwest::Response) -> String {
    let body = resp.text().await.unwrap_or_default();
    serde_json::from_str::<Value>(&body)
        .ok()
        .and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default()
        .chars()
        .take(300)
        .collect()
}

/// Версия Ollama, если он запущен и отвечает.
pub async fn version(host: &str) -> Option<String> {
    let c = client(3).ok()?;
    let r = tokio::time::timeout(Duration::from_secs(4), c.get(url(host, "api/version")).send())
        .await
        .ok()?
        .ok()?;
    if !r.status().is_success() {
        return None;
    }
    let v: Value = r.json().await.ok()?;
    Some(v.get("version")?.as_str()?.to_string())
}

/// Установленные локальные модели.
pub async fn installed_models(host: &str) -> Result<Vec<ModelInfo>, AiErr> {
    let c = client(3)?;
    let r = tokio::time::timeout(Duration::from_secs(8), c.get(url(host, "api/tags")).send())
        .await
        .map_err(|_| AiErr::new("not_running", "Ollama не отвечает"))?
        .map_err(conn_err)?;
    if !r.status().is_success() {
        return Err(AiErr::new("api", format!("Ollama вернул {}", r.status().as_u16())));
    }
    let v: Value = r.json().await.map_err(|e| AiErr::new("api", e.to_string()))?;
    let mut out: Vec<ModelInfo> = v
        .get("models")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|m| {
                    Some(ModelInfo {
                        name: m.get("name")?.as_str()?.to_string(),
                        size: m.get("size").and_then(Value::as_u64).unwrap_or(0),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

/// Читает NDJSON-поток; `f` возвращает Ok(true), когда поток можно закончить.
async fn read_ndjson<F: FnMut(Value) -> Result<bool, AiErr>>(
    resp: reqwest::Response,
    idle: Duration,
    mut f: F,
) -> Result<Outcome, AiErr> {
    let mut stream = resp.bytes_stream();
    let mut buf: Vec<u8> = Vec::new(); // bytes: UTF-8 characters may cross network chunks
    let mut completed = false;
    loop {
        let chunk = match tokio::time::timeout(idle, stream.next()).await {
            Err(_) => return Err(AiErr::new("api", "Ollama не отвечает (таймаут)")),
            Ok(None) => break,
            Ok(Some(Err(e))) => return Err(conn_err(e)),
            Ok(Some(Ok(b))) => b,
        };
        buf.extend_from_slice(&chunk);
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let mut line: Vec<u8> = buf.drain(..=pos).collect();
            while matches!(line.last(), Some(b'\n' | b'\r')) { line.pop(); }
            if line.is_empty() {
                continue;
            }
            let value = serde_json::from_slice::<Value>(&line)
                .map_err(|e| AiErr::new("api", format!("Некорректный ответ Ollama: {e}")))?;
            if f(value)? {
                completed = true;
                break;
            }
        }
        if completed {
            return Ok(Outcome::Done);
        }
    }

    // Some servers may close the stream without a trailing newline.
    if !buf.iter().all(u8::is_ascii_whitespace) {
        let value = serde_json::from_slice::<Value>(&buf)
            .map_err(|e| AiErr::new("api", format!("Некорректный последний фрагмент Ollama: {e}")))?;
        completed = f(value)?;
    }
    if completed {
        Ok(Outcome::Done)
    } else {
        Err(AiErr::new("api", "Ollama завершила поток без сигнала окончания"))
    }
}

/// Прогрев: загружает модель в видеопамять заранее, чтобы первый ответ не ждал загрузки.
/// Пустой запрос ничего не генерирует; ошибки игнорируются.
pub async fn preload(host: &str, model: &str, num_ctx: u32) {
    let Ok(c) = client(3) else { return };
    let body = json!({
        "model": model,
        "messages": [],
        "stream": false,
        "keep_alive": KEEP_ALIVE,
        "options": { "num_ctx": num_ctx }
    });
    let _ = tokio::time::timeout(
        Duration::from_secs(120),
        c.post(url(host, "api/chat")).json(&body).send(),
    )
    .await;
}

/// Потоковый чат. Отмена (`cancel`) прерывает и ожидание загрузки модели, и генерацию.
pub async fn stream_chat<F: FnMut(&str)>(
    host: &str,
    model: &str,
    messages: Vec<Value>,
    num_ctx: u32,
    max_tokens: u32,
    cancel: &Notify,
    mut on_delta: F,
) -> Result<Outcome, AiErr> {
    tokio::select! {
        biased;
        _ = cancel.notified() => Ok(Outcome::Cancelled),
        r = chat_inner(host, model, messages, num_ctx, max_tokens, &mut on_delta) => r,
    }
}

async fn chat_inner<F: FnMut(&str)>(
    host: &str,
    model: &str,
    messages: Vec<Value>,
    num_ctx: u32,
    max_tokens: u32,
    on_delta: &mut F,
) -> Result<Outcome, AiErr> {
    let c = client(5)?;
    // num_ctx ограничен, чтобы модель помещалась в 4 ГБ видеопамяти.
    let mut body = json!({
        "model": model,
        "messages": messages,
        "stream": true,
        "keep_alive": KEEP_ALIVE,
        "options": { "num_ctx": num_ctx, "num_predict": max_tokens, "temperature": 0.3, "top_p": 0.8, "top_k": 30, "repeat_penalty": 1.1 }
    });
    // Модели с «размышлениями» (qwen3, deepseek-r1) иначе долго думают перед ответом.
    let m = model.to_lowercase();
    if m.starts_with("qwen3") || m.contains("deepseek-r1") {
        body["think"] = json!(false);
    }
    let resp = c.post(url(host, "api/chat")).json(&body).send().await.map_err(conn_err)?;
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let text = error_text(resp).await;
        return Err(if code == 404 {
            AiErr::new("model_missing", format!("Модель «{model}» не найдена в Ollama. Скачайте её в настройках."))
        } else if text.to_lowercase().contains("memory") {
            AiErr::new("api", format!("Не хватает памяти для модели: {text}. Выберите модель поменьше."))
        } else if text.is_empty() {
            AiErr::new("api", format!("Ошибка Ollama ({code})"))
        } else {
            AiErr::new("api", format!("Ошибка Ollama ({code}): {text}"))
        });
    }
    // Первая загрузка модели в видеопамять может занять долго — таймаут простоя 3 минуты.
    read_ndjson(resp, Duration::from_secs(180), |v| {
        if let Some(e) = v.get("error").and_then(Value::as_str) {
            return Err(AiErr::new("api", e.to_string()));
        }
        if let Some(t) = v.pointer("/message/content").and_then(Value::as_str) {
            if !t.is_empty() {
                on_delta(t);
            }
        }
        let done = v.get("done").and_then(Value::as_bool).unwrap_or(false);
        if done {
            record_stats(&v);
        }
        Ok(done)
    })
    .await
}

/// Удаление установленной модели из Ollama.
pub async fn delete_model(host: &str, name: &str) -> Result<(), AiErr> {
    let c = client(5)?;
    let r = c
        .delete(url(host, "api/delete"))
        .json(&json!({ "model": name, "name": name }))
        .send()
        .await
        .map_err(conn_err)?;
    let code = r.status().as_u16();
    if r.status().is_success() {
        return Ok(());
    }
    if code == 404 {
        return Err(AiErr::new("model_missing", format!("Модель «{name}» уже удалена")));
    }
    let text = error_text(r).await;
    Err(AiErr::new("api", if text.is_empty() { format!("Ошибка Ollama ({code})") } else { text }))
}

/// Скачивание модели по явной команде пользователя.
pub async fn pull<F: FnMut(PullProgress)>(
    host: &str,
    name: &str,
    cancel: &Notify,
    mut on: F,
) -> Result<Outcome, AiErr> {
    tokio::select! {
        biased;
        _ = cancel.notified() => Ok(Outcome::Cancelled),
        r = pull_inner(host, name, &mut on) => r,
    }
}

async fn pull_inner<F: FnMut(PullProgress)>(host: &str, name: &str, on: &mut F) -> Result<Outcome, AiErr> {
    let c = client(5)?;
    let resp = c
        .post(url(host, "api/pull"))
        .json(&json!({ "name": name, "stream": true }))
        .send()
        .await
        .map_err(conn_err)?;
    if !resp.status().is_success() {
        let text = error_text(resp).await;
        return Err(AiErr::new("api", if text.is_empty() { "Не удалось скачать модель".to_string() } else { text }));
    }
    read_ndjson(resp, Duration::from_secs(300), |v| {
        if let Some(e) = v.get("error").and_then(Value::as_str) {
            return Err(AiErr::new("api", e.to_string()));
        }
        let status = v.get("status").and_then(Value::as_str).unwrap_or("").to_string();
        let done = status == "success";
        on(PullProgress {
            name: name.to_string(),
            status,
            total: v.get("total").and_then(Value::as_u64).unwrap_or(0),
            completed: v.get("completed").and_then(Value::as_u64).unwrap_or(0),
        });
        Ok(done)
    })
    .await
}
