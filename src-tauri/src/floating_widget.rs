use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Window, WindowEvent};

use crate::storage::Storage;

/// Отступ сферы от края рабочей области (логические px).
const MARGIN: f64 = 8.0;
const STATES: [&str; 5] = ["idle", "listening", "thinking", "speaking", "error"];

static STATE_GEN: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

/// Рабочая область (без панели задач) монитора, на котором лежит точка.
/// `primary = true` — основной монитор.
#[cfg(windows)]
fn work_area_at(_app: &AppHandle, x: i32, y: i32, primary: bool) -> Option<Rect> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
        MONITOR_DEFAULTTOPRIMARY,
    };
    let flag = if primary { MONITOR_DEFAULTTOPRIMARY } else { MONITOR_DEFAULTTONEAREST };
    unsafe {
        let hm = MonitorFromPoint(POINT { x, y }, flag);
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if !GetMonitorInfoW(hm, &mut mi).as_bool() {
            return None;
        }
        let r = mi.rcWork;
        Some(Rect { left: r.left, top: r.top, right: r.right, bottom: r.bottom })
    }
}

#[cfg(not(windows))]
fn work_area_at(app: &AppHandle, x: i32, y: i32, primary: bool) -> Option<Rect> {
    let mons = app.available_monitors().ok()?;
    let hit = mons.into_iter().find(|m| {
        let (p, s) = (m.position(), m.size());
        x >= p.x && x < p.x + s.width as i32 && y >= p.y && y < p.y + s.height as i32
    });
    let m = if primary { app.primary_monitor().ok()? } else { hit.or(app.primary_monitor().ok()?) }?;
    let (p, s) = (m.position(), m.size());
    Some(Rect { left: p.x, top: p.y, right: p.x + s.width as i32, bottom: p.y + s.height as i32 })
}

fn on_any_monitor(app: &AppHandle, x: i32, y: i32, w: i32, h: i32) -> bool {
    let (cx, cy) = (x + w / 2, y + h / 2);
    app.available_monitors().unwrap_or_default().iter().any(|m| {
        let (p, s) = (m.position(), m.size());
        cx >= p.x && cx < p.x + s.width as i32 && cy >= p.y && cy < p.y + s.height as i32
    })
}

fn clamp_in(r: Rect, x: i32, y: i32, w: i32, h: i32) -> (i32, i32) {
    (x.clamp(r.left, (r.right - w).max(r.left)), y.clamp(r.top, (r.bottom - h).max(r.top)))
}

/// Возвращает сферу в рабочую область её монитора (не под панель задач).
fn fit_sphere(app: &AppHandle) {
    let Some(s) = app.get_webview_window("sphere") else { return };
    let (Ok(p), Ok(sz)) = (s.outer_position(), s.outer_size()) else { return };
    let (w, h) = (sz.width as i32, sz.height as i32);
    if let Some(r) = work_area_at(app, p.x + w / 2, p.y + h / 2, false) {
        let (x, y) = clamp_in(r, p.x, p.y, w, h);
        if (x, y) != (p.x, p.y) {
            let _ = s.set_position(PhysicalPosition::new(x, y));
        }
    }
}

pub fn setup(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let sphere = app.get_webview_window("sphere").ok_or("окно sphere не найдено")?;
    let size = sphere.outer_size()?;
    let (w, h) = (size.width as i32, size.height as i32);
    let saved = app.state::<Storage>().get();

    let pos = match (saved.sphere_x, saved.sphere_y) {
        (Some(x), Some(y)) if on_any_monitor(app, x, y, w, h) => PhysicalPosition::new(x, y),
        _ => {
            let r = work_area_at(app, 0, 0, true).ok_or("не удалось получить рабочую область")?;
            let m = (MARGIN * sphere.scale_factor()?) as i32;
            PhysicalPosition::new(r.right - w - m, r.bottom - h - m)
        }
    };
    sphere.set_position(pos)?;
    sphere.set_always_on_top(true)?;
    if !saved.sphere_hidden {
        sphere.show()?;
    }
    // Размер мог измениться при смене DPI на другом мониторе.
    fit_sphere(app);
    Ok(())
}

// ---------- полное окно ----------

#[derive(Default)]
pub struct FullView(Mutex<Option<String>>);

/// Полное окно PRISM (чат, история, модели, агент, настройки). Закрытие окна не завершает приложение:
/// сфера продолжает работать. Диалог, модель и режим хранятся в общей базе и настройках, а не в окне,
/// поэтому при повторном открытии продолжается тот же диалог.
pub fn open_full_blocking(app: &AppHandle, view: &str) -> Result<(), String> {
    *app.state::<FullView>().0.lock().unwrap() = Some(view.to_string());
    if let Some(w) = app.get_webview_window("full") {
        let _ = app.emit_to("full", "full-view", view.to_string());
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    } else {
        tauri::WebviewWindowBuilder::new(app, "full", tauri::WebviewUrl::App("index.html".into()))
            .title("PRISM")
            .inner_size(1180.0, 740.0)
            .min_inner_size(940.0, 600.0)
            .center()
            .resizable(true)
            .decorations(false) // своя панель заголовка в интерфейсе
            .shadow(true)
            .theme(Some(tauri::Theme::Dark))
            .focused(true)
            .build()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn open_full(app: AppHandle, view: Option<String>) -> Result<(), String> {
    let r = open_full_blocking(&app, view.as_deref().unwrap_or("chat"));
    crate::storage::log(&app, &format!("open_full -> {r:?}"));
    r
}

/// Какой раздел открыть при создании полного окна (один раз).
#[tauri::command]
pub fn take_full_view(app: AppHandle) -> Option<String> {
    app.state::<FullView>().0.lock().unwrap().take()
}

/// Отправляет состояние сферы; новое состояние отменяет отложенный сброс ошибки.
pub fn emit_state(app: &AppHandle, state: &str) {
    STATE_GEN.fetch_add(1, Ordering::SeqCst);
    let _ = app.emit("sphere-state", state);
}

/// Показывает «ошибку» 2,5 с и возвращает «ожидание», если состояние не менялось.
pub fn flash_error(app: &AppHandle) {
    pulse_state(app, "error", 2500);
}

/// Показывает состояние `ms` миллисекунд, затем «ожидание» (если состояние не менялось).
pub fn pulse_state(app: &AppHandle, state: &str, ms: u64) {
    emit_state(app, state);
    let generation = STATE_GEN.load(Ordering::SeqCst);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(ms));
        if STATE_GEN.load(Ordering::SeqCst) == generation {
            let _ = app.emit("sphere-state", "idle");
        }
    });
}

#[tauri::command]
pub fn set_sphere_state(app: AppHandle, state: String) -> Result<(), String> {
    if !STATES.contains(&state.as_str()) {
        return Err(format!("неизвестное состояние: {state}"));
    }
    emit_state(&app, &state);
    Ok(())
}

/// Вызывается фронтендом после завершения перетаскивания (в т.ч. неудачного):
/// возвращает сферу в рабочую область и сохраняет позицию.
#[tauri::command]
pub fn sphere_drag_finished(app: AppHandle) {
    fit_sphere(&app);
    if let Some(s) = app.get_webview_window("sphere") {
        if let Ok(p) = s.outer_position() {
            app.state::<Storage>().update(|st| {
                st.sphere_x = Some(p.x);
                st.sphere_y = Some(p.y);
            });
        }
    }
}

/// Показать или скрыть сферу и запомнить выбор (приложение остаётся доступно из трея и по Ctrl+Alt+Space).
pub fn apply_sphere_visible(app: &AppHandle, visible: bool) {
    if let Some(s) = app.get_webview_window("sphere") {
        if visible {
            let _ = s.show();
            fit_sphere(app);
        } else {
            let _ = s.hide();
        }
    }
    app.state::<Storage>().update(|st| st.sphere_hidden = !visible);
}

/// Показать/скрыть сферу (из трея).
pub fn toggle_sphere(app: &AppHandle) {
    let visible = app
        .get_webview_window("sphere")
        .map(|s| s.is_visible().unwrap_or(false))
        .unwrap_or(false);
    apply_sphere_visible(app, !visible);
}

#[tauri::command]
pub fn get_sphere_visible(app: AppHandle) -> bool {
    !app.state::<Storage>().get().sphere_hidden
}

#[tauri::command]
pub fn set_sphere_visible(app: AppHandle, visible: bool) {
    apply_sphere_visible(&app, visible);
}

/// Быстрый вызов чата (горячая клавиша, трей): открывает полное окно на чате и ставит курсор в поле ввода.
pub fn quick_chat(app: &AppHandle) {
    let r = open_full_blocking(app, "chat");
    crate::storage::log(app, &format!("quick_chat -> {r:?}"));
    if r.is_ok() {
        let _ = app.emit_to("full", "focus-input", ());
    }
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            // Сферу не закрываем (выход только через трей); чат закрывается обычным образом.
            if window.label() == "sphere" {
                api.prevent_close();
                let _ = window.hide();
            }
        }
        WindowEvent::Focused(false) if window.label() == "quick" => {
            // Потеря фокуса сворачивает быстрый чат (если он не закреплён). Первые 400 мс после показа игнорируем:
            // Windows может прислать «потерю фокуса» до того, как окно его получило.
            if !QUICK_PIN.load(Ordering::Relaxed) && now_ms().saturating_sub(QUICK_SHOWN.load(Ordering::Relaxed)) > 400 {
                let _ = window.hide();
                QUICK_HIDDEN.store(now_ms(), Ordering::Relaxed);
            }
        }
        _ => {}
    }
}

// ---------- быстрый чат рядом со сферой ----------

const QUICK_W: f64 = 380.0;
const QUICK_H: f64 = 470.0;
static QUICK_SHOWN: AtomicU64 = AtomicU64::new(0);
static QUICK_HIDDEN: AtomicU64 = AtomicU64::new(0);
static QUICK_PIN: AtomicBool = AtomicBool::new(false);

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Ставит окно быстрого чата над сферой (выровнено по её правому краю); если сверху нет места, то под сферой.
fn place_quick(app: &AppHandle, q: &tauri::WebviewWindow) {
    let Some(s) = app.get_webview_window("sphere") else { return };
    let (Ok(sp), Ok(ss), Ok(sf)) = (s.outer_position(), s.outer_size(), s.scale_factor()) else { return };
    let (w, h) = ((QUICK_W * sf).round() as i32, (QUICK_H * sf).round() as i32);
    let (sw, sh) = (ss.width as i32, ss.height as i32);
    let overlap = (14.0 * sf) as i32; // у окна сферы есть прозрачные поля вокруг самого шара
    let mut x = sp.x + sw - w;
    let mut y = sp.y - h + overlap;
    if let Some(r) = work_area_at(app, sp.x + sw / 2, sp.y + sh / 2, false) {
        if y < r.top {
            y = sp.y + sh - overlap;
        }
        (x, y) = clamp_in(r, x, y, w, h);
    }
    let _ = q.set_size(PhysicalSize::new(w as u32, h as u32));
    let _ = q.set_position(PhysicalPosition::new(x, y));
}

fn show_quick(app: &AppHandle, q: &tauri::WebviewWindow) {
    place_quick(app, q);
    QUICK_SHOWN.store(now_ms(), Ordering::Relaxed);
    let _ = q.show();
    let _ = q.set_focus();
    let _ = app.emit_to("quick", "quick-open", ());
}

/// Открывает или закрывает быстрый чат. Окно создаётся один раз и дальше только прячется/показывается,
/// поэтому набранный текст и лента сохраняются.
pub fn toggle_quick(app: &AppHandle) -> Result<(), String> {
    if let Some(q) = app.get_webview_window("quick") {
        if q.is_visible().unwrap_or(false) {
            let _ = q.hide();
            QUICK_HIDDEN.store(now_ms(), Ordering::Relaxed);
        } else if now_ms().saturating_sub(QUICK_HIDDEN.load(Ordering::Relaxed)) > 300 {
            // Если чат только что свернулся из-за клика по сфере (потеря фокуса), повторно не открываем: это «закрыть».
            show_quick(app, &q);
        }
        return Ok(());
    }
    let q = tauri::WebviewWindowBuilder::new(app, "quick", tauri::WebviewUrl::App("index.html".into()))
        .title("PRISM — быстрый чат")
        .inner_size(QUICK_W, QUICK_H)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .focused(true)
        .build()
        .map_err(|e| e.to_string())?;
    show_quick(app, &q);
    Ok(())
}

#[tauri::command]
pub fn quick_hide(app: AppHandle) {
    if let Some(q) = app.get_webview_window("quick") {
        let _ = q.hide();
        QUICK_HIDDEN.store(now_ms(), Ordering::Relaxed);
    }
}

/// Закрепить быстрый чат: не сворачивать при потере фокуса.
#[tauri::command]
pub fn quick_pin(on: bool) {
    QUICK_PIN.store(on, Ordering::Relaxed);
}

// ---------- клик и перетаскивание сферы (нативно, без JS-эвристик) ----------

#[cfg(windows)]
fn left_down() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    unsafe { GetAsyncKeyState(0x01) < 0 } // VK_LBUTTON
}

#[cfg(not(windows))]
fn left_down() -> bool {
    false
}

/// Завершение нажатия: если сфера сдвинулась — это перетаскивание, иначе клик.
fn finish_press(app: &AppHandle, start: Option<PhysicalPosition<i32>>) {
    let end = app.get_webview_window("sphere").and_then(|s| s.outer_position().ok());
    let moved = match (start, end) {
        (Some(a), Some(b)) => (a.x - b.x).abs() > 3 || (a.y - b.y).abs() > 3,
        _ => false,
    };
    crate::storage::log(app, &format!("press finished: moved={moved}"));
    // Интерфейс сферы снимает эффект «захвата» (при системном перетаскивании pointerup в окно не приходит).
    let _ = app.emit("sphere-release", moved);
    if moved {
        sphere_drag_finished(app.clone());
    } else {
        let _ = app.emit("sphere-click", ());
        // Клик по сфере открывает компактный чат рядом с ней, без полного приложения.
        // Если окно быстрого чата создать не удалось, откроем полное окно, чтобы клик не пропадал впустую.
        if let Err(e) = toggle_quick(app) {
            crate::storage::log(app, &format!("toggle_quick: {e}; открываю полное окно"));
            let _ = open_full_blocking(app, "chat");
        }
    }
}

/// Вызывается при нажатии кнопки мыши на сфере. Запускает системное
/// перетаскивание, а по отпусканию кнопки решает: клик это или перемещение.
#[tauri::command]
pub async fn sphere_press(app: AppHandle) {
    let Some(guard) = crate::perf::PressGuard::acquire() else { return };
    let Some(s) = app.get_webview_window("sphere") else { return };
    let start = s.outer_position().ok();
    if !left_down() {
        // Кнопка уже отпущена (очень быстрый клик) — перетаскивание не начинаем.
        finish_press(&app, start);
        return;
    }
    let _ = s.start_dragging();
    std::thread::spawn(move || {
        let t0 = Instant::now();
        while left_down() && t0.elapsed() < Duration::from_secs(30) {
            std::thread::sleep(Duration::from_millis(15));
        }
        finish_press(&app, start);
        drop(guard);
    });
}

/// Кнопки собственной панели заголовка полного окна.
#[tauri::command]
pub fn window_control(window: tauri::WebviewWindow, action: String) -> Result<(), String> {
    match action.as_str() {
        "minimize" => window.minimize(),
        "maximize" => {
            if window.is_maximized().unwrap_or(false) {
                window.unmaximize()
            } else {
                window.maximize()
            }
        }
        "close" => window.close(),
        _ => Ok(()),
    }
    .map_err(|e| e.to_string())
}
