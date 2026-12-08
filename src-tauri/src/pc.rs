//! Кастомизация Windows: применение настроек с резервной копией и откатом.
//! Запись идёт только в HKCU через `reg.exe` с фиксированными аргументами (без оболочки и без скриптов),
//! только для настроек из каталога `pc_core::DEFS`. Перед любым изменением снимается снимок прежних
//! значений; при ошибке посреди применения прежнее состояние восстанавливается автоматически.
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::pc_core::{self as core, ChangeView, Entry, Kind, Target, Val};
use crate::storage::history::History;

#[derive(Deserialize, Clone)]
pub struct Desired {
    pub id: String,
    pub value: Option<u32>,
    pub text: Option<String>,
}

#[derive(Serialize)]
pub struct ChoiceView {
    pub value: u32,
    pub label: String,
}

#[derive(Serialize)]
pub struct SettingView {
    pub id: String,
    pub group: String,
    pub label: String,
    pub note: String,
    pub kind: String, // choice | color | image
    pub choices: Vec<ChoiceView>,
    pub supported: bool,
    pub reason: Option<String>,
    pub current_value: Option<u32>,
    pub current_text: Option<String>,
    pub has_default: bool,
}

#[derive(Serialize)]
pub struct PcInfo {
    pub windows: String,
    pub build: u32,
    pub supported: bool,
    pub settings: Vec<SettingView>,
}

#[derive(Serialize)]
pub struct ApplyResult {
    pub backup_id: i64,
    pub changes: Vec<ChangeView>,
    pub explorer_hint: bool,
}

#[derive(Serialize)]
pub struct BackupView {
    pub id: i64,
    pub ts: i64,
    pub label: String,
    pub count: usize,
    pub restored: bool,
}

// ---------- реестр ----------
#[cfg(windows)]
pub(crate) fn reg(args: &[&str]) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("reg")
        .args(args)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .output()
        .map_err(|e| format!("Не удалось запустить reg.exe: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[cfg(not(windows))]
pub(crate) fn reg(_: &[&str]) -> Result<String, String> {
    Err("Кастомизация доступна только в Windows".into())
}

fn hkcu(key: &str) -> String {
    format!(r"HKCU\{key}")
}

fn read(key: &str, name: &str) -> Option<Val> {
    reg(&["query", &hkcu(key), "/v", name]).ok().and_then(|o| core::parse_reg_query(&o, name))
}

fn write(key: &str, name: &str, v: &Val) -> Result<(), String> {
    let k = hkcu(key);
    let r = match v {
        Val::Dword(n) => reg(&["add", &k, "/v", name, "/t", "REG_DWORD", "/d", &n.to_string(), "/f"]),
        Val::Str(s) => reg(&["add", &k, "/v", name, "/t", "REG_SZ", "/d", s, "/f"]),
    };
    r.map(|_| ())
}

fn delete(key: &str, name: &str) -> Result<(), String> {
    reg(&["delete", &hkcu(key), "/v", name, "/f"]).map(|_| ())
}

fn build() -> u32 {
    reg(&["query", r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion", "/v", "CurrentBuild"])
        .ok()
        .and_then(|o| core::parse_build(&o))
        .unwrap_or(0)
}

/// Сообщает системе об изменении настроек, чтобы Проводник и приложения обновили оформление.
fn refresh(touched_desktop: bool) {
    #[cfg(windows)]
    {
        use windows::core::w;
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE};
        unsafe {
            let _ = SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, WPARAM(0), LPARAM(w!("ImmersiveColorSet").as_ptr() as isize), SMTO_ABORTIFHUNG, 300, None);
        }
        if touched_desktop {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new("rundll32.exe")
                .args(["user32.dll,UpdatePerUserSystemParameters", "1", "True"])
                .creation_flags(0x0800_0000)
                .status();
        }
    }
    #[cfg(not(windows))]
    let _ = touched_desktop;
}

// ---------- резервные копии (SQLite, таблица pc_backups) ----------
const DDL: &str = "CREATE TABLE IF NOT EXISTS pc_backups(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, label TEXT NOT NULL,
  entries TEXT NOT NULL, restored INTEGER NOT NULL DEFAULT 0);";

fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn save_backup(h: &History, label: &str, entries: &[Entry]) -> Result<i64, String> {
    let json = serde_json::to_string(entries).map_err(|e| e.to_string())?;
    h.with_conn(|c| {
        c.execute_batch(DDL).map_err(|e| e.to_string())?;
        c.execute("INSERT INTO pc_backups(ts, label, entries) VALUES(?1, ?2, ?3)", rusqlite::params![now(), label, json]).map_err(|e| e.to_string())?;
        Ok(c.last_insert_rowid())
    })
}

fn load_backup(h: &History, id: Option<i64>) -> Result<(i64, String, Vec<Entry>), String> {
    h.with_conn(|c| {
        c.execute_batch(DDL).map_err(|e| e.to_string())?;
        let (sql, p): (&str, Vec<i64>) = match id {
            Some(i) => ("SELECT id, label, entries FROM pc_backups WHERE id = ?1", vec![i]),
            None => ("SELECT id, label, entries FROM pc_backups WHERE restored = 0 ORDER BY id DESC LIMIT 1", vec![]),
        };
        let row = c
            .query_row(sql, rusqlite::params_from_iter(p.iter()), |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
            .map_err(|_| "Резервная копия не найдена".to_string())?;
        let entries: Vec<Entry> = serde_json::from_str(&row.2).map_err(|_| "Резервная копия повреждена".to_string())?;
        Ok((row.0, row.1, entries))
    })
}

fn mark_restored(h: &History, id: i64) {
    h.with_conn(|c| {
        let _ = c.execute("UPDATE pc_backups SET restored = 1 WHERE id = ?1", rusqlite::params![id]);
    });
}

// ---------- ядро применения ----------
fn restore_entries(entries: &[Entry]) -> Result<(), String> {
    let mut first_err = None;
    for e in entries {
        let r = match &e.val {
            Some(v) => write(&e.key, &e.name, v),
            None => {
                if read(&e.key, &e.name).is_some() { delete(&e.key, &e.name) } else { Ok(()) }
            }
        };
        if let Err(er) = r {
            first_err.get_or_insert(er);
        }
    }
    match first_err {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

struct Planned {
    label: &'static str,
    id: &'static str,
    explorer: bool,
    desktop: bool,
    kind: Kind,
    def: &'static core::Def,
    targets: Vec<Target>,
}

fn plan_all(desired: &[Desired], b: u32) -> Result<Vec<Planned>, String> {
    if desired.is_empty() {
        return Err("Не выбрано ни одной настройки".into());
    }
    let mut out = Vec::new();
    for d in desired {
        let (def, targets) = core::plan(&d.id, d.value, d.text.as_deref(), b)?;
        out.push(Planned { label: def.label, id: def.id, explorer: def.explorer, desktop: def.kind == Kind::Image, kind: def.kind, def, targets });
    }
    Ok(out)
}

/// Отличия от текущего состояния: (снимок прежнего значения, новое значение) по каждому изменяемому месту.
fn diff(planned: &[Planned]) -> (Vec<(Entry, Val)>, Vec<ChangeView>) {
    let mut writes = Vec::new();
    let mut views = Vec::new();
    for p in planned {
        let mut changed = false;
        for (k, n, v) in &p.targets {
            let cur = read(k, n);
            if cur.as_ref() != Some(v) {
                writes.push((Entry { key: k.clone(), name: n.clone(), val: cur.clone() }, v.clone()));
                changed = true;
                if n == p.def.name && k == p.def.key {
                    views.push(ChangeView { id: p.id.into(), label: p.label.into(), from: core::show(p.def, &cur), to: core::show(p.def, &Some(v.clone())) });
                }
            }
        }
        if changed && !views.iter().any(|v| v.id == p.id) {
            // изменились только связанные значения — показываем итог
            let (_, _, v) = &p.targets[0];
            views.push(ChangeView { id: p.id.into(), label: p.label.into(), from: "—".into(), to: core::show(p.def, &Some(v.clone())) });
        }
    }
    (writes, views)
}

fn do_preview(desired: Vec<Desired>) -> Result<Vec<ChangeView>, String> {
    let planned = plan_all(&desired, build())?;
    Ok(diff(&planned).1)
}

fn do_apply(h: &History, desired: Vec<Desired>, label: &str) -> Result<ApplyResult, String> {
    let planned = plan_all(&desired, build())?;
    let (writes, views) = diff(&planned);
    if writes.is_empty() {
        return Err("Эти настройки уже применены: изменений нет".into());
    }
    let snapshot: Vec<Entry> = writes.iter().map(|(e, _)| e.clone()).collect();
    let backup_id = save_backup(h, label, &snapshot)?;
    for (e, v) in &writes {
        if let Err(er) = write(&e.key, &e.name, v) {
            let _ = restore_entries(&snapshot); // автоматический откат
            refresh(true);
            mark_restored(h, backup_id);
            return Err(format!("Не удалось применить «{}»: {er}. Прежние настройки восстановлены.", e.name));
        }
    }
    let desktop = planned.iter().any(|p| p.desktop) || writes.iter().any(|(e, _)| e.key.starts_with(r"Control Panel\Desktop"));
    refresh(desktop);
    Ok(ApplyResult { backup_id, changes: views, explorer_hint: planned.iter().any(|p| p.explorer) })
}

fn do_restore(h: &History, id: Option<i64>) -> Result<(String, usize), String> {
    let (bid, label, entries) = load_backup(h, id)?;
    restore_entries(&entries)?;
    refresh(entries.iter().any(|e| e.key.starts_with(r"Control Panel\Desktop")));
    mark_restored(h, bid);
    Ok((label, entries.len()))
}

// ---------- команды ----------
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn pc_info() -> Result<PcInfo, String> {
    blocking(|| {
        let b = build();
        let settings = core::DEFS
            .iter()
            .map(|d| {
                let reason = core::unsupported_reason(d, b);
                let cur = if reason.is_none() { read(d.key, d.name) } else { None };
                let (cv, ct) = match (&cur, d.kind) {
                    (Some(Val::Dword(n)), Kind::Color) => (None, Some(core::abgr_to_color(*n))),
                    (Some(Val::Dword(n)), _) => (Some(*n), None),
                    (Some(Val::Str(s)), _) => (None, Some(s.clone())),
                    (None, _) => (None, None),
                };
                SettingView {
                    id: d.id.into(),
                    group: d.group.into(),
                    label: d.label.into(),
                    note: d.note.into(),
                    kind: match d.kind { Kind::Choice => "choice", Kind::Color => "color", Kind::Image => "image" }.into(),
                    choices: d.choices.iter().map(|(v, l)| ChoiceView { value: *v, label: l.to_string() }).collect(),
                    supported: reason.is_none(),
                    reason,
                    current_value: cv,
                    current_text: ct,
                    has_default: d.default.is_some(),
                }
            })
            .collect();
        Ok(PcInfo { windows: core::windows_name(b).into(), build: b, supported: b >= core::WIN10_1607, settings })
    })
    .await
}

#[tauri::command]
pub async fn pc_preview(desired: Vec<Desired>) -> Result<Vec<ChangeView>, String> {
    blocking(move || do_preview(desired)).await
}

#[tauri::command]
pub async fn pc_apply(app: AppHandle, desired: Vec<Desired>, label: String) -> Result<ApplyResult, String> {
    let label = if label.trim().is_empty() { "Изменение оформления".to_string() } else { label.trim().chars().take(80).collect() };
    blocking(move || do_apply(&app.state::<History>(), desired, &label)).await
}

#[tauri::command]
pub fn pc_backups(h: State<'_, History>) -> Result<Vec<BackupView>, String> {
    h.with_conn(|c| {
        c.execute_batch(DDL).map_err(|e| e.to_string())?;
        let mut st = c.prepare("SELECT id, ts, label, entries, restored FROM pc_backups ORDER BY id DESC LIMIT 30").map_err(|e| e.to_string())?;
        let rows = st
            .query_map([], |r| {
                let entries: String = r.get(3)?;
                Ok(BackupView { id: r.get(0)?, ts: r.get(1)?, label: r.get(2)?, count: serde_json::from_str::<Vec<Entry>>(&entries).map(|v| v.len()).unwrap_or(0), restored: r.get::<_, i64>(4)? != 0 })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub async fn pc_restore(app: AppHandle, id: i64) -> Result<String, String> {
    blocking(move || do_restore(&app.state::<History>(), Some(id)).map(|(l, n)| format!("Восстановлено: «{l}» ({n} знач.)"))).await
}

#[tauri::command]
pub async fn pc_undo_last(app: AppHandle) -> Result<String, String> {
    blocking(move || do_restore(&app.state::<History>(), None).map(|(l, _)| format!("Отменено: «{l}»"))).await
}

/// Возвращает стандартные значения Windows для всех настроек, у которых они известны (с резервной копией).
#[tauri::command]
pub async fn pc_reset(app: AppHandle) -> Result<ApplyResult, String> {
    blocking(move || {
        let b = build();
        let desired: Vec<Desired> = core::DEFS
            .iter()
            .filter(|d| d.default.is_some() && core::unsupported_reason(d, b).is_none())
            .map(|d| Desired { id: d.id.into(), value: d.default, text: None })
            .collect();
        do_apply(&app.state::<History>(), desired, "Возврат к стандартным настройкам Windows")
    })
    .await
}

/// Перезапуск Проводника (фиксированная команда; запускается только по кнопке пользователя).
#[tauri::command]
pub async fn pc_restart_explorer() -> Result<(), String> {
    #[cfg(windows)]
    {
        blocking(|| {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new("taskkill").args(["/F", "/IM", "explorer.exe"]).creation_flags(0x0800_0000).output();
            std::process::Command::new("explorer.exe").spawn().map(|_| ()).map_err(|e| format!("Не удалось запустить Проводник: {e}"))
        })
        .await
    }
    #[cfg(not(windows))]
    Err("Доступно только в Windows".into())
}
