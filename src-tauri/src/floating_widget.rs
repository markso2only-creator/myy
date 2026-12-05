use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, Window, WindowEvent};

use crate::storage::Storage;

/// Отступы (логические px) и размер чата — должен совпадать с tauri.conf.json.
const MARGIN: f64 = 8.0;
const PANEL_W: f64 = 440.0;
const PANEL_H: f64 = 172.0; // компактная панель
const PANEL_H_EXP: f64 = 520.0; // панель с ответом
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
    sphere.show()?;
    // Размер мог измениться при смене DPI на другом мониторе.
    fit_sphere(app);
    Ok(())
}

/// Чат над сферой, по её правому краю, в рабочей области монитора сферы.
// ---------- компактная панель и полное окно ----------

#[derive(Default)]
pub struct FullView(Mutex<Option<String>>);

static PANEL_EXPANDED: AtomicBool = AtomicBool::new(false);

/// Прямоугольник панели (физические px): над сферой, по её центру, внутри рабочей области.
fn panel_rect(app: &AppHandle, expanded: bool) -> Result<(i32, i32, i32, i32, f64), String> {
    let sphere = app.get_webview_window("sphere").ok_or("нет sphere")?;
    let sp = sphere.outer_position().map_err(|e| e.to_string())?;
    let ss = sphere.outer_size().map_err(|e| e.to_string())?;
    let sf = sphere.scale_factor().map_err(|e| e.to_string())?;
    let w = (PANEL_W * sf) as i32;
    let h = ((if expanded { PANEL_H_EXP } else { PANEL_H }) * sf) as i32;
    let (sw, sh) = (ss.width as i32, ss.height as i32);

    let mut x = sp.x + sw / 2 - w / 2;
    let mut y = sp.y + (10.0 * sf) as i32 - h; // нижний край панели чуть заходит на поле сферы
    if let Some(r) = work_area_at(app, sp.x + sw / 2, sp.y + sh / 2, false) {
        let m = (MARGIN * sf) as i32;
        x = x.clamp(r.left + m, (r.right - w - m).max(r.left));
        y = y.max(r.top);
    }
    Ok((x, y, w, h, sf))
}

fn place_panel(app: &AppHandle) -> Result<(), String> {
    let Some(p) = app.get_webview_window("panel") else { return Ok(()) };
    let (x, y, w, h, _) = panel_rect(app, PANEL_EXPANDED.load(Ordering::SeqCst))?;
    p.set_size(PhysicalSize::new(w as u32, h as u32)).map_err(|e| e.to_string())?;
    p.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())
}

/// Открыть/закрыть компактную панель. Окно создаётся при открытии (сразу видимым)
/// и уничтожается при закрытии. Вызывать НЕ из главного потока.
pub fn toggle_panel_blocking(app: &AppHandle) -> Result<bool, String> {
    let r = toggle_panel_inner(app);
    crate::storage::log(app, &format!("toggle_panel -> {r:?}"));
    if r.is_err() {
        flash_error(app);
    }
    r
}

#[tauri::command]
pub async fn toggle_panel(app: AppHandle) -> Result<bool, String> {
    toggle_panel_blocking(&app)
}

fn toggle_panel_inner(app: &AppHandle) -> Result<bool, String> {
    if app.get_webview_window("panel").is_some() {
        close_panel_animated(app);
        return Ok(false);
    }
    PANEL_EXPANDED.store(false, Ordering::SeqCst);
    let (x, y, _, _, sf) = panel_rect(app, false)?;
    tauri::WebviewWindowBuilder::new(app, "panel", tauri::WebviewUrl::App("index.html".into()))
        .title("PRISM")
        .inner_size(PANEL_W, PANEL_H)
        .position(x as f64 / sf, y as f64 / sf)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(true)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(true)
}

/// Панель сама проигрывает анимацию закрытия (событие), затем окно уничтожается.
pub fn close_panel_animated(app: &AppHandle) {
    if app.get_webview_window("panel").is_none() {
        return;
    }
    let _ = app.emit_to("panel", "panel-closing", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(220));
        if let Some(p) = app.get_webview_window("panel") {
            let _ = p.destroy();
        }
    });
}

fn destroy_panel_now(app: &AppHandle) {
    if let Some(p) = app.get_webview_window("panel") {
        let _ = p.destroy();
    }
}

#[tauri::command]
pub async fn close_panel(app: AppHandle) {
    close_panel_animated(&app);
}

/// Панель растёт вверх (для ответа) и возвращается к компактному виду.
#[tauri::command]
pub async fn panel_set_expanded(app: AppHandle, expanded: bool) -> Result<(), String> {
    PANEL_EXPANDED.store(expanded, Ordering::SeqCst);
    place_panel(&app)
}

/// Полное окно PRISM (история, настройки). Закрытие окна не завершает приложение.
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
            .build()
            .map_err(|e| e.to_string())?;
    }
    close_panel_animated(app);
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

/// Показать/скрыть сферу (из трея).
pub fn toggle_sphere(app: &AppHandle) {
    if let Some(s) = app.get_webview_window("sphere") {
        if s.is_visible().unwrap_or(false) {
            let _ = s.hide();
            destroy_panel_now(app);
        } else {
            let _ = s.show();
        }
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
        WindowEvent::Moved(_) if window.label() == "sphere" => {
            let app = window.app_handle();
            if app.get_webview_window("panel").is_some() {
                let _ = place_panel(app);
            }
        }
        _ => {}
    }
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
    if moved {
        sphere_drag_finished(app.clone());
    } else {
        let _ = app.emit("sphere-click", ());
        let _ = toggle_panel_blocking(app);
    }
}

/// Вызывается при нажатии кнопки мыши на сфере. Запускает системное
/// перетаскивание, а по отпусканию кнопки решает: клик это или перемещение.
#[tauri::command]
pub async fn sphere_press(app: AppHandle) {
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
