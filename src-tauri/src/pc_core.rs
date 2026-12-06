//! Кастомизация Windows: чистая логика без доступа к системе (поэтому покрыта тестами).
//! Каталог поддерживаемых настроек (только HKCU, без прав администратора), проверка значений по версии
//! Windows, разбор вывода `reg query`, расчёт отличий. ИИ и интерфейс выбирают только настройки из этого
//! каталога и только допустимые значения: произвольных ключей реестра и команд нет.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Choice, // DWORD из списка допустимых значений
    Color,  // цвет акцента (DWORD ABGR)
    Image,  // путь к файлу обоев (REG_SZ)
}

pub struct Def {
    pub id: &'static str,
    pub group: &'static str,
    pub label: &'static str,
    pub note: &'static str,
    pub key: &'static str, // относительно HKCU
    pub name: &'static str,
    pub kind: Kind,
    pub min_build: u32,
    pub choices: &'static [(u32, &'static str)],
    pub default: Option<u32>,
    pub explorer: bool, // для заметного эффекта нужен перезапуск Проводника
}

const PERS: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
const ADV: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced";
const ACCENT: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\Accent";
const DESK: &str = r"Control Panel\Desktop";
const ON_OFF: &[(u32, &str)] = &[(0, "Выкл"), (1, "Вкл")];
const LIGHT_DARK: &[(u32, &str)] = &[(0, "Тёмная"), (1, "Светлая")];

pub const WIN10_1607: u32 = 14393;
pub const WIN10_1903: u32 = 18362;
pub const WIN11: u32 = 22000;

pub const DEFS: &[Def] = &[
    Def { id: "apps_light", group: "Цвета и тема", label: "Тема приложений", note: "Светлая или тёмная тема в приложениях Windows.", key: PERS, name: "AppsUseLightTheme", kind: Kind::Choice, min_build: WIN10_1607, choices: LIGHT_DARK, default: Some(1), explorer: false },
    Def { id: "system_light", group: "Цвета и тема", label: "Тема системы", note: "Панель задач, меню «Пуск» и центр уведомлений. Требуется Windows 10 1903 или новее.", key: PERS, name: "SystemUsesLightTheme", kind: Kind::Choice, min_build: WIN10_1903, choices: LIGHT_DARK, default: Some(1), explorer: false },
    Def { id: "transparency", group: "Цвета и тема", label: "Эффекты прозрачности", note: "Полупрозрачные окна и панели.", key: PERS, name: "EnableTransparency", kind: Kind::Choice, min_build: WIN10_1607, choices: ON_OFF, default: Some(1), explorer: false },
    Def { id: "accent_surfaces", group: "Цвета и тема", label: "Акцентный цвет на панели задач и «Пуск»", note: "Показывать цвет акцента на панели задач и в меню «Пуск» (работает при тёмной теме системы).", key: PERS, name: "ColorPrevalence", kind: Kind::Choice, min_build: WIN10_1607, choices: ON_OFF, default: Some(0), explorer: false },
    Def { id: "accent", group: "Цвета и тема", label: "Цвет акцента", note: "Основной цвет акцента. Оттенки палитры полностью обновятся после повторного входа в систему.", key: r"Software\Microsoft\Windows\DWM", name: "AccentColor", kind: Kind::Color, min_build: WIN10_1607, choices: &[], default: None, explorer: false },
    Def { id: "wallpaper", group: "Обои", label: "Обои рабочего стола", note: "Файл JPG, PNG или BMP. Предыдущие обои сохраняются в резервной копии.", key: DESK, name: "Wallpaper", kind: Kind::Image, min_build: WIN10_1607, choices: &[], default: None, explorer: false },
    Def { id: "taskbar_align", group: "Панель задач", label: "Расположение значков", note: "Только Windows 11.", key: ADV, name: "TaskbarAl", kind: Kind::Choice, min_build: WIN11, choices: &[(0, "Слева"), (1, "По центру")], default: Some(1), explorer: true },
    Def { id: "search_box", group: "Панель задач", label: "Поиск на панели задач", note: "Набор вариантов зависит от версии Windows.", key: r"Software\Microsoft\Windows\CurrentVersion\Search", name: "SearchboxTaskbarMode", kind: Kind::Choice, min_build: WIN10_1607, choices: &[(0, "Скрыт"), (1, "Значок"), (2, "Строка поиска"), (3, "Значок и подпись")], default: None, explorer: true },
    Def { id: "task_view", group: "Панель задач", label: "Кнопка представления задач", note: "Кнопка переключения рабочих столов.", key: ADV, name: "ShowTaskViewButton", kind: Kind::Choice, min_build: WIN10_1607, choices: ON_OFF, default: Some(1), explorer: true },
    Def { id: "file_ext", group: "Проводник", label: "Расширения файлов", note: "Показывать расширения (.txt, .jpg) в именах файлов.", key: ADV, name: "HideFileExt", kind: Kind::Choice, min_build: WIN10_1607, choices: &[(1, "Скрывать"), (0, "Показывать")], default: Some(1), explorer: true },
    Def { id: "hidden_files", group: "Проводник", label: "Скрытые файлы", note: "Показывать скрытые файлы и папки.", key: ADV, name: "Hidden", kind: Kind::Choice, min_build: WIN10_1607, choices: &[(2, "Не показывать"), (1, "Показывать")], default: Some(2), explorer: true },
];

pub fn def(id: &str) -> Option<&'static Def> {
    DEFS.iter().find(|d| d.id == id)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", content = "v")]
pub enum Val {
    Dword(u32),
    Str(String),
}

/// Снимок одного значения реестра (None — значения не было).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    pub key: String,
    pub name: String,
    pub val: Option<Val>,
}

/// Что именно нужно записать для настройки: основное значение и связанные.
pub type Target = (String, String, Val);

/// Поддерживается ли настройка в этой сборке Windows (None — поддерживается, иначе причина).
pub fn unsupported_reason(d: &Def, build: u32) -> Option<String> {
    if build < d.min_build {
        let v = if d.min_build >= WIN11 { "Windows 11" } else if d.min_build >= WIN10_1903 { "Windows 10 версии 1903 или новее" } else { "Windows 10 версии 1607 или новее" };
        Some(format!("Недоступно в вашей версии Windows (нужна {v})"))
    } else {
        None
    }
}

pub fn windows_name(build: u32) -> &'static str {
    if build >= WIN11 { "Windows 11" } else if build >= 10240 { "Windows 10" } else { "Неподдерживаемая версия Windows" }
}

/// `#rrggbb` → ABGR DWORD (0xFFBBGGRR), как хранит DWM.
pub fn color_to_abgr(hex: &str) -> Option<u32> {
    let h = hex.trim().trim_start_matches('#');
    if h.len() != 6 || !h.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let n = u32::from_str_radix(h, 16).ok()?;
    let (r, g, b) = ((n >> 16) & 0xFF, (n >> 8) & 0xFF, n & 0xFF);
    Some(0xFF00_0000 | (b << 16) | (g << 8) | r)
}

pub fn abgr_to_color(v: u32) -> String {
    format!("#{:02x}{:02x}{:02x}", v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF)
}

/// Путь к обоям: абсолютный путь Windows к изображению без опасных символов.
pub fn valid_image_path(p: &str) -> bool {
    let low = p.to_lowercase();
    let ext_ok = [".jpg", ".jpeg", ".png", ".bmp"].iter().any(|e| low.ends_with(e));
    let b = p.as_bytes();
    let absolute = (b.len() > 3 && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/') && b[0].is_ascii_alphabetic()) || p.starts_with(r"\\");
    ext_ok && absolute && p.len() <= 260 && !p.contains("..") && !p.chars().any(|c| c.is_control() || "\"<>|*?".contains(c))
}

/// Приводит запрошенное значение к целям записи в реестр, проверяя допустимость.
pub fn plan(id: &str, value: Option<u32>, text: Option<&str>, build: u32) -> Result<(&'static Def, Vec<Target>), String> {
    let d = def(id).ok_or_else(|| format!("Настройка «{id}» не поддерживается"))?;
    if let Some(why) = unsupported_reason(d, build) {
        return Err(format!("{}: {why}", d.label));
    }
    let k = d.key.to_string();
    let n = d.name.to_string();
    let targets = match d.kind {
        Kind::Choice => {
            let v = value.ok_or_else(|| format!("{}: не указано значение", d.label))?;
            if !d.choices.iter().any(|(c, _)| *c == v) {
                return Err(format!("{}: недопустимое значение {v}", d.label));
            }
            vec![(k, n, Val::Dword(v))]
        }
        Kind::Color => {
            let c = color_to_abgr(text.unwrap_or("")).ok_or_else(|| format!("{}: цвет должен быть в формате #rrggbb", d.label))?;
            vec![
                (k, n, Val::Dword(c)),
                (ACCENT.into(), "AccentColorMenu".into(), Val::Dword(c)),
                (ACCENT.into(), "StartColorMenu".into(), Val::Dword(c)),
            ]
        }
        Kind::Image => {
            let p = text.unwrap_or("").trim();
            if !valid_image_path(p) {
                return Err(format!("{}: нужен полный путь к файлу JPG, PNG или BMP (например, C:\\Users\\Имя\\Pictures\\фон.jpg)", d.label));
            }
            vec![
                (k, n, Val::Str(p.to_string())),
                (DESK.into(), "WallpaperStyle".into(), Val::Str("10".into())), // «Заполнить»
                (DESK.into(), "TileWallpaper".into(), Val::Str("0".into())),
            ]
        }
    };
    Ok((d, targets))
}

/// Разбирает вывод `reg query <key> /v <name>`. Имя сравнивается целиком (AccentColor ≠ AccentColorMenu).
pub fn parse_reg_query(out: &str, name: &str) -> Option<Val> {
    for line in out.lines() {
        let t = line.trim();
        let mut parts = t.split_whitespace();
        let (Some(n), Some(ty)) = (parts.next(), parts.next()) else { continue };
        if n != name {
            continue;
        }
        // данные — всё после типа (внутри пути могут быть пробелы)
        let data = t[n.len()..].trim_start()[ty.len()..].trim();
        return match ty {
            "REG_DWORD" => u32::from_str_radix(data.trim_start_matches("0x").trim_start_matches("0X"), 16).ok().map(Val::Dword),
            "REG_SZ" => Some(Val::Str(data.to_string())),
            _ => None,
        };
    }
    None
}

/// Номер сборки из значения CurrentBuild.
pub fn parse_build(out: &str) -> Option<u32> {
    match parse_reg_query(out, "CurrentBuild")? {
        Val::Str(s) => s.trim().parse().ok(),
        Val::Dword(n) => Some(n),
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ChangeView {
    pub id: String,
    pub label: String,
    pub from: String,
    pub to: String,
}

/// Человекочитаемое значение настройки.
pub fn show(d: &Def, v: &Option<Val>) -> String {
    match (v, d.kind) {
        (None, _) => "по умолчанию".into(),
        (Some(Val::Dword(n)), Kind::Choice) => d.choices.iter().find(|(c, _)| c == n).map(|(_, l)| l.to_string()).unwrap_or_else(|| n.to_string()),
        (Some(Val::Dword(n)), Kind::Color) => abgr_to_color(*n),
        (Some(Val::Str(s)), _) => s.clone(),
        (Some(Val::Dword(n)), _) => n.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_unique_and_choices_sane() {
        let mut ids: Vec<_> = DEFS.iter().map(|d| d.id).collect();
        ids.sort();
        let n = ids.len();
        ids.dedup();
        assert_eq!(n, ids.len());
        for d in DEFS {
            if d.kind == Kind::Choice {
                assert!(!d.choices.is_empty(), "{}", d.id);
                if let Some(df) = d.default {
                    assert!(d.choices.iter().any(|(c, _)| *c == df), "default of {}", d.id);
                }
            }
        }
    }

    #[test]
    fn colors() {
        assert_eq!(color_to_abgr("#ff0000"), Some(0xFF0000FF));
        assert_eq!(color_to_abgr("00ff00"), Some(0xFF00FF00));
        assert_eq!(color_to_abgr("#12345"), None);
        assert_eq!(color_to_abgr("#gggggg"), None);
        assert_eq!(abgr_to_color(0xFF0000FF), "#ff0000");
        assert_eq!(abgr_to_color(color_to_abgr("#3a7bd5").unwrap()), "#3a7bd5");
    }

    #[test]
    fn image_paths() {
        assert!(valid_image_path(r"C:\Users\Me\Pictures\bg.jpg"));
        assert!(valid_image_path(r"D:/walls/a.PNG"));
        assert!(!valid_image_path(r"bg.jpg"));
        assert!(!valid_image_path(r"C:\x\..\y.jpg"));
        assert!(!valid_image_path(r"C:\x\bg.exe"));
        assert!(!valid_image_path("C:\\x\\\"bg.jpg"));
    }

    #[test]
    fn parsing_reg_output() {
        let out = "\r\nHKEY_CURRENT_USER\\Software\\X\r\n    AppsUseLightTheme    REG_DWORD    0x1\r\n";
        assert_eq!(parse_reg_query(out, "AppsUseLightTheme"), Some(Val::Dword(1)));
        let out2 = "    AccentColorMenu    REG_DWORD    0xffd47800\n    AccentColor    REG_DWORD    0xff112233\n";
        assert_eq!(parse_reg_query(out2, "AccentColor"), Some(Val::Dword(0xff112233)));
        let sz = "    Wallpaper    REG_SZ    C:\\Users\\Me\\My Pictures\\a b.jpg\n";
        assert_eq!(parse_reg_query(sz, "Wallpaper"), Some(Val::Str(r"C:\Users\Me\My Pictures\a b.jpg".into())));
        assert_eq!(parse_reg_query("", "X"), None);
        assert_eq!(parse_build("    CurrentBuild    REG_SZ    22631\n"), Some(22631));
    }

    #[test]
    fn planning_respects_version_and_values() {
        assert!(plan("taskbar_align", Some(0), None, 19045).is_err()); // Windows 10: недоступно
        assert!(plan("taskbar_align", Some(0), None, 22631).is_ok());
        assert!(plan("apps_light", Some(7), None, 22631).is_err());
        assert!(plan("apps_light", None, None, 22631).is_err());
        assert!(plan("nonexistent", Some(1), None, 22631).is_err());
        assert!(plan("system_light", Some(0), None, 17763).is_err()); // нужна 1903+
        let (_, t) = plan("accent", None, Some("#0078d4"), 22631).unwrap();
        assert_eq!(t.len(), 3);
        let (_, t) = plan("wallpaper", None, Some(r"C:\a\b.png"), 19045).unwrap();
        assert_eq!(t.len(), 3);
        assert!(plan("wallpaper", None, Some("notapath"), 19045).is_err());
    }

    #[test]
    fn display_values() {
        let d = def("apps_light").unwrap();
        assert_eq!(show(d, &Some(Val::Dword(0))), "Тёмная");
        assert_eq!(show(d, &None), "по умолчанию");
        assert_eq!(windows_name(22631), "Windows 11");
        assert_eq!(windows_name(19045), "Windows 10");
    }
}
