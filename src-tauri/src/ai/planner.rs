//! Task Planner: сложная задача разбивается на этапы, выполняется локальной моделью по очереди,
//! затем результат проверяется и собирается. Пользователь видит текущий этап и может поставить
//! задачу на паузу (сработает после текущего этапа), продолжить или отменить (немедленно).
//! За раз выполняется одна задача — чтобы не перегружать видеокарту и интерфейс.

use serde::Serialize;
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Notify;

use super::config::AiSettings;
use super::ollama;
use crate::floating_widget;
use crate::storage::history::{History, Message};

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Planning,
    Running,
    Paused,
    Verifying,
    Done,
    Cancelled,
    Failed,
}

impl TaskStatus {
    fn active(self) -> bool {
        matches!(self, TaskStatus::Planning | TaskStatus::Running | TaskStatus::Paused | TaskStatus::Verifying)
    }
}

#[derive(Serialize, Clone)]
pub struct TaskStep {
    pub title: String,
    /// pending | running | done
    pub status: &'static str,
}

#[derive(Serialize, Clone)]
pub struct TaskView {
    pub conversation_id: i64,
    pub title: String,
    pub status: TaskStatus,
    pub steps: Vec<TaskStep>,
    pub current: usize,
    pub note: String,
}

#[derive(Default)]
pub struct TaskCtl {
    paused: AtomicBool,
    cancelled: AtomicBool,
    cancel: Notify,
}

#[derive(Default)]
pub struct Planner {
    view: Mutex<Option<TaskView>>,
    ctl: Mutex<Option<Arc<TaskCtl>>>,
}

#[derive(Serialize, Clone)]
struct DonePayload {
    conversation_id: i64,
    message: Option<Message>,
}

fn cut(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn default_steps() -> Vec<String> {
    ["Уточнить цель и требования", "Подготовить основу", "Проработать детали", "Собрать результат"]
        .iter()
        .map(|s| s.to_string())
        .collect()
}

/// Разбор нумерованного списка этапов из ответа модели (до 5 этапов).
pub fn parse_plan(text: &str) -> Vec<String> {
    let mut v = Vec::new();
    for line in text.lines() {
        let l = line.trim();
        let Some(first) = l.chars().next() else { continue };
        if !(first.is_ascii_digit() || matches!(first, '-' | '*' | '•')) {
            continue;
        }
        let l = l
            .trim_start_matches(|c: char| c.is_ascii_digit() || ".)-*•: ".contains(c))
            .replace("**", "");
        let l = l.trim();
        if l.chars().count() >= 3 {
            v.push(cut(l, 90));
        }
        if v.len() >= 5 {
            break;
        }
    }
    v
}

fn update(app: &AppHandle, f: impl FnOnce(&mut TaskView)) {
    let p = app.state::<Planner>();
    let snapshot = {
        let mut g = p.view.lock().unwrap();
        g.as_mut().map(|v| {
            f(v);
            v.clone()
        })
    };
    if let Some(v) = snapshot {
        let _ = app.emit("task-update", v);
    }
}

fn ctl_of(app: &AppHandle) -> Option<Arc<TaskCtl>> {
    app.state::<Planner>().ctl.lock().unwrap().clone()
}

/// Один запрос к модели; Ok(None) — задачу отменили.
async fn ask(app: &AppHandle, cfg: &AiSettings, ctl: &TaskCtl, messages: Vec<Value>, max_tokens: u32) -> Result<Option<String>, String> {
    let mut out = String::new();
    let r = super::router::chat(app, cfg, messages, super::NUM_CTX, max_tokens, &ctl.cancel, |d| out.push_str(d)).await.res;
    match r {
        Ok(ollama::Outcome::Done) => Ok(Some(out)),
        Ok(ollama::Outcome::Cancelled) => Ok(None),
        Err(e) => Err(e.msg),
    }
}

/// Ждёт, пока задача на паузе. false — задачу отменили.
async fn wait_ready(ctl: &TaskCtl) -> bool {
    loop {
        if ctl.cancelled.load(Ordering::SeqCst) {
            return false;
        }
        if !ctl.paused.load(Ordering::SeqCst) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

async fn execute(app: &AppHandle, goal: &str, cfg: &AiSettings, ctl: &TaskCtl) -> Result<Option<String>, String> {
    // 1. План
    let plan_text = match ask(
        app,
        cfg,
        ctl,
        vec![
            json!({ "role": "system", "content": "Ты планировщик. Разбей задачу пользователя на 3–5 коротких последовательных этапов. Выведи только нумерованный список, по одному этапу в строке, без пояснений. Пиши по-русски." }),
            json!({ "role": "user", "content": goal }),
        ],
        250,
    )
    .await?
    {
        Some(t) => t,
        None => return Ok(None),
    };
    let mut titles = parse_plan(&plan_text);
    if titles.len() < 2 {
        titles = default_steps();
    }
    update(app, |v| {
        v.steps = titles.iter().map(|t| TaskStep { title: t.clone(), status: "pending" }).collect();
        v.status = TaskStatus::Running;
        v.note = String::new();
    });
    let plan_list = titles.iter().enumerate().map(|(i, t)| format!("{}. {}", i + 1, t)).collect::<Vec<_>>().join("\n");

    // 2. Этапы
    let mut results: Vec<String> = Vec::new();
    for (i, title) in titles.iter().enumerate() {
        if !wait_ready(ctl).await {
            return Ok(None);
        }
        update(app, |v| {
            v.current = i;
            v.status = TaskStatus::Running;
            v.note = String::new();
            v.steps[i].status = "running";
        });
        let start = results.len().saturating_sub(2);
        let prev = results[start..]
            .iter()
            .enumerate()
            .map(|(k, r)| format!("Результат этапа {}:\n{}", start + k + 1, cut(r, 600)))
            .collect::<Vec<_>>()
            .join("\n\n");
        let user = format!(
            "Общая задача: {goal}\n\nПлан:\n{plan_list}\n\n{prev}\n\nВыполни этап {}: {title}. Выдай только результат этого этапа.",
            i + 1
        );
        let text = match ask(
            app,
            cfg,
            ctl,
            vec![
                json!({ "role": "system", "content": "Ты выполняешь один этап большой задачи. Пиши по-русски, конкретно и по делу, только результат этапа. Если нужен код или текст — давай готовый." }),
                json!({ "role": "user", "content": user }),
            ],
            600,
        )
        .await?
        {
            Some(t) => t,
            None => return Ok(None),
        };
        results.push(text.trim().to_string());
        update(app, |v| v.steps[i].status = "done");
    }

    // 3. Проверка и сборка результата
    if !wait_ready(ctl).await {
        return Ok(None);
    }
    update(app, |v| {
        v.status = TaskStatus::Verifying;
        v.note = "Проверяю результат…".into();
    });
    let all = results
        .iter()
        .enumerate()
        .map(|(i, r)| format!("Этап {} ({}):\n{}", i + 1, titles[i], cut(r, 500)))
        .collect::<Vec<_>>()
        .join("\n\n");
    let verify = format!(
        "Общая задача: {goal}\n\nРезультаты этапов:\n{all}\n\nСоберите из этого итоговый готовый результат для пользователя. Проверьте, выполнены ли все требования задачи; если чего-то не хватает — дополните. В конце одной строкой «Проверка:» напишите, что проверено и что осталось неясным."
    );
    let fin = match ask(
        app,
        cfg,
        ctl,
        vec![
            json!({ "role": "system", "content": "Ты проверяешь и собираешь итог большой задачи. Пиши по-русски, не выдумывай то, чего нет в результатах этапов." }),
            json!({ "role": "user", "content": verify }),
        ],
        900,
    )
    .await?
    {
        Some(t) => t,
        None => return Ok(None),
    };
    Ok(Some(fin.trim().to_string()))
}

async fn run(app: AppHandle, cid: i64, goal: String, cfg: AiSettings, ctl: Arc<TaskCtl>) {
    floating_widget::emit_state(&app, "thinking");
    let title = cut(&goal, 60);
    match execute(&app, &goal, &cfg, &ctl).await {
        Ok(Some(text)) if !text.is_empty() => {
            let body = format!("**Задача выполнена: {title}**\n\n{text}");
            let msg = app.state::<History>().add(cid, "assistant", &body).ok();
            update(&app, |v| {
                v.status = TaskStatus::Done;
                v.note = String::new();
            });
            let _ = app.emit("task-done", DonePayload { conversation_id: cid, message: msg });
            floating_widget::emit_state(&app, "idle");
        }
        Ok(Some(_)) => {
            fail(&app, cid, "модель вернула пустой результат".into());
        }
        Ok(None) => {
            update(&app, |v| {
                v.status = TaskStatus::Cancelled;
                v.note = "Задача отменена".into();
            });
            floating_widget::emit_state(&app, "idle");
        }
        Err(e) => fail(&app, cid, e),
    }
}

fn fail(app: &AppHandle, cid: i64, err: String) {
    let msg = app.state::<History>().add(cid, "assistant", &format!("Не удалось выполнить задачу: {err}")).ok();
    update(app, |v| {
        v.status = TaskStatus::Failed;
        v.note = err.clone();
    });
    let _ = app.emit("task-done", DonePayload { conversation_id: cid, message: msg });
    floating_widget::flash_error(app);
}

/// Запускает задачу в фоне. Err — почему не удалось (например, уже идёт другая задача).
pub fn start(app: &AppHandle, cid: i64, goal: String, cfg: AiSettings) -> Result<(), String> {
    let p = app.state::<Planner>();
    {
        let mut v = p.view.lock().unwrap();
        if let Some(cur) = v.as_ref() {
            if cur.status.active() {
                return Err(format!("Уже выполняется задача «{}». Остановите или отмените её, затем запустите новую.", cur.title));
            }
        }
        *v = Some(TaskView {
            conversation_id: cid,
            title: cut(&goal, 60),
            status: TaskStatus::Planning,
            steps: Vec::new(),
            current: 0,
            note: "Составляю план…".into(),
        });
    }
    let ctl = Arc::new(TaskCtl::default());
    *p.ctl.lock().unwrap() = Some(ctl.clone());
    let snapshot = p.view.lock().unwrap().clone();
    if let Some(v) = snapshot {
        let _ = app.emit("task-update", v);
    }
    tauri::async_runtime::spawn(run(app.clone(), cid, goal, cfg, ctl));
    Ok(())
}

#[tauri::command]
pub fn task_status(p: State<'_, Planner>) -> Option<TaskView> {
    p.view.lock().unwrap().clone()
}

#[tauri::command]
pub fn task_pause(app: AppHandle) {
    if let Some(c) = ctl_of(&app) {
        c.paused.store(true, Ordering::SeqCst);
        update(&app, |v| {
            if v.status == TaskStatus::Running {
                v.status = TaskStatus::Paused;
                v.note = "Пауза: текущий этап будет завершён".into();
            }
        });
    }
}

#[tauri::command]
pub fn task_resume(app: AppHandle) {
    if let Some(c) = ctl_of(&app) {
        c.paused.store(false, Ordering::SeqCst);
        update(&app, |v| {
            if v.status == TaskStatus::Paused {
                v.status = TaskStatus::Running;
                v.note = String::new();
            }
        });
    }
}

#[tauri::command]
pub fn task_cancel(app: AppHandle) {
    if let Some(c) = ctl_of(&app) {
        c.cancelled.store(true, Ordering::SeqCst);
        c.paused.store(false, Ordering::SeqCst);
        c.cancel.notify_one();
    }
}

/// Убирает завершённую задачу с экрана.
#[tauri::command]
pub fn task_dismiss(p: State<'_, Planner>) {
    let mut v = p.view.lock().unwrap();
    if v.as_ref().map(|t| !t.status.active()).unwrap_or(false) {
        *v = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_numbered_and_bulleted_plans() {
        let t = "Вот план:\n1. Определить аудиторию\n2) **Сделать структуру**\n- Написать тексты\n\nГотово!";
        let p = parse_plan(t);
        assert_eq!(p, vec!["Определить аудиторию", "Сделать структуру", "Написать тексты"]);
    }

    #[test]
    fn plan_is_capped_at_five() {
        let t = (1..=9).map(|i| format!("{i}. Шаг номер {i}")).collect::<Vec<_>>().join("\n");
        assert_eq!(parse_plan(&t).len(), 5);
    }

    #[test]
    fn garbage_gives_empty_plan_and_fallback_exists() {
        assert!(parse_plan("просто текст без списка").len() < 2);
        assert!(default_steps().len() >= 2);
    }

    #[test]
    fn only_active_statuses_block_new_tasks() {
        assert!(TaskStatus::Running.active() && TaskStatus::Paused.active());
        assert!(!TaskStatus::Done.active() && !TaskStatus::Cancelled.active() && !TaskStatus::Failed.active());
    }
}
