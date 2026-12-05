mod ai;
mod autostart;
mod floating_widget;
mod storage;
mod tray;

use tauri::Manager;
use tauri_plugin_autostart::MacosLauncher;

#[tauri::command]
fn log_line(app: tauri::AppHandle, msg: String) {
    storage::log(&app, &format!("js: {msg}"));
}

/// Закрывает другие запущенные копии PRISM (например, зависшую старую версию),
/// иначе поверх новой сферы остаётся старая и клики уходят в неё.
#[cfg(all(windows, not(debug_assertions)))]
fn kill_other_instances() {
    use std::os::windows::process::CommandExt;
    let mut names: Vec<String> = vec!["prism-desktop.exe".into(), "PRISM Desktop.exe".into()];
    if let Some(n) = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
    {
        if !names.contains(&n) {
            names.push(n);
        }
    }
    for name in names {
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/IM", &name, "/FI", &format!("PID ne {}", std::process::id())])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .output();
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .invoke_handler(tauri::generate_handler![
            floating_widget::toggle_panel,
            floating_widget::close_panel,
            floating_widget::panel_set_expanded,
            floating_widget::open_full,
            floating_widget::take_full_view,
            floating_widget::window_control,
            floating_widget::set_sphere_state,
            floating_widget::sphere_drag_finished,
            floating_widget::sphere_press,
            autostart::get_autostart,
            autostart::set_autostart,
            storage::history::list_conversations,
            storage::history::create_conversation,
            storage::history::get_messages,
            storage::history::delete_conversation,
            storage::history::clear_history,
            ai::send_message,
            ai::stop_generation,
            ai::warmup_model,
            ai::planner::task_status,
            ai::planner::task_pause,
            ai::planner::task_resume,
            ai::planner::task_cancel,
            ai::planner::task_dismiss,
            ai::memory::memory_list,
            ai::memory::memory_add,
            ai::memory::memory_update,
            ai::memory::memory_delete,
            ai::memory::memory_clear,
            ai::config::get_settings,
            ai::config::save_settings,
            ai::config::ollama_status,
            ai::config::start_ollama,
            ai::config::pull_model,
            ai::config::cancel_pull,
            ai::config::get_web,
            ai::config::set_web,
            ai::config::get_web_mode,
            ai::config::set_web_mode,
            log_line,
        ])
        .setup(|app| {
            #[cfg(all(windows, not(debug_assertions)))]
            kill_other_instances();

            let handle = app.handle();
            storage::init(handle);
            app.manage(ai::Generation::default());
            app.manage(ai::planner::Planner::default());
            app.manage(ai::config::Pulls::default());
            app.manage(floating_widget::FullView::default());
            storage::log(handle, "start build-v9s3 (themes, warmup-wait, speed log)");

            autostart::ensure_on_start(handle);

            // Прогрев модели в фоне: первый ответ не ждёт загрузки в видеопамять.
            let warm = handle.clone();
            tauri::async_runtime::spawn(async move {
                let _ = ai::warmup_model(warm).await;
            });

            floating_widget::setup(handle)?;
            tray::setup(handle)?;
            Ok(())
        })
        .on_window_event(floating_widget::on_window_event)
        .run(tauri::generate_context!())
        .expect("error while running PRISM Desktop");
}
