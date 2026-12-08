//! Идентификатор сборки: версия + коммит + номер запуска (значения задаёт build.rs).
use serde_json::{json, Value};

const VERSION: &str = env!("CARGO_PKG_VERSION");
const COMMIT: &str = env!("PRISM_COMMIT");
const RUN: &str = env!("PRISM_RUN");

pub fn id() -> String {
    format!("{VERSION}+{}.{RUN}", COMMIT.get(..12).unwrap_or(COMMIT))
}

#[tauri::command]
pub fn build_info() -> Value {
    let exe = std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default();
    json!({ "version": VERSION, "commit": COMMIT, "run": RUN, "buildId": id(), "exe": exe })
}

/// Пишет в файл сведения о Rust-части и о фронтенде, вшитом в этот exe.
pub fn write_report(context: &tauri::Context<tauri::Wry>, path: &str) -> bool {
    let frontend: Option<Value> = context
        .assets()
        .get(&"build-info.json".into())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let report = json!({ "backend": build_info(), "frontend": frontend });
    std::fs::write(path, report.to_string()).is_ok()
}
