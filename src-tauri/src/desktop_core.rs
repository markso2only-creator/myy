//! PRISM v19 — ядро безопасности Desktop Agent (чистые функции без Tauri; тестируются отдельно).
//! Принципы: файловые действия только внутри разрешённых папок, всё изменяющее — с подтверждением,
//! опасное (удаление, перезапись, команды, закрытие окон, система) — подтверждается всегда.

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Risk {
    Safe,
    Modify,
    Danger,
}

impl Risk {
    pub fn as_str(self) -> &'static str {
        match self {
            Risk::Safe => "safe",
            Risk::Modify => "modify",
            Risk::Danger => "danger",
        }
    }
}

/// Уровень риска действия. `exists` — цель уже существует (перезапись/замена), `known_app` — приложение из встроенного списка.
pub fn risk(tool: &str, exists: bool, known_app: bool, sub: &str) -> Risk {
    match tool {
        "list_dir" | "read_file" | "search_files" | "file_info" | "list_windows" => Risk::Safe,
        "create_dir" | "copy" | "move" | "write_file" => {
            if exists && tool != "create_dir" {
                Risk::Danger
            } else {
                Risk::Modify
            }
        }
        "replace_in_file" | "open_path" => Risk::Modify,
        "open_app" => {
            if known_app {
                Risk::Modify
            } else {
                Risk::Danger
            }
        }
        "window" => {
            if sub == "close" {
                Risk::Danger
            } else {
                Risk::Modify
            }
        }
        _ => Risk::Danger, // delete, run_command, system и всё неизвестное
    }
}

/// Нужно ли спрашивать пользователя. Опасное — всегда; изменяющее — если не включено автовыполнение безопасных изменений.
pub fn needs_confirm(r: Risk, auto_modify: bool) -> bool {
    match r {
        Risk::Safe => false,
        Risk::Modify => !auto_modify,
        Risk::Danger => true,
    }
}

// ---------- пути ----------
pub fn strip_verbatim(s: &str) -> String {
    let t = s.replace('\\', "/");
    t.strip_prefix("//?/").map(str::to_string).unwrap_or(t)
}

/// Компоненты пути без регистра, с разрешением `.` и `..` (лексически).
pub fn norm(s: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for c in strip_verbatim(s).split('/') {
        match c {
            "" | "." => {}
            ".." => {
                out.pop();
            }
            x => out.push(x.to_lowercase()),
        }
    }
    out
}

pub fn within(path: &str, root: &str) -> bool {
    let (p, r) = (norm(path), norm(root));
    !r.is_empty() && p.len() >= r.len() && p[..r.len()] == r[..]
}

/// Путь внутри хотя бы одной разрешённой папки; запрещены альтернативные потоки NTFS (`file:stream`).
pub fn allowed(path: &str, roots: &[String]) -> bool {
    let n = norm(path);
    if n.iter().skip(1).any(|c| c.contains(':')) || n.iter().any(|c| c.contains('?') || c.contains('*') || c.contains('<') || c.contains('>') || c.contains('|') || c.contains('"')) {
        return false;
    }
    roots.iter().any(|r| within(path, r))
}

/// Сама разрешённая папка (её нельзя удалять/переименовывать).
pub fn is_root_itself(path: &str, roots: &[String]) -> bool {
    let n = norm(path);
    roots.iter().any(|r| norm(r) == n)
}

/// Файлы, которые агент не создаёт (исполняемые и скриптовые).
pub fn blocked_ext(name: &str) -> bool {
    let n = name.to_lowercase();
    let ext = n.rsplit('.').next().unwrap_or("");
    n.contains('.') && ["exe", "dll", "bat", "cmd", "com", "msi", "scr", "ps1", "psm1", "vbs", "vbe", "wsf", "reg", "lnk", "jar", "hta", "cpl", "sys", "pif"].contains(&ext)
}

/// Подстановки: `~`, `%USERPROFILE%`, `{Desktop}`, `{Documents}`, `{Downloads}`.
pub fn expand_alias(s: &str, home: &str, desktop: &str, docs: &str, downloads: &str) -> String {
    let mut t = s.to_string();
    for (k, v) in [("{Desktop}", desktop), ("{Documents}", docs), ("{Downloads}", downloads), ("%USERPROFILE%", home), ("%userprofile%", home)] {
        t = t.replace(k, v);
    }
    if t == "~" {
        t = home.to_string();
    } else if let Some(r) = t.strip_prefix("~/").or_else(|| t.strip_prefix("~\\")) {
        t = format!("{home}/{r}");
    }
    t
}

// ---------- команды ----------
/// Причина запрета команды PowerShell (даже с подтверждением): обход ограничений Windows и разрушительные операции.
pub fn command_block_reason(cmd: &str) -> Option<&'static str> {
    let c = cmd.to_lowercase();
    let rules: [(&str, &str); 22] = [
        ("executionpolicy", "изменение/обход политики выполнения скриптов"),
        ("-verb runas", "запуск с повышением прав"),
        ("runas ", "запуск с повышением прав"),
        ("set-mppreference", "изменение настроек Защитника Windows"),
        ("disable-windowsoptionalfeature", "отключение компонентов Windows"),
        ("diskpart", "операции с дисками"),
        ("format-volume", "форматирование тома"),
        ("format ", "форматирование"),
        ("bcdedit", "изменение загрузчика"),
        ("vssadmin", "удаление теневых копий"),
        ("cipher /w", "затирание диска"),
        ("reg delete", "удаление ключей реестра"),
        ("hklm:", "изменение системного реестра"),
        ("enablelua", "отключение UAC"),
        ("net user", "управление учётными записями"),
        ("takeown", "захват владения файлами"),
        ("icacls", "изменение прав доступа"),
        ("sc delete", "удаление служб"),
        ("remove-item -path c:\\windows", "удаление системных файлов"),
        ("invoke-expression", "динамическое выполнение кода"),
        ("downloadstring", "загрузка и выполнение кода из сети"),
        ("-encodedcommand", "скрытая команда"),
    ];
    rules.iter().find(|(k, _)| c.contains(k)).map(|(_, why)| *why)
}

/// Имя приложения для запуска: без управляющих символов оболочки.
pub fn safe_app_name(s: &str) -> bool {
    let t = s.trim();
    !t.is_empty() && t.len() <= 260 && !t.chars().any(|c| c.is_control() || ";|&<>`$\"'^%!".contains(c))
}

/// Встроенные приложения (запуск по имени без поиска по системе).
pub fn known_app(name: &str) -> Option<&'static str> {
    match name.trim().to_lowercase().trim_end_matches(".exe") {
        "notepad" | "блокнот" => Some("notepad.exe"),
        "calc" | "calculator" | "калькулятор" => Some("calc.exe"),
        "paint" | "mspaint" => Some("mspaint.exe"),
        "explorer" | "проводник" => Some("explorer.exe"),
        "taskmgr" | "диспетчер задач" => Some("taskmgr.exe"),
        "snippingtool" | "ножницы" => Some("snippingtool.exe"),
        "wordpad" => Some("wordpad.exe"),
        _ => None,
    }
}

// ---------- ответы модели ----------
/// Первый сбалансированный JSON-объект в тексте (модели часто добавляют пояснения вокруг).
pub fn extract_json(text: &str) -> Option<&str> {
    let b = text.as_bytes();
    let start = text.find('{')?;
    let (mut depth, mut in_str, mut esc) = (0i32, false, false);
    for (i, &ch) in b.iter().enumerate().skip(start) {
        if in_str {
            if esc {
                esc = false;
            } else if ch == b'\\' {
                esc = true;
            } else if ch == b'"' {
                in_str = false;
            }
            continue;
        }
        match ch {
            b'"' => in_str = true,
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(&text[start..=i]);
                }
            }
            _ => {}
        }
    }
    None
}

/// Обрезка по символам (безопасно для UTF-8).
pub fn clip(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        let mut t: String = s.chars().take(n).collect();
        t.push('…');
        t
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn roots() -> Vec<String> {
        vec!["C:\\Users\\Ann\\Documents".into(), "C:\\Users\\Ann\\Desktop".into()]
    }
    #[test]
    fn path_scope() {
        let r = roots();
        assert!(allowed("C:\\Users\\Ann\\Documents\\a.txt", &r));
        assert!(allowed("c:/users/ann/documents/sub/../b.txt", &r));
        assert!(!allowed("C:\\Users\\Ann\\Documents\\..\\AppData\\x", &r));
        assert!(!allowed("C:\\Windows\\System32\\cmd.exe", &r));
        assert!(!allowed("C:\\Users\\Ann\\Documents2\\a.txt", &r));
        assert!(!allowed("C:\\Users\\Ann\\Documents\\a.txt:hidden", &r));
        assert!(!allowed("C:\\Users\\Ann\\Documents\\*.txt", &r));
        assert!(allowed("\\\\?\\C:\\Users\\Ann\\Desktop\\x", &r));
        assert!(!allowed("\\\\server\\share\\x", &r));
    }
    #[test]
    fn roots_protected() {
        assert!(is_root_itself("C:\\Users\\Ann\\Documents\\", &roots()));
        assert!(!is_root_itself("C:\\Users\\Ann\\Documents\\x", &roots()));
    }
    #[test]
    fn risks() {
        assert_eq!(risk("read_file", false, false, ""), Risk::Safe);
        assert_eq!(risk("write_file", false, false, ""), Risk::Modify);
        assert_eq!(risk("write_file", true, false, ""), Risk::Danger);
        assert_eq!(risk("delete", false, false, ""), Risk::Danger);
        assert_eq!(risk("run_command", false, false, ""), Risk::Danger);
        assert_eq!(risk("open_app", false, true, ""), Risk::Modify);
        assert_eq!(risk("open_app", false, false, ""), Risk::Danger);
        assert_eq!(risk("window", false, false, "close"), Risk::Danger);
        assert_eq!(risk("window", false, false, "focus"), Risk::Modify);
        assert_eq!(risk("что_то_новое", false, false, ""), Risk::Danger);
    }
    #[test]
    fn confirm_policy() {
        assert!(!needs_confirm(Risk::Safe, false));
        assert!(needs_confirm(Risk::Modify, false));
        assert!(!needs_confirm(Risk::Modify, true));
        assert!(needs_confirm(Risk::Danger, true)); // опасное — всегда
    }
    #[test]
    fn extensions() {
        for n in ["a.exe", "run.BAT", "s.ps1", "x.lnk", "k.reg"] {
            assert!(blocked_ext(n), "{n}");
        }
        for n in ["a.txt", "b.md", "data.csv", "exe", "noext", "page.html"] {
            assert!(!blocked_ext(n), "{n}");
        }
    }
    #[test]
    fn aliases() {
        assert_eq!(expand_alias("{Desktop}\\a.txt", "H", "D", "O", "W"), "D\\a.txt");
        assert_eq!(expand_alias("~/x", "H", "D", "O", "W"), "H/x");
        assert_eq!(expand_alias("%USERPROFILE%\\x", "H", "D", "O", "W"), "H\\x");
    }
    #[test]
    fn commands() {
        assert!(command_block_reason("Set-ExecutionPolicy Bypass").is_some());
        assert!(command_block_reason("Start-Process x -Verb RunAs").is_some());
        assert!(command_block_reason("reg delete HKCU\\x").is_some());
        assert!(command_block_reason("Get-ChildItem C:\\Users").is_none());
        assert!(command_block_reason("ipconfig /all").is_none());
    }
    #[test]
    fn apps() {
        assert!(safe_app_name("notepad") && safe_app_name("C:\\Program Files\\App\\a.exe"));
        assert!(!safe_app_name("calc; del x") && !safe_app_name("a & b") && !safe_app_name(""));
        assert_eq!(known_app("Блокнот"), Some("notepad.exe"));
        assert_eq!(known_app("Calc.exe"), Some("calc.exe"));
        assert_eq!(known_app("chrome"), None);
    }
    #[test]
    fn json_extract() {
        assert_eq!(extract_json("Вот: {\"a\": {\"b\": \"}\"}} конец"), Some("{\"a\": {\"b\": \"}\"}}"));
        assert_eq!(extract_json("```json\n{\"done\":true}\n```"), Some("{\"done\":true}"));
        assert_eq!(extract_json("нет json"), None);
        assert_eq!(extract_json("{\"a\": 1"), None);
    }
    #[test]
    fn clipping() {
        assert_eq!(clip("привет", 3), "при…");
        assert_eq!(clip("ab", 5), "ab");
    }
}
