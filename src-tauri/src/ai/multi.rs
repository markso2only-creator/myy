//! Multi-AI: один запрос — несколько моделей, ответы приходят параллельными потоками.
//! Локальные модели выполняются по очереди (не грузим несколько в видеопамять сразу),
//! облачные — одновременно. История чатов не затрагивается.
use serde::Serialize;
use serde_json::json;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Notify;

use super::config::{self, AiSettings};
use super::ollama::{self, Outcome};
use super::{providers, router, NUM_CTX};
use crate::storage::history::History;

const SYSTEM: &str = "Отвечай на языке пользователя. Если он пишет по-русски, весь ответ только по-русски кириллицей, не смешивай языки. Отвечай по существу и кратко.";

#[derive(Default)]
pub struct MultiCtl(Mutex<Vec<Arc<Notify>>>);

#[derive(Serialize, Clone)]
struct MultiChunk {
    run: u64,
    model: String,
    delta: String,
}

#[derive(Serialize, Clone)]
struct MultiDone {
    run: u64,
    model: String,
    ms: i64,
    chars: usize,
    error: Option<String>,
    cancelled: bool,
}

async fn run_one(app: AppHandle, run: u64, cfg: AiSettings, prompt: String, cancel: Arc<Notify>) {
    let model = providers::display_name(&cfg.model);
    let messages = vec![json!({"role": "system", "content": SYSTEM}), json!({"role": "user", "content": prompt})];
    let started = Instant::now();
    let mut chars = 0usize;
    let (a, m2) = (app.clone(), model.clone());
    let res = providers::chat(&cfg, messages, NUM_CTX, 450, &cancel, |d| {
        chars += d.chars().count();
        let _ = a.emit("multi-chunk", MultiChunk { run, model: m2.clone(), delta: d.to_string() });
    })
    .await;
    let (error, cancelled) = match res {
        Ok(Outcome::Done) => (None, false),
        Ok(Outcome::Cancelled) => (None, true),
        Err(e) => (Some(e.msg), false),
    };
    let _ = app.emit(
        "multi-done",
        MultiDone { run, model, ms: started.elapsed().as_millis() as i64, chars, error, cancelled },
    );
}

#[tauri::command]
pub async fn multi_ask(app: AppHandle, prompt: String, models: Vec<String>, run: u64) -> Result<(), String> {
    let prompt = prompt.trim().to_string();
    if prompt.is_empty() {
        return Err("Пустой запрос".into());
    }
    if models.is_empty() || models.len() > 4 {
        return Err("Выберите от 1 до 4 моделей".into());
    }
    let mut local: Vec<(AiSettings, Arc<Notify>)> = Vec::new();
    let mut cloud: Vec<(AiSettings, Arc<Notify>)> = Vec::new();
    let mut all: Vec<Arc<Notify>> = Vec::new();
    {
        let h = app.state::<History>();
        let base = config::load(&h);
        let cloud_ok = router::load(&h).cloud_allowed;
        for m in models {
            let remote = providers::resolve(&h, &m);
            if m.starts_with(providers::PREFIX) && remote.is_none() {
                let _ = app.emit(
                    "multi-done",
                    MultiDone { run, model: providers::display_name(&m), ms: 0, chars: 0, error: Some("Провайдер не найден".into()), cancelled: false },
                );
                continue;
            }
            let cfg = AiSettings { host: base.host.clone(), model: m, system_prompt: String::new(), remote };
            if router::cfg_is_cloud(&cfg) && (!cloud_ok || crate::net::is_offline()) {
                let _ = app.emit(
                    "multi-done",
                    MultiDone { run, model: providers::display_name(&cfg.model), ms: 0, chars: 0, error: Some("Облачные запросы отключены в настройках приватности (раздел «Роутер»)".into()), cancelled: false },
                );
                continue;
            }
            let n = Arc::new(Notify::new());
            all.push(n.clone());
            if cfg.remote.is_some() { cloud.push((cfg, n)) } else { local.push((cfg, n)) }
        }
    }
    *app.state::<MultiCtl>().0.lock().unwrap() = all;

    let (a1, p1) = (app.clone(), prompt.clone());
    let local_fut = async move {
        for (cfg, n) in local {
            run_one(a1.clone(), run, cfg, p1.clone(), n).await;
        }
    };
    let cloud_futs = cloud.into_iter().map(|(cfg, n)| run_one(app.clone(), run, cfg, prompt.clone(), n));
    tokio::join!(local_fut, futures_util::future::join_all(cloud_futs));

    app.state::<MultiCtl>().0.lock().unwrap().clear();
    let _ = ollama::take_metrics(); // метрики параллельных запросов не относятся к статистике чата
    Ok(())
}

#[tauri::command]
pub fn multi_stop(ctl: State<'_, MultiCtl>) {
    for n in ctl.0.lock().unwrap().iter() {
        n.notify_one();
    }
}
