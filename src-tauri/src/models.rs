//! Model Manager: информация о системе, удаление моделей Ollama, загрузка/проверка/импорт GGUF
//! и управление локальным движком llama.cpp (llama-server).
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use sysinfo::{Disks, System};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Notify;

use crate::ai::{config, providers};
use crate::storage::history::History;

// ---------- система ----------
#[derive(Serialize)]
pub struct DiskInfo {
    pub mount: String,
    pub free: u64,
    pub total: u64,
}

#[derive(Serialize)]
pub struct SystemInfo {
    pub ram_total: u64,
    pub cpu: String,
    pub cores: usize,
    pub disks: Vec<DiskInfo>,
    pub models_dir: String,
    pub models_dir_free: Option<u64>,
}

fn storage_config_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("model_storage.json"))
}

/// Windows: `canonicalize` возвращает путь вида `\\?\D:\…`. Ollama и многие программы с таким префиксом работают неверно
/// (скачивание обрывается сразу после «pulling manifest»), поэтому в настройках и в OLLAMA_MODELS всегда обычный путь `D:\…`.
pub(crate) fn strip_verbatim(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy().into_owned();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        if !rest.starts_with("UNC\\") { return PathBuf::from(rest); }
    }
    p
}

fn configured_models_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let cfg = storage_config_path(app)?;
    if let Ok(raw) = std::fs::read_to_string(cfg) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(path) = v.get("path").and_then(|x| x.as_str()) {
                let p = strip_verbatim(PathBuf::from(path));
                if p.is_absolute() { return Ok(p); }
            }
        }
    }
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("models"))
}

pub(crate) fn shared_models_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let d = configured_models_dir(app)?;
    std::fs::create_dir_all(&d).map_err(|e| format!("Не удалось создать папку моделей {}: {e}", d.display()))?;
    Ok(d)
}

#[derive(Serialize)]
pub struct ModelStorageInfo {
    pub path: String,
    pub free: Option<u64>,
    pub total: Option<u64>,
    pub ollama_path: String,
    pub is_custom: bool,
}

#[tauri::command]
pub fn model_storage_get(app: AppHandle) -> Result<ModelStorageInfo, String> {
    let path = shared_models_dir(&app)?;
    let disks = Disks::new_with_refreshed_list();
    let disk = disks.list().iter().filter(|d| path.starts_with(d.mount_point()))
        .max_by_key(|d| d.mount_point().components().count());
    let default_dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("models");
    let default_dir = strip_verbatim(default_dir.canonicalize().unwrap_or(default_dir));
    Ok(ModelStorageInfo {
        path: path.display().to_string(), free: disk.map(|d| d.available_space()),
        total: disk.map(|d| d.total_space()),
        ollama_path: path.join("ollama").display().to_string(),
        is_custom: path != default_dir,
    })
}

/// Выбирает каталог хранения. Существующие PRISM GGUF/Whisper-файлы переносятся безопасно;
/// файлы назначения не перезаписываются. Ollama управляется отдельно через OLLAMA_MODELS.
#[tauri::command]
pub fn model_storage_set(app: AppHandle, path: String) -> Result<ModelStorageInfo, String> {
    let raw = path.trim().trim_matches('"');
    if raw.is_empty() { return Err("Укажите папку для хранения моделей".into()); }
    let destination = PathBuf::from(raw);
    if !destination.is_absolute() { return Err("Путь должен быть абсолютным (например, D:\\PRISM\\Models)".into()); }
    std::fs::create_dir_all(&destination).map_err(|e| format!("Не удалось создать папку: {e}"))?;
    let destination = strip_verbatim(destination.canonicalize().map_err(|e| format!("Не удалось проверить папку: {e}"))?);
    let old_raw = configured_models_dir(&app)?;
    let old = if old_raw.exists() { strip_verbatim(old_raw.canonicalize().unwrap_or(old_raw)) } else { old_raw };
    let mut copied: Vec<(PathBuf, PathBuf)> = Vec::new();
    if old != destination && old.exists() {
        let entries: Vec<_> = std::fs::read_dir(&old).map_err(|e| e.to_string())?.flatten()
            .filter(|e| e.path().is_file()).collect();
        for entry in &entries {
            let dst = destination.join(entry.file_name());
            if dst.exists() {
                return Err(format!("В новой папке уже существует {}. Ничего не перезаписано; выберите другую папку или разберите конфликт вручную.", entry.file_name().to_string_lossy()));
            }
        }
        for entry in &entries {
            let src = entry.path();
            let dst = destination.join(entry.file_name());
            let copy_result = std::fs::copy(&src, &dst).and_then(|_| {
                let a = std::fs::metadata(&src)?.len();
                let b = std::fs::metadata(&dst)?.len();
                if a != b { return Err(std::io::Error::new(std::io::ErrorKind::Other, "размер копии не совпадает")); }
                Ok(())
            });
            if let Err(e) = copy_result {
                for (_, created) in &copied { let _ = std::fs::remove_file(created); }
                let _ = std::fs::remove_file(&dst);
                return Err(format!("Не удалось безопасно скопировать {}: {e}", src.display()));
            }
            copied.push((src, dst));
        }
    }
    let cfg = storage_config_path(&app)?;
    let tmp = cfg.with_extension("json.tmp");
    let serialized = serde_json::to_vec_pretty(&serde_json::json!({"path": destination.display().to_string()})).map_err(|e| e.to_string())?;
    if let Err(e) = std::fs::write(&tmp, serialized) {
        for (_, created) in &copied { let _ = std::fs::remove_file(created); }
        return Err(format!("Не удалось сохранить настройку: {e}"));
    }
    if let Err(e) = std::fs::rename(&tmp, &cfg) {
        for (_, created) in &copied { let _ = std::fs::remove_file(created); }
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("Не удалось применить настройку: {e}"));
    }
    // Настройка уже указывает на проверенные копии: теперь можно удалить оригиналы.
    for (original, _) in &copied { let _ = std::fs::remove_file(original); }
    model_storage_get(app)
}

#[tauri::command]
pub fn model_storage_pick() -> Result<String, String> {
    #[cfg(windows)] {
        let script = r#"Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Выберите папку для моделей PRISM'; $d.ShowNewFolderButton = $true; if ($d.ShowDialog() -eq 'OK') { [Console]::Write($d.SelectedPath) }"#;
        use std::os::windows::process::CommandExt;
        let out = Command::new("powershell").args(["-NoProfile", "-STA", "-Command", script]).creation_flags(0x0800_0000).output().map_err(|e| e.to_string())?; // CREATE_NO_WINDOW: без вспышки консоли
        if !out.status.success() { return Err("Не удалось открыть выбор папки".into()); }
        let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if path.is_empty() { return Err("Выбор папки отменён".into()); }
        Ok(path)
    }
    #[cfg(not(windows))] { Err("Выбор папки доступен в Windows. Введите абсолютный путь вручную.".into()) }
}

#[tauri::command]
pub fn model_storage_open(app: AppHandle) -> Result<(), String> {
    let path = shared_models_dir(&app)?;
    #[cfg(windows)] { Command::new("explorer").arg(path).spawn().map_err(|e| e.to_string())?; Ok(()) }
    #[cfg(not(windows))] { let _ = path; Err("Открытие папки поддерживается в Windows".into()) }
}


/// Не позволяет скачивать Ollama-модели в неизвестное (обычно системное) хранилище,
/// если пользователь выбрал собственную папку. Ollama должна быть запущена PRISM.
pub(crate) fn ensure_ollama_storage_owner(app: &AppHandle) -> Result<(), String> {
    let info = model_storage_get(app.clone())?;
    if !info.is_custom { return Ok(()); }
    #[cfg(windows)] {
        let marker = app.path().app_data_dir().map_err(|e| e.to_string())?.join("ollama_storage_owner.json");
        let raw = std::fs::read_to_string(&marker).map_err(|_| "Выбрана отдельная папка моделей, но Ollama не была запущена через PRISM. Полностью закройте Ollama в системном трее и запустите её кнопкой PRISM.".to_string())?;
        let value: serde_json::Value = serde_json::from_str(&raw).map_err(|_| "Не удалось проверить хранилище Ollama. Перезапустите её через PRISM.".to_string())?;
        let pid = value.get("pid").and_then(|v| v.as_u64()).ok_or("Неизвестен процесс Ollama. Перезапустите её через PRISM")?;
        let path = value.get("path").and_then(|v| v.as_str()).unwrap_or("");
        if PathBuf::from(path) != PathBuf::from(&info.ollama_path) {
            return Err("Папка Ollama изменилась. Закройте Ollama и запустите её заново через PRISM.".into());
        }
        use std::os::windows::process::CommandExt;
        let output = Command::new("tasklist").arg("/FI").arg(format!("PID eq {pid}")).arg("/NH").creation_flags(0x0800_0000).output().map_err(|e| e.to_string())?; // CREATE_NO_WINDOW
        let listing = String::from_utf8_lossy(&output.stdout);
        if !listing.split_whitespace().any(|token| token == pid.to_string()) {
            return Err("Процесс Ollama, запущенный PRISM, больше не найден. Закройте оставшиеся процессы Ollama и запустите её через PRISM.".into());
        }
        Ok(())
    }
    #[cfg(not(windows))] { Err("Проверка выбранного хранилища Ollama пока поддерживается только в Windows".into()) }
}

/// Свободное место на диске, где лежит `path` (диск с самым длинным совпадающим mount point).
pub fn free_space(path: &Path) -> Option<u64> {
    let disks = Disks::new_with_refreshed_list();
    disks
        .list()
        .iter()
        .filter(|d| path.starts_with(d.mount_point()))
        .max_by_key(|d| d.mount_point().components().count())
        .map(|d| d.available_space())
}

pub fn system_snapshot(dir: &Path) -> SystemInfo {
    let mut sys = System::new();
    sys.refresh_memory();
    sys.refresh_cpu_all();
    let cpu = sys.cpus().first().map(|c| c.brand().trim().to_string()).unwrap_or_default();
    let disks = Disks::new_with_refreshed_list();
    SystemInfo {
        ram_total: sys.total_memory(),
        cpu,
        cores: sys.cpus().len(),
        disks: disks
            .list()
            .iter()
            .map(|d| DiskInfo { mount: d.mount_point().display().to_string(), free: d.available_space(), total: d.total_space() })
            .collect(),
        models_dir: dir.display().to_string(),
        models_dir_free: free_space(dir),
    }
}

#[tauri::command]
pub fn system_info(app: AppHandle) -> Result<SystemInfo, String> {
    let dir = shared_models_dir(&app)?;
    Ok(system_snapshot(&dir))
}

// ---------- удаление модели Ollama ----------
fn valid_model_name(n: &str) -> bool {
    !n.is_empty() && n.len() <= 100 && n.chars().all(|c| c.is_ascii_alphanumeric() || ".:_-/".contains(c))
}

#[tauri::command]
pub async fn ollama_delete(app: AppHandle, name: String) -> Result<(), String> {
    let name = name.trim().to_string();
    if !valid_model_name(&name) {
        return Err("Некорректное имя модели".into());
    }
    let host = config::load(&app.state::<History>()).host;
    let c = reqwest::Client::builder().no_proxy().connect_timeout(Duration::from_secs(5)).build().map_err(|e| e.to_string())?;
    let r = c
        .delete(format!("{}/api/delete", host.trim_end_matches('/')))
        .json(&json!({ "model": name, "name": name }))
        .send()
        .await
        .map_err(|_| "Ollama не запущен".to_string())?;
    if r.status().is_success() { Ok(()) } else { Err(format!("Ollama не удалил модель ({})", r.status().as_u16())) }
}

// ---------- GGUF ----------
#[derive(Default)]
pub struct GgufCtl(Mutex<Option<Arc<Notify>>>);

#[derive(Serialize)]
pub struct GgufFile {
    pub name: String,
    pub size: u64,
    pub sha256: Option<String>,
}

#[derive(Serialize, Clone)]
struct GgufProgress {
    file: String,
    phase: String, // download | verify | import | done
    total: u64,
    completed: u64,
    speed_bps: u64,
}

fn valid_gguf_name(n: &str) -> bool {
    n.len() > 5
        && n.len() <= 120
        && n.to_lowercase().ends_with(".gguf")
        && !n.starts_with('.')
        && n.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

/// Загрузка разрешена только с huggingface.co по https.
fn valid_hf_url(u: &str) -> bool {
    let Some(rest) = u.strip_prefix("https://") else { return false };
    let host = rest.split('/').next().unwrap_or("");
    host == "huggingface.co" || host == "hf.co"
}

fn sha256_file(p: &Path) -> Result<String, String> {
    use std::io::Read;
    let mut f = std::fs::File::open(p).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(hex(&h.finalize()))
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn sidecar(p: &Path) -> PathBuf {
    let mut s = p.as_os_str().to_owned();
    s.push(".sha256");
    PathBuf::from(s)
}

#[tauri::command]
pub fn gguf_list(app: AppHandle) -> Result<Vec<GgufFile>, String> {
    let dir = shared_models_dir(&app)?;
    let mut out = Vec::new();
    for e in std::fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if !valid_gguf_name(&name) {
            continue;
        }
        let size = e.metadata().map(|m| m.len()).unwrap_or(0);
        let sha = std::fs::read_to_string(sidecar(&e.path())).ok().map(|s| s.trim().to_string());
        out.push(GgufFile { name, size, sha256: sha });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

#[tauri::command]
pub fn gguf_delete(app: AppHandle, name: String) -> Result<(), String> {
    if !valid_gguf_name(&name) {
        return Err("Некорректное имя файла".into());
    }
    let p = shared_models_dir(&app)?.join(&name);
    std::fs::remove_file(&p).map_err(|e| format!("Не удалось удалить файл: {e}"))?;
    let _ = std::fs::remove_file(sidecar(&p));
    Ok(())
}

#[tauri::command]
pub fn gguf_cancel(ctl: State<'_, GgufCtl>) {
    if let Some(n) = ctl.0.lock().unwrap().take() {
        n.notify_one();
    }
}

/// Скачивание GGUF с проверкой свободного места и контрольной суммы. Прогресс — `gguf-progress`.
#[tauri::command]
pub async fn gguf_download(app: AppHandle, url: String, filename: String, sha256: Option<String>) -> Result<(), String> {
    crate::net::require_online()?;
    let url = url.trim().to_string();
    let filename = filename.trim().to_string();
    if !valid_hf_url(&url) {
        return Err("Адрес должен начинаться с https://huggingface.co/".into());
    }
    if !valid_gguf_name(&filename) && !crate::voice::valid_whisper_name(&filename) {
        return Err("Имя файла: латиница, цифры, . _ - и расширение .gguf (или ggml-*.bin для whisper)".into());
    }
    let expected = sha256.map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty());
    if let Some(e) = &expected {
        if e.len() != 64 || !e.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("SHA-256 должен состоять из 64 шестнадцатеричных символов".into());
        }
    }
    let dir = shared_models_dir(&app)?;
    let target = dir.join(&filename);
    if target.exists() {
        return Err("Файл с таким именем уже есть".into());
    }
    let cancel = Arc::new(Notify::new());
    {
        let ctl = app.state::<GgufCtl>();
        let mut g = ctl.0.lock().unwrap();
        if g.is_some() {
            return Err("Уже идёт другая загрузка".into());
        }
        *g = Some(cancel.clone());
    }
    let part = dir.join(format!("{filename}.part"));
    let res = tokio::select! {
        biased;
        _ = cancel.notified() => Err("Загрузка отменена".to_string()),
        r = download_inner(&app, &url, &filename, &dir, &part, &target, expected) => r,
    };
    app.state::<GgufCtl>().0.lock().unwrap().take();
    if res.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    res
}

async fn download_inner(
    app: &AppHandle,
    url: &str,
    filename: &str,
    dir: &Path,
    part: &Path,
    target: &Path,
    expected: Option<String>,
) -> Result<(), String> {
    let c = reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).build().map_err(|e| e.to_string())?;
    let resp = c.get(url).send().await.map_err(|e| format!("Нет связи с huggingface.co: {}", e.without_url()))?;
    if !resp.status().is_success() {
        return Err(format!("Сервер ответил {}: проверьте ссылку на файл", resp.status().as_u16()));
    }
    let total = resp.content_length().unwrap_or(0);
    if total > 0 {
        if let Some(free) = free_space(dir) {
            // запас 5% на служебные данные и файловую систему
            if free < total + total / 20 {
                return Err(format!(
                    "Недостаточно места: нужно {:.1} ГБ, свободно {:.1} ГБ",
                    total as f64 / 1e9,
                    free as f64 / 1e9
                ));
            }
        }
    }
    let mut file = tokio::fs::File::create(part).await.map_err(|e| format!("Не удалось создать файл: {e}"))?;
    let mut hasher = Sha256::new();
    let mut stream = resp.bytes_stream();
    let (mut done, mut win_bytes) = (0u64, 0u64);
    let (mut win_start, mut last_emit) = (Instant::now(), Instant::now());
    let mut speed = 0u64;
    use futures_util::StreamExt;
    loop {
        let next = tokio::time::timeout(Duration::from_secs(60), stream.next())
            .await
            .map_err(|_| "Сервер перестал отдавать данные (таймаут)".to_string())?;
        let Some(chunk) = next else { break };
        let chunk = chunk.map_err(|e| format!("Связь прервана: {}", e.without_url()))?;
        hasher.update(&chunk);
        file.write_all(&chunk).await.map_err(|e| format!("Ошибка записи на диск: {e}"))?;
        done += chunk.len() as u64;
        win_bytes += chunk.len() as u64;
        if last_emit.elapsed() >= Duration::from_millis(250) {
            let secs = win_start.elapsed().as_secs_f64();
            if secs >= 1.0 {
                speed = (win_bytes as f64 / secs) as u64;
                win_bytes = 0;
                win_start = Instant::now();
            }
            last_emit = Instant::now();
            let _ = app.emit("gguf-progress", GgufProgress { file: filename.into(), phase: "download".into(), total, completed: done, speed_bps: speed });
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    if total > 0 && done != total {
        return Err("Файл скачан не полностью — повторите загрузку".into());
    }
    let _ = app.emit("gguf-progress", GgufProgress { file: filename.into(), phase: "verify".into(), total: done, completed: done, speed_bps: 0 });
    let digest = hex(&hasher.finalize());
    if let Some(e) = expected {
        if e != digest {
            return Err("Контрольная сумма не совпала: файл повреждён или это другой файл".into());
        }
    }
    std::fs::write(sidecar(target), &digest).map_err(|e| e.to_string())?;
    std::fs::rename(part, target).map_err(|e| format!("Не удалось сохранить файл: {e}"))?;
    let _ = app.emit("gguf-progress", GgufProgress { file: filename.into(), phase: "done".into(), total: done, completed: done, speed_bps: 0 });
    Ok(())
}

/// Проверка целостности: пересчёт SHA-256 и сравнение с суммой, записанной при загрузке.
#[tauri::command]
pub async fn gguf_verify(app: AppHandle, name: String) -> Result<String, String> {
    if !valid_gguf_name(&name) {
        return Err("Некорректное имя файла".into());
    }
    let p = shared_models_dir(&app)?.join(&name);
    let side = sidecar(&p);
    let known = std::fs::read_to_string(&side).ok().map(|s| s.trim().to_string());
    let p2 = p.clone();
    let digest = tokio::task::spawn_blocking(move || sha256_file(&p2)).await.map_err(|e| e.to_string())??;
    match known {
        Some(k) if k == digest => Ok(format!("Файл цел. SHA-256: {digest}")),
        Some(_) => Err("Файл изменён или повреждён: сумма не совпадает с записанной при загрузке".into()),
        None => {
            let _ = std::fs::write(&side, &digest);
            Ok(format!("Сумма записана (раньше её не было). SHA-256: {digest}"))
        }
    }
}

/// Импорт скачанного GGUF в Ollama: загрузка blob и создание модели.
#[tauri::command]
pub async fn gguf_import(app: AppHandle, file: String, model: String) -> Result<(), String> {
    let model = model.trim().to_lowercase();
    if !valid_gguf_name(&file) || !valid_model_name(&model) {
        return Err("Некорректное имя файла или модели".into());
    }
    let p = shared_models_dir(&app)?.join(&file);
    if !p.exists() {
        return Err("Файл не найден".into());
    }
    let host = config::load(&app.state::<History>()).host;
    let host = host.trim_end_matches('/').to_string();
    let emit = |phase: &str| {
        let _ = app.emit("gguf-progress", GgufProgress { file: file.clone(), phase: phase.into(), total: 0, completed: 0, speed_bps: 0 });
    };
    emit("verify");
    let p2 = p.clone();
    let digest = tokio::task::spawn_blocking(move || sha256_file(&p2)).await.map_err(|e| e.to_string())??;
    if let Ok(k) = std::fs::read_to_string(sidecar(&p)) {
        if k.trim() != digest {
            return Err("Файл повреждён: сумма не совпадает с записанной при загрузке".into());
        }
    }
    emit("import");
    let c = reqwest::Client::builder().no_proxy().connect_timeout(Duration::from_secs(5)).build().map_err(|e| e.to_string())?;
    let f = tokio::fs::File::open(&p).await.map_err(|e| e.to_string())?;
    let stream = futures_util::stream::try_unfold(f, |mut f| async move {
        let mut buf = vec![0u8; 1 << 20];
        let n = f.read(&mut buf).await?;
        if n == 0 {
            Ok::<_, std::io::Error>(None)
        } else {
            buf.truncate(n);
            Ok(Some((buf, f)))
        }
    });
    let r = c
        .post(format!("{host}/api/blobs/sha256:{digest}"))
        .body(reqwest::Body::wrap_stream(stream))
        .send()
        .await
        .map_err(|_| "Ollama не запущен".to_string())?;
    if !r.status().is_success() {
        return Err(format!("Ollama не принял файл ({}). Обновите Ollama до свежей версии.", r.status().as_u16()));
    }
    let mut files = serde_json::Map::new();
    files.insert(file.clone(), json!(format!("sha256:{digest}")));
    let r = c
        .post(format!("{host}/api/create"))
        .json(&json!({ "model": model, "files": files, "stream": false }))
        .send()
        .await
        .map_err(|_| "Ollama не запущен".to_string())?;
    if !r.status().is_success() {
        let t = r.text().await.unwrap_or_default();
        return Err(format!("Ollama не создал модель: {}", t.chars().take(200).collect::<String>()));
    }
    emit("done");
    Ok(())
}

// ---------- llama.cpp ----------
#[derive(Default)]
pub struct LlamaProc(Mutex<Option<(Child, String)>>);

impl LlamaProc {
    pub fn kill(&self) {
        if let Some((mut c, _)) = self.0.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

#[derive(Serialize)]
pub struct LlamaCfg {
    pub exe: String,
    pub port: u16,
    pub args: String,
    pub running: bool,
    pub model: String,
}

fn setting(h: &History, k: &str) -> String {
    h.get_setting(k).ok().flatten().unwrap_or_default()
}

fn llama_cfg(h: &History, proc: &LlamaProc) -> LlamaCfg {
    let port = setting(h, "llamacpp.port").parse().ok().filter(|p| *p >= 1024).unwrap_or(8081);
    let mut g = proc.0.lock().unwrap();
    // процесс мог завершиться сам
    if let Some((c, _)) = g.as_mut() {
        if let Ok(Some(_)) = c.try_wait() {
            *g = None;
        }
    }
    LlamaCfg {
        exe: setting(h, "llamacpp.exe"),
        port,
        args: setting(h, "llamacpp.args"),
        running: g.is_some(),
        model: g.as_ref().map(|(_, m)| m.clone()).unwrap_or_default(),
    }
}

#[tauri::command]
pub fn llamacpp_get(h: State<'_, History>, p: State<'_, LlamaProc>) -> LlamaCfg {
    llama_cfg(&h, &p)
}

#[tauri::command]
pub fn llamacpp_set(h: State<'_, History>, exe: String, port: u16, args: String) -> Result<(), String> {
    let exe = exe.trim().trim_matches('"').to_string();
    if !exe.is_empty() {
        let low = exe.to_lowercase();
        if !(low.ends_with("llama-server.exe") || low.ends_with("llama-server")) || !Path::new(&exe).is_file() {
            return Err("Укажите существующий файл llama-server.exe из сборки llama.cpp".into());
        }
    }
    if port < 1024 {
        return Err("Порт должен быть не меньше 1024".into());
    }
    let e = |e: rusqlite::Error| e.to_string();
    h.set_setting("llamacpp.exe", &exe).map_err(e)?;
    h.set_setting("llamacpp.port", &port.to_string()).map_err(e)?;
    h.set_setting("llamacpp.args", args.trim()).map_err(e)?;
    Ok(())
}

#[tauri::command]
pub fn llamacpp_stop(p: State<'_, LlamaProc>) {
    p.kill();
}

/// Запуск llama-server с выбранным GGUF; возвращает строку модели для выбора в PRISM.
#[tauri::command]
pub async fn llamacpp_start(app: AppHandle, file: String) -> Result<String, String> {
    if !valid_gguf_name(&file) {
        return Err("Некорректное имя файла".into());
    }
    let path = shared_models_dir(&app)?.join(&file);
    if !path.is_file() {
        return Err("GGUF-файл не найден".into());
    }
    let (exe, port, extra) = {
        let h = app.state::<History>();
        let c = llama_cfg(&h, &app.state::<LlamaProc>());
        (c.exe, c.port, c.args)
    };
    if exe.is_empty() || !Path::new(&exe).is_file() {
        return Err("Сначала укажите путь к llama-server.exe в настройках движка".into());
    }
    app.state::<LlamaProc>().kill();

    let mut cmd = Command::new(&exe);
    cmd.arg("-m").arg(&path).args(["--host", "127.0.0.1", "--port"]).arg(port.to_string()).args(["-c", "3072"]);
    for a in extra.split_whitespace() {
        cmd.arg(a);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let child = cmd.spawn().map_err(|e| format!("Не удалось запустить llama-server: {e}"))?;
    let stem = file.trim_end_matches(".gguf").trim_end_matches(".GGUF").to_string();
    *app.state::<LlamaProc>().0.lock().unwrap() = Some((child, stem.clone()));

    // Ждём готовности модели (загрузка может занять десятки секунд).
    let c = reqwest::Client::builder().no_proxy().connect_timeout(Duration::from_secs(2)).timeout(Duration::from_secs(3)).build().map_err(|e| e.to_string())?;
    let health = format!("http://127.0.0.1:{port}/health");
    let mut ready = false;
    for _ in 0..90 {
        if let Ok(r) = c.get(&health).send().await {
            if r.status().is_success() {
                ready = true;
                break;
            }
        }
        let dead = {
            let proc = app.state::<LlamaProc>();
            let mut g = proc.0.lock().unwrap();
            matches!(g.as_mut().map(|(c, _)| c.try_wait()), Some(Ok(Some(_))) | None)
        };
        if dead {
            app.state::<LlamaProc>().kill();
            return Err("llama-server завершился при запуске: проверьте модель, порт и дополнительные аргументы".into());
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    if !ready {
        app.state::<LlamaProc>().kill();
        return Err("llama-server не ответил за 90 секунд".into());
    }
    let model = providers::ensure_local(&app.state::<History>(), "llamacpp", "llama.cpp (локально)", &format!("http://127.0.0.1:{port}/v1"), &stem)?;
    Ok(model)
}

#[cfg(test)]
mod tests {
    #[test]
    fn verbatim_prefix_is_stripped() {
        assert_eq!(super::strip_verbatim(PathBuf::from(r"\\?\D:\PRISM\Models")), PathBuf::from(r"D:\PRISM\Models"));
        assert_eq!(super::strip_verbatim(PathBuf::from(r"D:\PRISM")), PathBuf::from(r"D:\PRISM"));
        assert_eq!(super::strip_verbatim(PathBuf::from(r"\\?\UNC\srv\share")), PathBuf::from(r"\\?\UNC\srv\share"));
    }
    use super::*;

    #[test]
    fn name_and_url_rules() {
        assert!(valid_gguf_name("qwen2.5-1.5b-instruct-q4_k_m.gguf"));
        assert!(!valid_gguf_name("../evil.gguf"));
        assert!(!valid_gguf_name("model.bin"));
        assert!(valid_hf_url("https://huggingface.co/Qwen/x/resolve/main/a.gguf"));
        assert!(!valid_hf_url("https://huggingface.co.evil.com/a.gguf"));
        assert!(!valid_hf_url("http://huggingface.co/a.gguf"));
        assert!(valid_model_name("my-model:latest"));
        assert!(!valid_model_name("bad name"));
    }

    #[test]
    fn hex_and_sidecar() {
        assert_eq!(hex(&[0, 255, 16]), "00ff10");
        assert_eq!(sidecar(Path::new("a.gguf")), PathBuf::from("a.gguf.sha256"));
    }
}

// ---------- мастер первого запуска ----------
#[tauri::command]
pub fn setup_done(h: State<'_, History>) -> bool {
    h.get_setting("setup.done").ok().flatten().as_deref() == Some("1")
}

#[tauri::command]
pub fn setup_set(h: State<'_, History>, done: bool) -> Result<(), String> {
    h.set_setting("setup.done", if done { "1" } else { "0" }).map_err(|e| e.to_string())
}

/// Официальный установщик Ollama для Windows (устанавливается без прав администратора).
const OLLAMA_SETUP_URL: &str = "https://ollama.com/download/OllamaSetup.exe";
/// По документации Ollama для установки нужно не менее 4 ГБ.
const OLLAMA_MIN_FREE: u64 = 4_000_000_000;

/// Скачивает установщик Ollama и запускает его обычным окном Windows. Вызывается только по кнопке пользователя.
#[tauri::command]
pub async fn install_ollama(app: AppHandle) -> Result<(), String> {
    #[cfg(not(windows))]
    {
        let _ = app;
        return Err("Автоустановка Ollama доступна только в Windows".into());
    }
    #[cfg(windows)]
    {
        crate::net::require_online()?;
        let dir = shared_models_dir(&app)?;
        if let Some(free) = free_space(&dir) {
            if free < OLLAMA_MIN_FREE {
                return Err(format!("Для установки Ollama нужно не менее 4 ГБ свободного места, сейчас {:.1} ГБ", free as f64 / 1e9));
            }
        }
        let cancel = Arc::new(Notify::new());
        {
            let ctl = app.state::<GgufCtl>();
            let mut g = ctl.0.lock().unwrap();
            if g.is_some() {
                return Err("Уже идёт другая загрузка".into());
            }
            *g = Some(cancel.clone());
        }
        let dest = std::env::temp_dir().join("PRISM-OllamaSetup.exe");
        let res = tokio::select! {
            biased;
            _ = cancel.notified() => Err("Загрузка отменена".to_string()),
            r = fetch_installer(&app, &dest) => r,
        };
        app.state::<GgufCtl>().0.lock().unwrap().take();
        if let Err(e) = res {
            let _ = std::fs::remove_file(&dest);
            return Err(format!("{e}. Можно скачать Ollama вручную со страницы ollama.com/download."));
        }
        let _ = app.emit("gguf-progress", GgufProgress { file: "OllamaSetup.exe".into(), phase: "install".into(), total: 0, completed: 0, speed_bps: 0 });
        let d2 = dest.clone();
        let status = tokio::task::spawn_blocking(move || Command::new(&d2).status())
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| format!("Не удалось запустить установщик: {e}"))?;
        let _ = std::fs::remove_file(&dest);
        if status.success() { Ok(()) } else { Err("Установка Ollama прервана или завершилась ошибкой".into()) }
    }
}

#[cfg(windows)]
async fn fetch_installer(app: &AppHandle, dest: &Path) -> Result<(), String> {
    use futures_util::StreamExt;
    let c = reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).build().map_err(|e| e.to_string())?;
    let resp = c.get(OLLAMA_SETUP_URL).send().await.map_err(|e| format!("Нет связи с ollama.com: {}", e.without_url()))?;
    if !resp.status().is_success() {
        return Err(format!("Сервер ответил {}", resp.status().as_u16()));
    }
    let total = resp.content_length().unwrap_or(0);
    let mut file = tokio::fs::File::create(dest).await.map_err(|e| format!("Не удалось создать файл: {e}"))?;
    let mut stream = resp.bytes_stream();
    let (mut done, mut win_bytes, mut speed) = (0u64, 0u64, 0u64);
    let (mut win_start, mut last_emit) = (Instant::now(), Instant::now());
    loop {
        let next = tokio::time::timeout(Duration::from_secs(60), stream.next())
            .await
            .map_err(|_| "Сервер перестал отдавать данные (таймаут)".to_string())?;
        let Some(chunk) = next else { break };
        let chunk = chunk.map_err(|e| format!("Связь прервана: {}", e.without_url()))?;
        file.write_all(&chunk).await.map_err(|e| format!("Ошибка записи на диск: {e}"))?;
        done += chunk.len() as u64;
        win_bytes += chunk.len() as u64;
        if last_emit.elapsed() >= Duration::from_millis(250) {
            let secs = win_start.elapsed().as_secs_f64();
            if secs >= 1.0 {
                speed = (win_bytes as f64 / secs) as u64;
                win_bytes = 0;
                win_start = Instant::now();
            }
            last_emit = Instant::now();
            let _ = app.emit("gguf-progress", GgufProgress { file: "OllamaSetup.exe".into(), phase: "download".into(), total, completed: done, speed_bps: speed });
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    if total > 0 && done != total {
        return Err("Установщик скачан не полностью".into());
    }
    Ok(())
}
