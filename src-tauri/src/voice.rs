//! PRISM v17 — голос. Распознавание речи выполняется ЛОКАЛЬНО:
//!  * `windows` — встроенный в Windows движок System.Speech (SAPI), нужен установленный распознаватель языка;
//!  * `whisper` — whisper.cpp (whisper-cli.exe + модель ggml-*.bin), лучшее качество, настраивается пользователем.
//! Аудио приходит из интерфейса как WAV (16 кГц, моно, 16 бит), хранится только во временном файле и удаляется сразу после распознавания.
use base64::{engine::general_purpose::STANDARD, Engine};
use regex::Regex;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State};

use crate::storage::history::History;
use crate::util::{powershell, run_with_timeout};

#[derive(Serialize)]
pub struct WhisperModelFile {
    pub name: String,
    pub size: u64,
}

#[derive(Serialize)]
pub struct VoiceCfg {
    pub whisper_exe: String,
    pub whisper_model: String,
    pub models: Vec<WhisperModelFile>,
}

fn setting(h: &History, k: &str) -> String {
    h.get_setting(k).ok().flatten().unwrap_or_default()
}

pub fn valid_whisper_name(n: &str) -> bool {
    n.len() > 9
        && n.len() <= 80
        && n.starts_with("ggml-")
        && n.ends_with(".bin")
        && n.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

fn models_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let d = app.path().app_data_dir().map_err(|e| e.to_string())?.join("models");
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

fn tmp_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let d = app.path().app_data_dir().map_err(|e| e.to_string())?.join("voice_tmp");
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

/// Удаляет остатки временных аудиофайлов (например, после аварийного завершения).
pub fn cleanup_tmp(app: &AppHandle) {
    if let Ok(d) = tmp_dir(app) {
        if let Ok(rd) = std::fs::read_dir(d) {
            for e in rd.flatten() {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}

#[tauri::command]
pub fn voice_get(app: AppHandle, h: State<'_, History>) -> Result<VoiceCfg, String> {
    let dir = models_dir(&app)?;
    let mut models = Vec::new();
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for e in rd.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if valid_whisper_name(&name) {
                models.push(WhisperModelFile { name, size: e.metadata().map(|m| m.len()).unwrap_or(0) });
            }
        }
    }
    models.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(VoiceCfg { whisper_exe: setting(&h, "voice.whisper_exe"), whisper_model: setting(&h, "voice.whisper_model"), models })
}

#[tauri::command]
pub fn voice_set(h: State<'_, History>, whisper_exe: String, whisper_model: String) -> Result<(), String> {
    let exe = whisper_exe.trim().trim_matches('"').to_string();
    if !exe.is_empty() {
        let low = exe.to_lowercase();
        let name = Path::new(&low).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        if !(name.contains("whisper") || name == "main.exe") || !(low.ends_with(".exe")) || !Path::new(&exe).is_file() {
            return Err("Укажите существующий файл whisper-cli.exe из сборки whisper.cpp".into());
        }
    }
    let model = whisper_model.trim().to_string();
    if !model.is_empty() && !valid_whisper_name(&model) {
        return Err("Некорректное имя модели whisper".into());
    }
    let e = |e: rusqlite::Error| e.to_string();
    h.set_setting("voice.whisper_exe", &exe).map_err(e)?;
    h.set_setting("voice.whisper_model", &model).map_err(e)?;
    Ok(())
}

#[tauri::command]
pub fn voice_model_delete(app: AppHandle, name: String) -> Result<(), String> {
    if !valid_whisper_name(&name) {
        return Err("Некорректное имя файла".into());
    }
    let p = models_dir(&app)?.join(&name);
    std::fs::remove_file(&p).map_err(|e| format!("Не удалось удалить файл: {e}"))?;
    let mut side = p.as_os_str().to_owned();
    side.push(".sha256");
    let _ = std::fs::remove_file(PathBuf::from(side));
    Ok(())
}

fn valid_lang(l: &str) -> bool {
    l == "auto" || (l.len() >= 2 && l.len() <= 5 && l.chars().all(|c| c.is_ascii_alphabetic() || c == '-'))
}

/// Список установленных в Windows распознавателей речи (культуры, например ru-RU, en-US).
#[tauri::command]
pub async fn voice_recognizers() -> Result<Vec<String>, String> {
    #[cfg(not(windows))]
    {
        return Ok(vec![]);
    }
    #[cfg(windows)]
    {
        let script = "try { Add-Type -AssemblyName System.Speech; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | ForEach-Object { $_.Culture.Name } } catch { exit 2 }";
        let r = tokio::task::spawn_blocking(move || run_with_timeout(powershell(script), 20)).await.map_err(|e| e.to_string())??;
        if !r.ok {
            return Ok(vec![]);
        }
        Ok(r.stdout.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
    }
}

fn clean_transcript(s: &str) -> String {
    let re = Regex::new(r"\[[A-Za-z_ ]+\]|\([A-Za-z_ ]+\)").unwrap();
    let t = re.replace_all(s, " ");
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Распознавание. `engine`: "windows" | "whisper". `lang`: "ru", "en", "auto" и т. п.
#[tauri::command]
pub async fn voice_transcribe(app: AppHandle, engine: String, lang: String, wav_b64: String) -> Result<String, String> {
    if !valid_lang(&lang) {
        return Err("Некорректный язык".into());
    }
    if wav_b64.len() > 40_000_000 {
        return Err("Запись слишком длинная".into());
    }
    let wav = STANDARD.decode(wav_b64.as_bytes()).map_err(|_| "Повреждённые аудиоданные".to_string())?;
    if wav.len() < 1000 || &wav[..4] != b"RIFF" {
        return Err("Запись пустая или в неверном формате".into());
    }
    let dir = tmp_dir(&app)?;
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let file = dir.join(format!("rec_{}_{}.wav", std::process::id(), nanos));
    std::fs::write(&file, &wav).map_err(|e| format!("Не удалось записать временный файл: {e}"))?;
    let result = match engine.as_str() {
        "windows" => transcribe_windows(&file, &lang).await,
        "whisper" => {
            let h = app.state::<History>();
            let exe = setting(&h, "voice.whisper_exe");
            let model = setting(&h, "voice.whisper_model");
            drop(h);
            let mp = if model.is_empty() { PathBuf::new() } else { models_dir(&app)?.join(&model) };
            transcribe_whisper(&file, &lang, &exe, &mp).await
        }
        _ => Err("Неизвестный движок распознавания".into()),
    };
    let _ = std::fs::remove_file(&file); // аудио не сохраняется
    result.map(|t| clean_transcript(&t))
}

async fn transcribe_windows(file: &Path, lang: &str) -> Result<String, String> {
    #[cfg(not(windows))]
    {
        let _ = (file, lang);
        return Err("Встроенное распознавание доступно только в Windows".into());
    }
    #[cfg(windows)]
    {
        let lang = if lang == "auto" { "ru".to_string() } else { lang.to_string() };
        let path = file.display().to_string().replace('\'', "''");
        let script = format!(
            "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; \
             try {{ Add-Type -AssemblyName System.Speech }} catch {{ [Console]::Error.WriteLine('NO_SPEECH'); exit 3 }}; \
             $ci=$null; foreach($r in [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()){{ if($r.Culture.Name -like '{lang}*'){{ $ci=$r.Culture; break }} }}; \
             if(-not $ci){{ [Console]::Error.WriteLine('NO_RECOGNIZER'); exit 4 }}; \
             $e=New-Object System.Speech.Recognition.SpeechRecognitionEngine($ci); $e.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar)); \
             $e.SetInputToWaveFile('{path}'); $o=@(); while($true){{ $res=$e.Recognize(); if($null -eq $res){{ break }}; $o+=$res.Text }}; $e.Dispose(); Write-Output ($o -join ' ')"
        );
        let r = tokio::task::spawn_blocking(move || run_with_timeout(powershell(&script), 90)).await.map_err(|e| e.to_string())??;
        if !r.ok {
            if r.stderr.contains("NO_RECOGNIZER") {
                return Err(format!("В Windows не установлен распознаватель речи для языка «{lang}». Откройте Параметры → Время и язык → Язык и регион → добавьте язык с распознаванием речи, либо используйте whisper.cpp в настройках голоса."));
            }
            return Err(format!("Встроенное распознавание не сработало: {}", r.stderr.chars().take(200).collect::<String>()));
        }
        Ok(r.stdout)
    }
}

async fn transcribe_whisper(file: &Path, lang: &str, exe: &str, model: &Path) -> Result<String, String> {
    if exe.is_empty() || !Path::new(exe).is_file() {
        return Err("whisper.cpp не настроен: укажите путь к whisper-cli.exe в настройках голоса".into());
    }
    if model.as_os_str().is_empty() || !model.is_file() {
        return Err("Модель whisper не выбрана или не найдена: скачайте её в настройках голоса".into());
    }
    let (exe, model, file, lang) = (exe.to_string(), model.to_path_buf(), file.to_path_buf(), lang.to_string());
    let threads = std::thread::available_parallelism().map(|n| n.get().min(8)).unwrap_or(4).to_string();
    let r = tokio::task::spawn_blocking(move || {
        let mut c = std::process::Command::new(exe);
        c.arg("-m").arg(&model).arg("-f").arg(&file).args(["-l", &lang, "-nt", "-np", "-t", &threads]);
        run_with_timeout(c, 180)
    })
    .await
    .map_err(|e| e.to_string())??;
    if !r.ok {
        return Err(format!("whisper.cpp завершился с ошибкой: {}", r.stderr.lines().last().unwrap_or("").chars().take(200).collect::<String>()));
    }
    Ok(r.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names() {
        assert!(valid_whisper_name("ggml-base.bin"));
        assert!(valid_whisper_name("ggml-small-q5_1.bin"));
        assert!(!valid_whisper_name("../ggml-base.bin"));
        assert!(!valid_whisper_name("base.bin"));
        assert!(!valid_whisper_name("ggml-x.gguf"));
    }
    #[test]
    fn lang() {
        assert!(valid_lang("ru") && valid_lang("en-US") && valid_lang("auto"));
        assert!(!valid_lang("ru'; calc") && !valid_lang(""));
    }
    #[test]
    fn clean() {
        assert_eq!(clean_transcript(" [BLANK_AUDIO]  привет   мир (music) "), "привет мир");
    }
}
