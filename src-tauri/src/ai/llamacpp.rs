//! Встроенный локальный движок на базе llama.cpp (`llama-server`) — альтернатива Ollama.
//!
//! PRISM сам скачивает официальный CPU-билд llama.cpp (лицензия MIT) из релизов
//! github.com/ggml-org/llama.cpp и файлы моделей GGUF из каталога (Hugging Face), проверяя SHA-256.
//! Сервер запускается лениво при первом запросе, слушает только 127.0.0.1 и останавливается
//! после простоя или при выходе из приложения. Интернет нужен только для скачивания.
//! Выбранная модель хранится как `gguf::<имя файла>` в том же ключе настроек, что и остальные.

use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

use super::catalog;
use super::config::Pulls;
use super::download::{self, Fetch};
use super::ollama::AiErr;
use super::sysinfo;

pub const GGUF_PREFIX: &str = "gguf::";
/// Через сколько простоя сервер выгружает модель из памяти.
const IDLE: Duration = Duration::from_secs(10 * 60);
const CTX: &str = "4096";
const RELEASES_API: &str = "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest";
const RELEASE_URL_PREFIX: &str = "https://github.com/ggml-org/llama.cpp/releases/download/";

static ROOT: OnceLock<PathBuf> = OnceLock::new();

struct Running {
    child: Child,
    port: u16,
    file: String,
    last_used: Instant,
}

static SERVER: Mutex<Option<Running>> = Mutex::new(None);

pub fn init(app: &AppHandle) {
    if let Ok(d) = app.path().app_data_dir() {
        let _ = ROOT.set(d);
    }
}

fn root() -> PathBuf {
    ROOT.get().cloned().unwrap_or_else(|| std::env::temp_dir().join("prism"))
}

pub fn models_dir() -> PathBuf {
    root().join("models")
}

fn runtime_dir() -> PathBuf {
    root().join("runtime")
}

fn bin_dir() -> PathBuf {
    runtime_dir().join("bin")
}

/// Допустимое имя файла модели: без путей и спецсимволов, расширение .gguf.
pub fn valid_gguf_name(f: &str) -> bool {
    !f.is_empty()
        && f.len() <= 160
        && f.to_lowercase().ends_with(".gguf")
        && !f.contains("..")
        && f.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

fn find_exe(dir: &Path, depth: u32) -> Option<PathBuf> {
    let rd = std::fs::read_dir(dir).ok()?;
    for ent in rd.flatten() {
        let p = ent.path();
        if p.is_file() {
            let n = p.file_name()?.to_string_lossy().to_lowercase();
            if n == "llama-server.exe" || n == "llama-server" {
                return Some(p);
            }
        } else if p.is_dir() && depth > 0 {
            if let Some(f) = find_exe(&p, depth - 1) {
                return Some(f);
            }
        }
    }
    None
}

pub fn server_exe() -> Option<PathBuf> {
    find_exe(&bin_dir(), 3)
}

fn kill_locked(slot: &mut Option<Running>) {
    if let Some(mut r) = slot.take() {
        let _ = r.child.kill();
        let _ = r.child.wait();
    }
}

/// Остановить сервер (выгрузить модель из памяти).
pub fn shutdown() {
    if let Ok(mut g) = SERVER.lock() {
        kill_locked(&mut g);
    }
}

/// Какая модель сейчас загружена в сервере.
pub fn running_file() -> Option<String> {
    let mut g = SERVER.lock().ok()?;
    let r = g.as_mut()?;
    if matches!(r.child.try_wait(), Ok(None)) {
        Some(r.file.clone())
    } else {
        None
    }
}

/// Отметка активности: не даёт сторожу простоя остановить сервер во время долгой генерации.
pub fn touch() {
    if let Ok(mut g) = SERVER.lock() {
        if let Some(r) = g.as_mut() {
            r.last_used = Instant::now();
        }
    }
}

fn free_port() -> Option<u16> {
    let l = std::net::TcpListener::bind("127.0.0.1:0").ok()?;
    l.local_addr().ok().map(|a| a.port())
}

fn log_tail() -> String {
    let text = std::fs::read(runtime_dir().join("llama-server.log")).unwrap_or_default();
    let s = String::from_utf8_lossy(&text);
    let tail: String = s.chars().rev().take(400).collect::<Vec<_>>().into_iter().rev().collect();
    tail.trim().to_string()
}

fn spawn_idle_watch(port: u16) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            let state = {
                let mut g = SERVER.lock().unwrap();
                let expired = match g.as_mut() {
                    Some(r) if r.port == port => Some(r.last_used.elapsed() > IDLE),
                    _ => None,
                };
                if expired == Some(true) {
                    kill_locked(&mut g);
                }
                expired
            };
            if state != Some(false) {
                return; // остановлен или заменён другим запуском
            }
        }
    });
}

/// Запускает сервер для файла модели (если ещё не запущен) и возвращает адрес OpenAI-совместимого API.
pub async fn ensure_started(file: &str) -> Result<String, AiErr> {
    if !valid_gguf_name(file) {
        return Err(AiErr::new("model_missing", "Некорректное имя файла модели"));
    }
    let reuse = {
        let mut g = SERVER.lock().unwrap();
        match g.as_mut() {
            Some(r) => {
                let alive = matches!(r.child.try_wait(), Ok(None));
                if alive && r.file == file {
                    r.last_used = Instant::now();
                    Some(r.port)
                } else {
                    None
                }
            }
            None => None,
        }
    };
    if let Some(p) = reuse {
        return Ok(format!("http://127.0.0.1:{p}/v1"));
    }
    shutdown(); // другая модель или упавший процесс

    let exe = server_exe().ok_or_else(|| {
        AiErr::new(
            "no_runtime",
            "Встроенный движок (llama.cpp) не установлен. Откройте «Модели» и нажмите «Установить движок».",
        )
    })?;
    let model_path = models_dir().join(file);
    if !model_path.is_file() {
        return Err(AiErr::new(
            "model_missing",
            format!("Файл модели «{file}» не найден. Скачайте модель в разделе «Модели»."),
        ));
    }
    let port = free_port().ok_or_else(|| AiErr::new("api", "Не удалось выбрать свободный порт"))?;
    let _ = std::fs::create_dir_all(runtime_dir());
    let log_path = runtime_dir().join("llama-server.log");
    let log = std::fs::File::create(&log_path).map_err(|e| AiErr::new("api", e.to_string()))?;
    let log2 = log.try_clone().map_err(|e| AiErr::new("api", e.to_string()))?;

    let mut cmd = Command::new(&exe);
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir); // рядом лежат DLL с вычислительными бэкендами
    }
    let model_arg = model_path.to_string_lossy().to_string();
    let port_arg = port.to_string();
    cmd.args(["-m", model_arg.as_str(), "--host", "127.0.0.1", "--port", port_arg.as_str(), "-c", CTX])
    .stdin(Stdio::null())
    .stdout(Stdio::from(log))
    .stderr(Stdio::from(log2));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let child = cmd
        .spawn()
        .map_err(|e| AiErr::new("api", format!("Не удалось запустить встроенный движок: {e}")))?;
    *SERVER.lock().unwrap() = Some(Running { child, port, file: file.to_string(), last_used: Instant::now() });
    spawn_idle_watch(port);

    // Ждём готовности: загрузка модели с диска может занять десятки секунд.
    let http = reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(1))
        .build()
        .map_err(|e| AiErr::new("api", e.to_string()))?;
    let started = Instant::now();
    loop {
        let exited = {
            let mut g = SERVER.lock().unwrap();
            match g.as_mut() {
                Some(r) if r.port == port => matches!(r.child.try_wait(), Ok(Some(_))),
                _ => true,
            }
        };
        if exited {
            shutdown();
            let tail = log_tail();
            return Err(AiErr::new("api", format!("Встроенный движок завершился при запуске. {tail}")));
        }
        if started.elapsed() > Duration::from_secs(180) {
            shutdown();
            return Err(AiErr::new(
                "api",
                "Встроенный движок не успел загрузить модель (таймаут). Попробуйте модель поменьше.",
            ));
        }
        let ready = http
            .get(format!("http://127.0.0.1:{port}/health"))
            .timeout(Duration::from_secs(2))
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false);
        if ready {
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Ok(format!("http://127.0.0.1:{port}/v1"))
}

// ---------- команды ----------
#[derive(Serialize)]
pub struct GgufModel {
    pub file: String,
    pub size: u64,
}

#[derive(Serialize)]
pub struct LlamaStatus {
    pub runtime_installed: bool,
    pub runtime_version: Option<String>,
    pub models: Vec<GgufModel>,
    pub models_dir: String,
    /// Файл модели, загруженной в сервер прямо сейчас.
    pub running: Option<String>,
}

pub fn list_models() -> Vec<GgufModel> {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(models_dir()) {
        for ent in rd.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            if valid_gguf_name(&name) && ent.path().is_file() {
                out.push(GgufModel { file: name, size: ent.metadata().map(|m| m.len()).unwrap_or(0) });
            }
        }
    }
    out.sort_by(|a, b| a.file.cmp(&b.file));
    out
}

#[tauri::command]
pub fn llama_status() -> LlamaStatus {
    LlamaStatus {
        runtime_installed: server_exe().is_some(),
        runtime_version: std::fs::read_to_string(runtime_dir().join("VERSION")).ok().map(|s| s.trim().to_string()),
        models: list_models(),
        models_dir: models_dir().to_string_lossy().to_string(),
        running: running_file(),
    }
}

#[tauri::command]
pub fn llama_stop() {
    shutdown();
}

#[tauri::command]
pub fn llama_delete_model(file: String) -> Result<(), String> {
    if !valid_gguf_name(&file) {
        return Err("Некорректное имя файла".into());
    }
    if running_file().as_deref() == Some(file.as_str()) {
        shutdown();
    }
    let p = models_dir().join(&file);
    if p.is_file() {
        std::fs::remove_file(&p).map_err(|e| format!("Не удалось удалить файл: {e}"))?;
    }
    let _ = std::fs::remove_file(download::part_path(&p));
    Ok(())
}

fn begin_job(app: &AppHandle) -> Result<Arc<tokio::sync::Notify>, String> {
    let pulls = app.state::<Pulls>();
    let mut slot = pulls.0.lock().unwrap();
    if slot.is_some() {
        return Err("Уже идёт другая загрузка. Дождитесь её окончания или отмените.".into());
    }
    let cancel = Arc::new(tokio::sync::Notify::new());
    *slot = Some(cancel.clone());
    Ok(cancel)
}

fn end_job(app: &AppHandle) {
    app.state::<Pulls>().0.lock().unwrap().take();
}

/// Скачать модель GGUF из каталога. Прогресс — событие `pull-progress`. Возвращает `gguf::<файл>`.
#[tauri::command]
pub async fn llama_download_model(app: AppHandle, id: String) -> Result<String, String> {
    let model = catalog::find(&id).ok_or("Такой модели нет в каталоге")?;
    let src = model.gguf.ok_or("Для этой модели нет файла GGUF (используйте Ollama)")?;
    if !valid_gguf_name(src.file) {
        return Err("Некорректное имя файла в каталоге".into());
    }
    let dir = models_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("Не удалось создать папку моделей: {e}"))?;
    let need_mb = (model.size_gb * 1024.0 * 1.1) as u64 + 200;
    let free_mb = sysinfo::disk_free_mb(&dir);
    if free_mb > 0 && free_mb < need_mb {
        return Err(format!("Недостаточно места на диске: нужно около {need_mb} МБ, свободно {free_mb} МБ."));
    }
    let url = format!("https://huggingface.co/{}/resolve/main/{}", src.repo, src.file);
    let cancel = begin_job(&app)?;
    let app2 = app.clone();
    let res = download::fetch(&url, &dir.join(src.file), model.title, None, &cancel, |p| {
        let _ = app2.emit("pull-progress", p);
    })
    .await;
    end_job(&app);
    match res {
        Ok(Fetch::Done(_)) => Ok(format!("{GGUF_PREFIX}{}", src.file)),
        Ok(Fetch::Cancelled) => Err("Скачивание отменено (частично скачанное сохранено для докачки)".into()),
        Err(e) => Err(e.msg),
    }
}

#[cfg(windows)]
fn extract_zip(zip_path: &Path, out: &Path) -> Result<(), String> {
    let f = std::fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let mut ar = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
    for i in 0..ar.len() {
        let mut entry = ar.by_index(i).map_err(|e| e.to_string())?;
        let Some(rel) = entry.enclosed_name() else { continue };
        let target = out.join(rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut w = std::fs::File::create(&target).map_err(|e| e.to_string())?;
        std::io::copy(&mut entry, &mut w).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Установить встроенный движок: официальный CPU-билд llama.cpp для Windows x64 (около 25 МБ).
#[tauri::command]
pub async fn llama_install_runtime(app: AppHandle) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("Установка встроенного движка доступна только в Windows".to_string())
    }
    #[cfg(windows)]
    {
        let cancel = begin_job(&app)?;
        let res = install_runtime_inner(&app, &cancel).await;
        end_job(&app);
        res
    }
}

#[cfg(windows)]
async fn install_runtime_inner(app: &AppHandle, cancel: &tokio::sync::Notify) -> Result<(), String> {
    let c = reqwest::Client::builder()
        .user_agent("PRISM-Desktop")
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = c
        .get(RELEASES_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Нет связи с GitHub: {}", e.without_url()))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub вернул ошибку ({}). Возможно, исчерпан лимит запросов — повторите позже.", resp.status().as_u16()));
    }
    let rel: Value = resp.json().await.map_err(|e| format!("Неожиданный ответ GitHub: {e}"))?;
    let tag = rel.get("tag_name").and_then(Value::as_str).unwrap_or("").to_string();
    let asset = rel
        .get("assets")
        .and_then(Value::as_array)
        .and_then(|a| {
            a.iter().find(|x| {
                let n = x.get("name").and_then(Value::as_str).unwrap_or("");
                n.starts_with("llama-") && n.ends_with("-bin-win-cpu-x64.zip")
            })
        })
        .ok_or("В последнем релизе llama.cpp не найден Windows CPU-билд (win-cpu-x64)")?;
    let url = asset.get("browser_download_url").and_then(Value::as_str).unwrap_or("").to_string();
    if !url.starts_with(RELEASE_URL_PREFIX) {
        return Err("Адрес загрузки не совпал с официальным репозиторием llama.cpp — отменено".into());
    }
    let digest = asset
        .get("digest")
        .and_then(Value::as_str)
        .and_then(|d| d.strip_prefix("sha256:"))
        .map(str::to_string);

    let dir = runtime_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let free_mb = sysinfo::disk_free_mb(&dir);
    if free_mb > 0 && free_mb < 300 {
        return Err("Недостаточно места на диске (нужно около 300 МБ)".into());
    }
    let zip_path = dir.join("llama-runtime.zip");
    let app2 = app.clone();
    let got = download::fetch(&url, &zip_path, "Встроенный движок llama.cpp", digest.as_deref(), cancel, |p| {
        let _ = app2.emit("pull-progress", p);
    })
    .await;
    match got {
        Ok(Fetch::Done(_)) => {}
        Ok(Fetch::Cancelled) => return Err("Установка отменена".into()),
        Err(e) => return Err(e.msg),
    }

    shutdown();
    let bin = bin_dir();
    let zp = zip_path.clone();
    let bp = bin.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = std::fs::remove_dir_all(&bp);
        std::fs::create_dir_all(&bp).map_err(|e| e.to_string())?;
        extract_zip(&zp, &bp)
    })
    .await
    .map_err(|e| e.to_string())??;
    let _ = std::fs::remove_file(&zip_path);
    if server_exe().is_none() {
        return Err("В архиве не найден llama-server.exe".into());
    }
    let _ = std::fs::write(dir.join("VERSION"), &tag);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gguf_names() {
        assert!(valid_gguf_name("qwen2.5-1.5b-instruct-q4_k_m.gguf"));
        assert!(valid_gguf_name("Llama-3.2-3B-Instruct-Q4_K_M.gguf"));
        assert!(!valid_gguf_name("../evil.gguf"));
        assert!(!valid_gguf_name("a/b.gguf"));
        assert!(!valid_gguf_name("a\\b.gguf"));
        assert!(!valid_gguf_name("model.bin"));
        assert!(!valid_gguf_name(""));
    }
}
