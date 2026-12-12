mod ai;
mod autostart;
mod build_info;
mod desktop;
mod desktop_core;
mod floating_widget;
mod models;
mod net;
mod packs;
mod pc;
mod pc_core;
mod perf;
mod stats;
#[path = "storage.rs"]
mod storage;
mod tray;
mod update;
mod util;
mod voice;
mod widget;

use tauri::Manager;
use tauri_plugin_autostart::MacosLauncher;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// Быстрый вызов чата.
fn quick_shortcut() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::Space)
}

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
    let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
    // `--build-info <файл>`: записать сведения о сборке и выйти (проверка установщика в CI).
    let mut args = std::env::args().skip(1);
    if args.next().as_deref() == Some("--build-info") {
        let ok = args.next().is_some_and(|p| build_info::write_report(&context, &p));
        std::process::exit(if ok { 0 } else { 1 });
    }
    stats::init();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if shortcut == &quick_shortcut() && event.state() == ShortcutState::Pressed {
                        let a = app.clone();
                        std::thread::spawn(move || floating_widget::quick_chat(&a));
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .invoke_handler(tauri::generate_handler![
            floating_widget::open_full,
            floating_widget::take_full_view,
            floating_widget::window_control,
            floating_widget::set_sphere_state,
            floating_widget::sphere_drag_finished,
            floating_widget::sphere_press,
            floating_widget::quick_hide,
            floating_widget::quick_pin,
            floating_widget::get_sphere_visible,
            floating_widget::set_sphere_visible,
            autostart::get_autostart,
            autostart::set_autostart,
            storage::history::list_conversations,
            storage::history::create_conversation,
            storage::history::get_messages,
            storage::history::delete_conversation,
            storage::history::clear_history,
            stats::stats_summary,
            stats::stats_clear,
            ai::send_message,
            ai::stop_generation,
            ai::warmup_model,
            ai::theme_ai,
            widget::widget_show,
            widget::widget_stats,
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
            models::system_info,
            models::model_storage_get,
            models::model_storage_set,
            models::model_storage_pick,
            models::model_storage_open,
            models::setup_done,
            models::setup_set,
            models::install_ollama,
            models::ollama_delete,
            models::gguf_list,
            models::gguf_delete,
            models::gguf_cancel,
            models::gguf_download,
            models::gguf_verify,
            models::gguf_import,
            models::llamacpp_get,
            models::llamacpp_set,
            models::llamacpp_start,
            models::llamacpp_stop,
            ai::router::router_get,
            ai::router::router_save,
            ai::router::router_last,
            ai::router::router_preview,
            ai::router::model_caps,
            ai::multi::multi_ask,
            ai::multi::multi_stop,
            ai::providers::providers_list,
            ai::providers::provider_save,
            ai::providers::provider_delete,
            ai::providers::provider_set_enabled,
            ai::providers::provider_models,
            ai::config::get_settings,
            ai::config::save_settings,
            ai::config::ollama_status,
            ai::config::start_ollama,
            ai::config::restart_ollama,
            ai::config::pull_model,
            ai::config::cancel_pull,
            ai::config::get_web,
            ai::config::set_web,
            ai::config::get_web_mode,
            ai::config::set_web_mode,
            ai::vision::vision_ocr,
            ai::vision::vision_plan,
            ai::vision::vision_get,
            ai::vision::vision_set,
            ai::vision::attachments_for,
            ai::vision::attachment_full,
            desktop::agent_start,
            desktop::agent_confirm,
            desktop::agent_stop,
            desktop::agent_state,
            desktop::agent_history,
            desktop::agent_clear_history,
            desktop::agent_settings_get,
            desktop::agent_settings_set,
            pc::pc_info,
            packs::pack_apply,
            packs::pack_restore,
            pc::pc_preview,
            pc::pc_apply,
            pc::pc_backups,
            pc::pc_restore,
            pc::pc_undo_last,
            pc::pc_reset,
            pc::pc_restart_explorer,
            update::update_get,
            update::update_set,
            update::update_check,
            voice::voice_get,
            voice::voice_set,
            voice::voice_model_delete,
            voice::voice_recognizers,
            voice::voice_transcribe,
            log_line,
            build_info::build_info,
        ])
        .setup(|app| {
            #[cfg(all(windows, not(debug_assertions)))]
            kill_other_instances();

            let handle = app.handle();
            storage::init(handle);
            app.manage(ai::Generation::default());
            app.manage(desktop::AgentState::default());
            app.manage(ai::multi::MultiCtl::default());
            app.manage(models::GgufCtl::default());
            app.manage(models::LlamaProc::default());
            app.manage(ai::planner::Planner::default());
            app.manage(ai::config::Pulls::default());
            app.manage(floating_widget::FullView::default());
            storage::log(handle, &format!("start PRISM {}", build_info::id()));
            ai::router::sync_offline(&handle.state::<storage::history::History>());

            voice::cleanup_tmp(handle);
            update::auto_check(handle.clone());
            autostart::ensure_on_start(handle);

            // Прогрев модели в фоне: первый ответ не ждёт загрузки в видеопамять.
            let warm = handle.clone();
            tauri::async_runtime::spawn(async move {
                let _ = ai::warmup_model(warm).await;
            });

            floating_widget::setup(handle)?;
            if let Err(e) = app.global_shortcut().register(quick_shortcut()) {
                // Сочетание могло быть занято другой программой — это не критично.
                storage::log(handle, &format!("горячая клавиша Ctrl+Alt+Space не зарегистрирована: {e}"));
            }
            tray::setup(handle)?;
            Ok(())
        })
        .on_window_event(floating_widget::on_window_event)
        .build(context)
        .expect("error while building PRISM Desktop")
        .run(|app, event| {
            // llama-server не должен остаться работать после выхода из PRISM
            if let tauri::RunEvent::Exit = event {
                app.state::<models::LlamaProc>().kill();
            }
        });
}
