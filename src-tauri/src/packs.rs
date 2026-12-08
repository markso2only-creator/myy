//! Наборы курсоров и звуков из папки пользователя. До первого изменения ветка реестра сохраняется в .reg.
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const CURSORS: [&str; 15] = ["Arrow", "Help", "AppStarting", "Wait", "Crosshair", "IBeam", "NWPen", "No", "SizeNS", "SizeWE", "SizeNWSE", "SizeNESW", "SizeAll", "UpArrow", "Hand"];
const SOUNDS: [&str; 7] = [".Default", "SystemAsterisk", "SystemExclamation", "SystemHand", "SystemNotification", "DeviceConnect", "DeviceDisconnect"];

fn root(kind: &str) -> Result<&'static str, String> {
    match kind {
        "cursors" => Ok(r"HKCU\Control Panel\Cursors"),
        "sounds" => Ok(r"HKCU\AppEvents\Schemes\Apps\.Default"),
        _ => Err("Неизвестный тип набора".into()),
    }
}

/// Имя файла без расширения задаёт роль: Arrow.cur, SystemHand.wav, Default.wav.
fn role(kind: &str, file: &Path) -> Option<&'static str> {
    let stem = file.file_stem()?.to_str()?;
    let ext = file.extension()?.to_str()?.to_ascii_lowercase();
    let (names, ok): (&[&'static str], bool) = if kind == "cursors" {
        (&CURSORS, ext == "cur" || ext == "ani")
    } else {
        (&SOUNDS, ext == "wav")
    };
    names.iter().copied().find(|n| ok && n.trim_start_matches('.').eq_ignore_ascii_case(stem))
}

fn valid_content(kind: &str, d: &[u8]) -> bool {
    let riff = |tag: &[u8]| d.len() > 12 && d.starts_with(b"RIFF") && &d[8..12] == tag;
    if kind == "cursors" {
        d.starts_with(&[0, 0, 2, 0]) || riff(b"ACON")
    } else {
        riff(b"WAVE")
    }
}

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map(|d| d.join("packs")).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn reload_cursors() {
    #[link(name = "user32")]
    extern "system" {
        fn SystemParametersInfoW(action: u32, param: u32, data: *mut core::ffi::c_void, flags: u32) -> i32;
    }
    // SPI_SETCURSORS: перечитать курсоры без выхода из системы.
    unsafe { SystemParametersInfoW(0x0057, 0, std::ptr::null_mut(), 0) };
}

#[cfg(not(windows))]
fn reload_cursors() {}

fn import(file: &Path) -> Result<(), String> {
    crate::pc::reg(&["import", &file.to_string_lossy()]).map(|_| ())
}

#[tauri::command]
pub fn pack_apply(app: AppHandle, kind: String, folder: String) -> Result<usize, String> {
    let key = root(&kind)?;
    let mut found = Vec::new();
    for entry in std::fs::read_dir(folder.trim()).map_err(|e| format!("Папка не читается: {e}"))? {
        let path = entry.map_err(|e| e.to_string())?.path();
        let Some(name) = role(&kind, &path) else { continue };
        let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        if !meta.is_file() || meta.len() > 5 * 1024 * 1024 {
            return Err(format!("Файл больше 5 МБ или не файл: {}", path.display()));
        }
        let data = std::fs::read(&path).map_err(|e| e.to_string())?;
        if !valid_content(&kind, &data) {
            return Err(format!("Неверный формат: {}", path.display()));
        }
        found.push((name, path, data));
    }
    if found.is_empty() {
        return Err("В папке нет подходящих файлов".into());
    }
    // Новая папка на каждое применение: действующие файлы не перезаписываются.
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_millis();
    let base = dir(&app)?;
    let store = base.join(format!("{kind}-{stamp}"));
    std::fs::create_dir_all(&store).map_err(|e| e.to_string())?;
    let backup = base.join(format!("{kind}-original.reg"));
    if !backup.exists() {
        crate::pc::reg(&["export", key, &backup.to_string_lossy(), "/y"])?;
    }
    let before = store.join("before.reg");
    crate::pc::reg(&["export", key, &before.to_string_lossy(), "/y"])?;
    let write = || -> Result<(), String> {
        for (name, path, data) in &found {
            let target = store.join(path.file_name().ok_or("Нет имени файла")?);
            std::fs::write(&target, data).map_err(|e| e.to_string())?;
            let target = target.to_string_lossy();
            if kind == "cursors" {
                crate::pc::reg(&["add", key, "/v", name, "/t", "REG_EXPAND_SZ", "/d", &target, "/f"])?;
            } else {
                let event = format!(r"{key}\{name}\.Current");
                crate::pc::reg(&["add", &event, "/ve", "/t", "REG_SZ", "/d", &target, "/f"])?;
            }
        }
        Ok(())
    };
    let result = write();
    if let Err(e) = result {
        import(&before).map_err(|r| format!("{e}; откат не удался: {r}"))?;
        return Err(format!("{e}. Изменения отменены."));
    }
    if kind == "cursors" {
        reload_cursors();
    }
    Ok(found.len())
}

#[tauri::command]
pub fn pack_restore(app: AppHandle, kind: String) -> Result<(), String> {
    root(&kind)?;
    let backup = dir(&app)?.join(format!("{kind}-original.reg"));
    if !backup.exists() {
        return Err("PRISM ещё ничего здесь не менял".into());
    }
    import(&backup)?;
    if kind == "cursors" {
        reload_cursors();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roles_and_formats() {
        assert_eq!(role("cursors", Path::new("arrow.CUR")), Some("Arrow"));
        assert_eq!(role("sounds", Path::new("default.wav")), Some(".Default"));
        assert_eq!(role("cursors", Path::new("arrow.exe")), None);
        assert!(valid_content("sounds", b"RIFF0000WAVEfmt "));
        assert!(!valid_content("cursors", b"MZ"));
        assert!(root("other").is_err());
    }
}
