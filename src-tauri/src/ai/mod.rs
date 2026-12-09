//! Локальная нейросеть через Ollama (без облака, без API-ключей).
//! Если включён поиск в интернете, найденные материалы добавляются в запрос к модели.

pub mod agent;
pub mod caps;
pub mod config;
pub mod memory;
pub mod ollama;
pub mod planner;
pub mod multi;
pub mod providers;
pub mod router;
pub mod vision;
pub mod vision_core;
mod web;

use serde::Serialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Notify;

use crate::floating_widget;
use crate::stats;
use crate::storage;
use crate::storage::history::{History, Message};

/// Сколько последних сообщений/символов диалога уходит модели (малые модели — короткий контекст).
const CONTEXT_LIMIT: usize = 10;
const CONTEXT_CHARS: usize = 3_000;
const WEB_LIMIT: usize = 4;
const WEB_CHARS: usize = 2_000;
pub const NUM_CTX: u32 = 3072; // меньше контекст → меньше видеопамяти и быстрее обработка
const NUM_CTX_WEB: u32 = NUM_CTX; // тот же размер: иначе Ollama перезагружает модель при каждом переключении

#[derive(Default)]
pub struct Generation(Mutex<Option<Arc<Notify>>>);

#[derive(Serialize)]
pub struct SendOutcome {
    user: Message,
    assistant: Option<Message>,
    error: Option<String>,
    error_kind: Option<String>,
}

#[derive(Serialize, Clone)]
struct Chunk {
    conversation_id: i64,
    delta: String,
}

#[derive(Serialize, Clone)]
struct StatusMsg {
    conversation_id: i64,
    text: String,
}

fn build_messages(system: &str, all: &[Message], limit: usize, max_chars: usize) -> Vec<Value> {
    let mut total = 0usize;
    let mut picked: Vec<&Message> = Vec::new();
    for m in all.iter().rev().take(limit) {
        total += m.content.chars().count();
        if total > max_chars && !picked.is_empty() {
            break;
        }
        picked.push(m);
    }
    picked.reverse();
    let mut out = Vec::new();
    if !system.trim().is_empty() {
        out.push(json!({ "role": "system", "content": system }));
    }
    for m in picked {
        out.push(json!({ "role": m.role, "content": m.content }));
    }
    out
}



/// Ответ без модели (команды памяти): сохраняется в историю как обычный ответ.
fn local_reply(app: &AppHandle, user: Message, cid: i64, text: &str) -> Result<SendOutcome, String> {
    let assistant = app.state::<History>().add(cid, "assistant", text).map_err(|e| e.to_string())?;
    Ok(SendOutcome { user, assistant: Some(assistant), error: None, error_kind: None })
}

fn fail(app: &AppHandle, user: Message, msg: &str, kind: &str) -> Result<SendOutcome, String> {
    floating_widget::flash_error(app);
    Ok(SendOutcome { user, assistant: None, error: Some(msg.into()), error_kind: Some(kind.into()) })
}

#[tauri::command]
pub fn stop_generation(g: State<'_, Generation>) {
    if let Some(n) = g.0.lock().unwrap().take() {
        n.notify_one();
    }
}

#[tauri::command]
pub async fn send_message(
    app: AppHandle,
    conversation_id: i64,
    text: String,
    images: Option<Vec<vision::ImageIn>>,
    image_mode: Option<String>,
    cloud_consent: Option<bool>,
) -> Result<SendOutcome, String> {
    let mut text = text.trim().to_string();
    // Vision: проверяем вложения до записи в историю (формат, размер, количество).
    let imgs = vision::prepare(images.unwrap_or_default())?;
    let has_img = !imgs.is_empty();
    let ocr_mode = has_img && image_mode.as_deref() == Some("ocr");
    if text.is_empty() && has_img {
        text = "Опиши это изображение и перепиши весь текст на нём.".to_string();
    }
    if text.is_empty() {
        return Err("Пустое сообщение".into());
    }

    let (user, cfg, all, web_mode) = {
        let h = app.state::<History>();
        let user = h.add(conversation_id, "user", &text).map_err(|e| e.to_string())?;
        for im in &imgs {
            vision::store(&h, user.id, im)?;
        }
        let all = h.messages_tail(conversation_id, 40).map_err(|e| e.to_string())?;
        let mode = config::web_mode(&h);
        (user, config::load(&h), all, mode)
    };

    // Сообщения с изображениями идут в модель напрямую: без команд памяти, планировщика и поиска.
    let decision = if has_img {
        agent::Decision { intent: agent::Intent::Chat, smalltalk: false, search_web: false, auto_web: false, use_memory: false, recall: false, research: false, queries: Vec::new() }
    } else {
        agent::decide(&text, &web_mode)
    };

    // Команды памяти выполняются локально: мгновенно, без обращения к модели.
    match &decision.intent {
        agent::Intent::Remember(fact) => {
            let reply = {
                let h = app.state::<History>();
                match h.with_conn(|c| memory::add(c, fact)) {
                    Ok((m, true)) => format!("Обновил запись в памяти: «{}».", m.text),
                    Ok((m, false)) => format!("Запомнил: «{}».", m.text),
                    Err(e) => format!("Не удалось сохранить в память: {e}"),
                }
            };
            return local_reply(&app, user, conversation_id, &reply);
        }
        agent::Intent::Forget(query) => {
            let reply = {
                let h = app.state::<History>();
                let found = h.with_conn(|c| memory::best_match(c, query)).ok().flatten();
                match found {
                    Some(m) => {
                        let _ = h.with_conn(|c| memory::delete(c, m.id));
                        format!("Удалил из памяти: «{}».", m.text)
                    }
                    None => format!("В памяти нет ничего похожего на «{query}»."),
                }
            };
            return local_reply(&app, user, conversation_id, &reply);
        }
        agent::Intent::Task(_) | agent::Intent::Chat => {}
    }

    if cfg.model.trim().is_empty() {
        return fail(&app, user, "Не выбрана локальная модель. Откройте настройки и выберите или скачайте модель.", "no_model");
    }

    // Smart Router: режим, приватность облака, резервная модель.
    let route = if has_img {
        Ok(router::Route { cfg, reason: None, fallback: None })
    } else {
        router::route(
            &app.state::<History>(),
            cfg,
            &text,
            decision.research,
            matches!(decision.intent, agent::Intent::Task(_)),
        )
    };
    let route = match route {
        Ok(r) => r,
        Err(msg) => return fail(&app, user, &msg, "cloud_blocked"),
    };
    let router::Route { mut cfg, mut reason, fallback } = route;
    // Vision: подбираем модель, умеющую смотреть на изображения; в облако — только с согласием.
    let mut vision_on = false;
    let mut ocr_text = String::new();
    if has_img && ocr_mode {
        let lang = "auto";
        for (i, im) in imgs.iter().enumerate() {
            match vision::ocr_bytes(&app, &im.bytes, im.mime, lang).await {
                Ok(t) if !t.trim().is_empty() => ocr_text.push_str(&format!("\n\n[Текст, распознанный на изображении {} «{}»]\n{}", i + 1, im.name, t)),
                Ok(_) => ocr_text.push_str(&format!("\n\n[На изображении {} «{}» текст не найден]", i + 1, im.name)),
                Err(e) => return fail(&app, user, &e, "api"),
            }
        }
    } else if has_img {
        match vision::select(&app.state::<History>(), cfg.clone()).await {
            Ok(t) => {
                if t.needs_consent && cloud_consent != Some(true) {
                    return fail(&app, user, &format!("{} Подтвердите отправку изображения в облако.", t.reason.unwrap_or_default()), "cloud_image_consent");
                }
                cfg = t.cfg;
                if t.reason.is_some() {
                    reason = t.reason;
                }
                vision_on = true;
            }
            Err(e) => return fail(&app, user, &e.msg, e.kind),
        }
    }
    let cloud = router::cfg_is_cloud(&cfg);
    {
        let info = router::RouterInfo { conversation_id, model: providers::display_name(&cfg.model), cloud, reason: reason.clone() };
        router::remember(&info);
        let _ = app.emit("router-info", info);
    }
    if let Some(r) = &reason {
        let _ = app.emit("ai-status", StatusMsg { conversation_id, text: r.clone() });
    }
    // Память PRISM уходит облачной модели только с отдельного разрешения.
    let memory_ok = !cloud || router::load(&app.state::<History>()).cloud_memory;

    // Релевантные воспоминания (и, если пользователь ссылается на прошлое, фрагменты старых чатов).
    let (memories, old_chats) = if decision.use_memory && memory_ok {
        let h = app.state::<History>();
        h.with_conn(|c| {
            let m = memory::search(c, &text, 3).unwrap_or_default();
            let o = if decision.recall {
                memory::search_old_messages(c, &text, conversation_id, 3).unwrap_or_default()
            } else {
                Vec::new()
            };
            (m, o)
        })
    } else {
        (Vec::new(), Vec::new())
    };

    // Сложная задача: планировщик работает в фоне, интерфейс показывает этапы.
    if let agent::Intent::Task(goal) = &decision.intent {
        let reply = match planner::start(&app, conversation_id, goal.clone(), cfg.clone()) {
            Ok(()) => "Принял задачу. Составляю план и выполняю по этапам; текущий этап и кнопки паузы и отмены показаны над полем ввода. Готовый результат появится в этом чате.".to_string(),
            Err(msg) => msg,
        };
        return local_reply(&app, user, conversation_id, &reply);
    }

    let cancel = Arc::new(Notify::new());
    *app.state::<Generation>().0.lock().unwrap() = Some(cancel.clone());
    floating_widget::emit_state(&app, "thinking");

    // Кнопка поиска принудительно включает его для каждого запроса.
    // Если кнопка выключена, автоматически ищем только изменчивую информацию.
    // Решение о поиске принимает Agent Core (auto — только изменчивое; on — всегда, кроме болтовни; off — никогда).
    let auto_web = decision.auto_web;
    let search_web = decision.search_web;
    let mut sources: Vec<web::Source> = Vec::new();
    let mut notice = String::new();
    if search_web {
        let a = app.clone();
        let status = move |t: &str| {
            let label = if auto_web { format!("Автопоиск: {t}") } else { t.to_string() };
            let _ = a.emit("ai-status", StatusMsg { conversation_id, text: label });
        };
        let max_sources = if decision.research { web::RESEARCH_SOURCES } else { web::DEFAULT_SOURCES };
        let gathered = tokio::select! {
            biased;
            _ = cancel.notified() => None,
            r = web::gather(&decision.queries, max_sources, &text, status) => Some(r),
        };
        match gathered {
            None => {
                app.state::<Generation>().0.lock().unwrap().take();
                floating_widget::emit_state(&app, "idle");
                return Ok(SendOutcome { user, assistant: None, error: None, error_kind: None });
            }
            Some(Ok(s)) => sources = s,
            Some(Err(e)) => {
                notice = format!("_Не удалось получить данные из интернета ({e}), отвечаю по знаниям модели._\n\n");
            }
        }
    }

    let (limit, chars, num_ctx) = if sources.is_empty() {
        (CONTEXT_LIMIT, CONTEXT_CHARS, NUM_CTX)
    } else {
        (WEB_LIMIT, WEB_CHARS, NUM_CTX_WEB)
    };
    let deep = decision.research && !sources.is_empty();
    let language_policy = if deep {
        "Отвечай на языке пользователя. Если он пишет по-русски, весь ответ только по-русски кириллицей: никаких английских слов, вставок и обрывков (кроме названий, терминов и кода). Не смешивай языки в одном предложении. Это исследование: дай связный ответ до 8 предложений, отдели подтверждённое несколькими источниками от данных одного источника и от предположений. Не выдумывай факты."
    } else {
        "Отвечай на языке пользователя. Если он пишет по-русски, весь ответ только по-русски кириллицей: никаких английских слов, вставок и обрывков (кроме названий, терминов и кода). Не смешивай языки в одном предложении. Отвечай кратко: 2–5 предложений, без вступлений и повторов; подробно — только если просят. Не выдумывай факты."
    };
    let system = if cfg.system_prompt.trim().is_empty() {
        language_policy.to_string()
    } else {
        format!("{}\n\n{}", cfg.system_prompt, language_policy)
    };
    let mut messages = build_messages(&system, &all, limit, chars);
    if has_img {
        if let Some(sys0) = messages.first_mut().filter(|m| m["role"] == "system") {
            let t = sys0["content"].as_str().unwrap_or("").to_string();
            sys0["content"] = json!(format!("{t}{}", vision::VISION_HINT));
        }
        if vision_on {
            vision::attach(&mut messages, &imgs, &text, cfg.remote.is_some());
        } else if ocr_mode {
            // Текстовая модель получает вопрос и распознанный текст (изображение остаётся только в чате).
            if let Some(last) = messages.iter_mut().rev().find(|m| m["role"] == "user") {
                last["content"] = json!(format!("{text}{ocr_text}"));
            }
        }
    }
    if let Some(block) = memory::context_block(&memories, &old_chats) {
        let pos = if messages.first().map(|m| m["role"] == "system").unwrap_or(false) { 1 } else { 0 };
        messages.insert(pos, json!({ "role": "system", "content": block }));
    }
    if !sources.is_empty() {
        let pos = if messages.first().map(|m| m["role"] == "system").unwrap_or(false) { 1 } else { 0 };
        messages.insert(pos, json!({ "role": "system", "content": web::context_message(&sources) }));
    }

    let mut full = String::new();
    if !notice.is_empty() {
        full.push_str(&notice);
        let _ = app.emit("ai-chunk", Chunk { conversation_id, delta: notice.clone() });
    }
    let mut first = true;
    let app2 = app.clone();
    let max_tokens = if has_img { 900 } else if deep { 700 } else { 450 };
    let num_ctx = if vision_on || ocr_mode { 4096 } else { num_ctx };
    // AtomicBool (а не Cell): замыкание живёт через .await, а &Cell не Send.
    let got = std::sync::atomic::AtomicBool::new(false);
    let mut on = |d: &str| {
        got.store(true, std::sync::atomic::Ordering::Relaxed);
        if first {
            first = false;
            floating_widget::emit_state(&app2, "speaking");
        }
        full.push_str(d);
        let _ = app2.emit("ai-chunk", Chunk { conversation_id, delta: d.to_string() });
    };
    let mut cfg = cfg;
    let mut res = providers::chat(&cfg, messages.clone(), num_ctx, max_tokens, &cancel, &mut on).await;
    // Основная модель недоступна и ничего не ответила — пробуем резервную.
    let failed = match &res {
        Err(e) => Some(e.msg.chars().take(80).collect::<String>()),
        _ => None,
    };
    if let (Some(err), Some(fb), false) = (failed, fallback, got.load(std::sync::atomic::Ordering::Relaxed)) {
        let why = format!("Резерв: «{}» недоступна ({}), отвечает «{}»", providers::display_name(&cfg.model), err, providers::display_name(&fb.model));
        let info = router::RouterInfo { conversation_id, model: providers::display_name(&fb.model), cloud: router::cfg_is_cloud(&fb), reason: Some(why.clone()) };
        router::remember(&info);
        let _ = app.emit("router-info", info);
        let _ = app.emit("ai-status", StatusMsg { conversation_id, text: why });
        cfg = fb;
        res = providers::chat(&cfg, messages, num_ctx, max_tokens, &cancel, &mut on).await;
    }

    app.state::<Generation>().0.lock().unwrap().take();
    storage::log(&app, &format!("ответ: модель {}, {}", cfg.model, ollama::take_stats()));
    let metrics = ollama::take_metrics();
    if matches!(res, Ok(ollama::Outcome::Done)) {
        if let Some((total_ms, prompt_tokens, gen_tokens, eval_ms)) = metrics {
            stats::record(&app, &providers::display_name(&cfg.model), &stats::Sample { total_ms, prompt_tokens, gen_tokens, eval_ms });
        }
    }

    // Список источников — после полного ответа (не при остановке и не при ошибке).
    if matches!(res, Ok(ollama::Outcome::Done)) && !sources.is_empty() && !full.trim().is_empty() {
        let f = web::footer(&sources);
        full.push_str(&f);
        let _ = app.emit("ai-chunk", Chunk { conversation_id, delta: f });
    }

    // Сохраняем всё, что успело прийти (в том числе при остановке или ошибке посреди ответа).
    let assistant = if full.trim().is_empty() {
        None
    } else {
        Some(
            app.state::<History>()
                .add(conversation_id, "assistant", &full)
                .map_err(|e| e.to_string())?,
        )
    };

    match res {
        Err(e) => {
            floating_widget::flash_error(&app);
            Ok(SendOutcome { user, assistant, error: Some(e.msg), error_kind: Some(e.kind.into()) })
        }
        Ok(o) => {
            if assistant.is_none() && matches!(o, ollama::Outcome::Done) {
                return fail(&app, user, "Модель вернула пустой ответ. Попробуйте ещё раз.", "api");
            }
            floating_widget::emit_state(&app, "idle");
            Ok(SendOutcome { user, assistant, error: None, error_kind: None })
        }
    }
}

/// Прогрев выбранной модели (вызывается при старте и после смены модели).
#[tauri::command]
pub async fn warmup_model(app: AppHandle) -> Result<(), String> {
    let id = crate::perf::next_warmup();
    let cfg = {
        let h = app.state::<History>();
        config::load(&h)
    };
    if cfg.model.trim().is_empty() || cfg.remote.is_some() {
        return Ok(()); // облачной модели прогрев не нужен
    }
    // Ollama при автозапуске Windows поднимается позже PRISM: ждём её до ~90 с,
    // иначе первый ответ платит за холодную загрузку модели (десятки секунд).
    let mut up = false;
    for _ in 0..30 {
        if !crate::perf::is_latest_warmup(id) {
            return Ok(()); // модель уже сменили
        }
        if ollama::version(&cfg.host).await.is_some() {
            up = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
    }
    if !up || !crate::perf::is_latest_warmup(id) {
        return Ok(());
    }
    ollama::preload(&cfg.host, &cfg.model, NUM_CTX).await;
    storage::log(&app, &format!("warmup: модель {} загружена", cfg.model));
    Ok(())
}

/// Палитра по описанию от локальной модели. Ответ проверяет интерфейс (themeGen.ts).
#[tauri::command]
pub async fn theme_ai(app: AppHandle, description: String) -> Result<String, String> {
    let cfg = {
        let h = app.state::<History>();
        config::load(&h)
    };
    if cfg.model.trim().is_empty() || cfg.remote.is_some() {
        return Err("Нужна локальная модель Ollama. Выберите её или создайте тему без ИИ.".into());
    }
    let system = "Подбери палитру интерфейса. Ответь только JSON: {\"name\":строка,\"h\":0-360,\"h2\":0-360,\"sat\":10-95,\"bgSat\":5-55,\"light\":bool,\"mono\":bool}";
    let user: String = description.chars().take(500).collect();
    let messages = vec![
        serde_json::json!({ "role": "system", "content": system }),
        serde_json::json!({ "role": "user", "content": user }),
    ];
    let cancel = tokio::sync::Notify::new();
    let mut out = String::new();
    let run = ollama::stream_chat(&cfg.host, &cfg.model, messages, NUM_CTX, 200, &cancel, |d| out.push_str(d));
    tokio::time::timeout(std::time::Duration::from_secs(90), run)
        .await
        .map_err(|_| "Модель не ответила за 90 секунд".to_string())?
        .map_err(|_| "Ollama не ответила. Проверьте, что она запущена.".to_string())?;
    Ok(out)
}
