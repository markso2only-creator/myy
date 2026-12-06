//! PRISM v18 — Vision: изображения в чате.
//! * Локально: изображение уходит vision-модели Ollama (`images` в /api/chat) — только на этот компьютер.
//! * Облако: только если выбрана облачная модель/резерв и пользователь явно согласился для этой отправки.
//! * OCR: встроенное в Windows распознавание текста (Windows.Media.Ocr), без сети; текст можно отдать любой текстовой модели.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};

use super::config::{self, AiSettings};
use super::vision_core::*;
use super::{ollama, providers, router};
use crate::storage::history::History;
use crate::util::{powershell, run_with_timeout};

#[derive(Deserialize)]
pub struct ImageIn {
    pub name: String,
    pub data: String,          // base64 без префикса data:
    pub thumb: Option<String>, // base64 миниатюры (JPEG)
}

pub struct Prepared {
    pub name: String,
    pub mime: &'static str,
    pub bytes: Vec<u8>,
    pub thumb: Vec<u8>,
}

impl Prepared {
    pub fn b64(&self) -> String {
        STANDARD.encode(&self.bytes)
    }
}

/// Проверка и декодирование изображений из интерфейса: количество, размер, реальный формат по сигнатуре.
pub fn prepare(images: Vec<ImageIn>) -> Result<Vec<Prepared>, String> {
    if images.len() > MAX_IMAGES {
        return Err(format!("Можно прикрепить не больше {MAX_IMAGES} изображений за раз."));
    }
    let mut out = Vec::new();
    for im in images {
        let name = sanitize_name(&im.name);
        if im.data.len() > MAX_BYTES * 4 / 3 + 16 {
            return Err(format!("«{name}»: изображение слишком большое (максимум {} МБ).", MAX_BYTES / 1024 / 1024));
        }
        let bytes = STANDARD.decode(im.data.as_bytes()).map_err(|_| format!("«{name}»: файл повреждён."))?;
        if bytes.len() > MAX_BYTES {
            return Err(format!("«{name}»: изображение слишком большое (максимум {} МБ).", MAX_BYTES / 1024 / 1024));
        }
        let mime = sniff(&bytes).ok_or_else(|| format!("«{name}»: формат не поддерживается. Используйте PNG, JPEG, WebP, GIF или BMP."))?;
        let thumb = im.thumb.as_deref().and_then(|t| STANDARD.decode(t.as_bytes()).ok()).filter(|t| t.len() < 400_000 && sniff(t).is_some()).unwrap_or_default();
        out.push(Prepared { name, mime, bytes, thumb });
    }
    Ok(out)
}

/// Сохраняет вложение к сообщению (в локальной базе истории).
pub fn store(h: &History, message_id: i64, im: &Prepared) -> Result<(), String> {
    h.with_conn(|c| {
        c.execute(
            "INSERT INTO attachments(message_id, name, mime, data, thumb) VALUES(?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![message_id, im.name, im.mime, im.bytes, im.thumb],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    })
}

// ---------- выбор модели ----------
pub struct Target {
    pub cfg: AiSettings,
    pub cloud: bool,
    pub needs_consent: bool,
    pub reason: Option<String>,
}

pub struct VisionErr {
    pub kind: &'static str,
    pub msg: String,
}

fn setting(h: &History, k: &str) -> String {
    h.get_setting(k).ok().flatten().unwrap_or_default()
}

/// Умеет ли модель Ollama принимать изображения: сначала спрашиваем Ollama (capabilities), иначе — по имени.
pub async fn is_vision(host: &str, model: &str) -> bool {
    if let Some(caps) = ollama::show_capabilities(host, model).await {
        return caps.iter().any(|c| c == "vision");
    }
    name_looks_vision(model)
}

const ADVICE: &str = "Скачайте локальную vision-модель (например, gemma3:4b, moondream или minicpm-v:8b) на экране «Модели» — они умеют смотреть на изображения. Либо распознайте текст встроенным OCR и отправьте его обычной модели.";

pub async fn select(h: &History, cfg: AiSettings) -> Result<Target, VisionErr> {
    // Выбрана облачная модель — изображение пойдёт облаку (нужно разрешение и согласие).
    if cfg.remote.is_some() {
        if crate::net::guard_url(&cfg.remote.as_ref().map(|r| r.base_url.clone()).unwrap_or_default()).is_err() {
            return Err(VisionErr { kind: "cloud_blocked", msg: crate::net::OFFLINE_MSG.into() });
        }
        if !router::load(h).cloud_allowed {
            return Err(VisionErr { kind: "cloud_blocked", msg: "Выбрана облачная модель, а облако запрещено в настройках приватности (страница «Роутер»). Выберите локальную vision-модель.".into() });
        }
        let name = providers::display_name(&cfg.model);
        return Ok(Target { cfg, cloud: true, needs_consent: true, reason: Some(format!("Изображение будет отправлено облачному провайдеру: {name}")) });
    }
    if is_vision(&cfg.host, &cfg.model).await {
        return Ok(Target { cfg, cloud: false, needs_consent: false, reason: None });
    }
    // Текущая модель не видит изображений — ищем установленную vision-модель.
    let installed = ollama::installed_models(&cfg.host).await.map_err(|e| VisionErr { kind: "not_running", msg: e.msg })?;
    let preferred = setting(h, "vision.model");
    let mut found: Option<String> = None;
    if !preferred.is_empty() && installed.iter().any(|m| m.name == preferred) {
        found = Some(preferred);
    } else {
        for m in installed.iter().take(12) {
            if is_vision(&cfg.host, &m.name).await {
                found = Some(m.name.clone());
                break;
            }
        }
    }
    if let Some(m) = found {
        let mut c = cfg.clone();
        c.model = m.clone();
        c.remote = None;
        return Ok(Target { cfg: c, cloud: false, needs_consent: false, reason: Some(format!("Для изображения выбрана локальная vision-модель «{m}»")) });
    }
    // Запасной вариант — облачная vision-модель, если пользователь сам её назначил и облако разрешено.
    let cloud_model = setting(h, "vision.cloud_model");
    if !cloud_model.is_empty() && router::load(h).cloud_allowed && !crate::net::is_offline() {
        if let Some(r) = providers::resolve(h, &cloud_model) {
            let mut c = cfg.clone();
            c.model = cloud_model.clone();
            c.remote = Some(r);
            return Ok(Target { cfg: c, cloud: true, needs_consent: true, reason: Some(format!("Изображение будет отправлено облачному провайдеру: {}", providers::display_name(&cloud_model))) });
        }
    }
    Err(VisionErr { kind: "no_vision_model", msg: format!("Ни одна из установленных моделей не умеет работать с изображениями. {ADVICE}") })
}

/// Добавляет изображения к последнему пользовательскому сообщению в запросе.
/// Ollama: поле `images`; облако (OpenAI-совместимо): content-части с data URL.
pub fn attach(messages: &mut Vec<Value>, images: &[Prepared], text: &str, cloud: bool) {
    let Some(last) = messages.iter_mut().rev().find(|m| m["role"] == "user") else { return };
    if cloud {
        let mut parts = vec![json!({ "type": "text", "text": text })];
        for im in images {
            parts.push(json!({ "type": "image_url", "image_url": { "url": format!("data:{};base64,{}", im.mime, im.b64()) } }));
        }
        last["content"] = Value::Array(parts);
    } else {
        last["content"] = json!(text);
        last["images"] = Value::Array(images.iter().map(|i| json!(i.b64())).collect());
    }
}

pub const VISION_HINT: &str = " Пользователь приложил изображение. Опиши и анализируй только то, что реально видно. Текст с изображения цитируй точно, ничего не выдумывай; если что-то не разобрать — скажи об этом.";

// ---------- OCR ----------
fn valid_lang(l: &str) -> bool {
    l == "auto" || (l.len() >= 2 && l.len() <= 8 && l.chars().all(|c| c.is_ascii_alphabetic() || c == '-'))
}

/// Встроенный OCR Windows. Возвращает распознанный текст (пустая строка — текста не найдено).
pub async fn ocr_bytes(app: &AppHandle, bytes: &[u8], mime: &str, lang: &str) -> Result<String, String> {
    #[cfg(not(windows))]
    {
        let _ = (app, bytes, mime, lang);
        return Err("Встроенное распознавание текста доступно только в Windows.".into());
    }
    #[cfg(windows)]
    {
        if !valid_lang(lang) {
            return Err("Некорректный язык OCR".into());
        }
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("voice_tmp");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let file = dir.join(format!("ocr_{}_{}.{}", std::process::id(), nanos, ext_for(mime)));
        std::fs::write(&file, bytes).map_err(|e| format!("Не удалось записать временный файл: {e}"))?;
        let path = file.display().to_string().replace('\'', "''");
        let script = format!(
            "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; \
             Add-Type -AssemblyName System.Runtime.WindowsRuntime; \
             $null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]; \
             $null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]; \
             $null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics,ContentType=WindowsRuntime]; \
             $null=[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]; \
             $asTask=([System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object{{ $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' }})[0]; \
             function Await($t,$rt){{ $m=$asTask.MakeGenericMethod($rt); $n=$m.Invoke($null,@($t)); $null=$n.Wait(-1); $n.Result }}; \
             $f=Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync('{path}')) ([Windows.Storage.StorageFile]); \
             $s=Await ($f.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream]); \
             $d=Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder]); \
             $b=Await ($d.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap]); \
             $e=$null; if('{lang}' -ne 'auto'){{ $l=New-Object Windows.Globalization.Language('{lang}'); if([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($l)){{ $e=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($l) }} }}; \
             if($null -eq $e){{ $e=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }}; \
             if($null -eq $e){{ [Console]::Error.WriteLine('NO_OCR'); exit 4 }}; \
             $r=Await ($e.RecognizeAsync($b)) ([Windows.Media.Ocr.OcrResult]); Write-Output $r.Text"
        );
        let res = tokio::task::spawn_blocking(move || run_with_timeout(powershell(&script), 60)).await.map_err(|e| e.to_string());
        let _ = std::fs::remove_file(&file);
        let r = res??;
        if !r.ok {
            if r.stderr.contains("NO_OCR") {
                return Err("В Windows нет языка с поддержкой распознавания текста. Добавьте язык в Параметры → Время и язык → Язык и регион (компонент «Распознавание текста»).".into());
            }
            return Err(format!("Не удалось распознать текст: {}", r.stderr.lines().next().unwrap_or("").chars().take(200).collect::<String>()));
        }
        Ok(clean_ocr(&r.stdout))
    }
}

/// OCR одного изображения из интерфейса (кнопка «Распознать текст»).
#[tauri::command]
pub async fn vision_ocr(app: AppHandle, image: ImageIn, lang: String) -> Result<String, String> {
    let mut v = prepare(vec![image])?;
    let im = v.remove(0);
    ocr_bytes(&app, &im.bytes, im.mime, &lang).await
}

// ---------- вложения в истории ----------
#[derive(Serialize)]
pub struct AttachmentMeta {
    pub id: i64,
    pub message_id: i64,
    pub name: String,
    pub mime: String,
    pub thumb: String, // base64 JPEG
}

#[tauri::command]
pub fn attachments_for(h: State<'_, History>, conversation_id: i64) -> Result<Vec<AttachmentMeta>, String> {
    h.with_conn(|c| {
        let mut st = c
            .prepare("SELECT a.id, a.message_id, a.name, a.mime, COALESCE(a.thumb, x'') FROM attachments a JOIN messages m ON m.id = a.message_id WHERE m.conversation_id = ?1 ORDER BY a.id")
            .map_err(|e| e.to_string())?;
        let rows = st
            .query_map([conversation_id], |r| {
                let t: Vec<u8> = r.get(4)?;
                Ok(AttachmentMeta { id: r.get(0)?, message_id: r.get(1)?, name: r.get(2)?, mime: r.get(3)?, thumb: STANDARD.encode(t) })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    })
}

#[derive(Serialize)]
pub struct AttachmentFull {
    pub mime: String,
    pub data: String,
}

#[tauri::command]
pub fn attachment_full(h: State<'_, History>, id: i64) -> Result<AttachmentFull, String> {
    h.with_conn(|c| {
        c.query_row("SELECT mime, data FROM attachments WHERE id = ?1", [id], |r| {
            let d: Vec<u8> = r.get(1)?;
            Ok(AttachmentFull { mime: r.get(0)?, data: STANDARD.encode(d) })
        })
        .map_err(|e| e.to_string())
    })
}

// ---------- план и настройки ----------
#[derive(Serialize)]
pub struct Plan {
    pub target: String, // local | cloud | none
    pub model: String,
    pub reason: String,
    pub needs_consent: bool,
    pub ocr_available: bool,
}

/// Куда уйдёт изображение при отправке — интерфейс показывает это (и запрашивает согласие для облака) ДО отправки.
#[tauri::command]
pub async fn vision_plan(app: AppHandle) -> Result<Plan, String> {
    let cfg = config::load(&app.state::<History>());
    if cfg.model.trim().is_empty() {
        return Ok(Plan { target: "none".into(), model: String::new(), reason: "Не выбрана модель. Откройте «Модели» и выберите vision-модель.".into(), needs_consent: false, ocr_available: cfg!(windows) });
    }
    let sel = select(&app.state::<History>(), cfg).await;
    Ok(match sel {
        Ok(t) => Plan { target: if t.cloud { "cloud" } else { "local" }.into(), model: providers::display_name(&t.cfg.model), reason: t.reason.unwrap_or_default(), needs_consent: t.needs_consent, ocr_available: cfg!(windows) },
        Err(e) => Plan { target: "none".into(), model: String::new(), reason: e.msg, needs_consent: false, ocr_available: cfg!(windows) },
    })
}

#[derive(Serialize)]
pub struct VisionCfg {
    pub model: String,
    pub cloud_model: String,
    pub installed_vision: Vec<String>,
}

#[tauri::command]
pub async fn vision_get(app: AppHandle) -> Result<VisionCfg, String> {
    let cfg = config::load(&app.state::<History>());
    let (model, cloud_model) = {
        let h = app.state::<History>();
        (setting(&h, "vision.model"), setting(&h, "vision.cloud_model"))
    };
    let mut vis = Vec::new();
    if let Ok(list) = ollama::installed_models(&cfg.host).await {
        for m in list.iter().take(30) {
            if is_vision(&cfg.host, &m.name).await {
                vis.push(m.name.clone());
            }
        }
    }
    Ok(VisionCfg { model, cloud_model, installed_vision: vis })
}

#[tauri::command]
pub fn vision_set(h: State<'_, History>, model: String, cloud_model: String) -> Result<(), String> {
    let (model, cloud_model) = (model.trim().to_string(), cloud_model.trim().to_string());
    if !cloud_model.is_empty() && providers::resolve(&h, &cloud_model).is_none() {
        return Err("Облачная модель не найдена среди подключённых провайдеров".into());
    }
    let e = |e: rusqlite::Error| e.to_string();
    h.set_setting("vision.model", &model).map_err(e)?;
    h.set_setting("vision.cloud_model", &cloud_model).map_err(e)?;
    Ok(())
}
