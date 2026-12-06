//! Единый «рубильник» сети. В режиме Offline PRISM не обращается ни к чему, кроме этого компьютера:
//! облачные модели, веб-поиск, загрузка моделей, проверка обновлений и список моделей провайдера блокируются.
//! Локальные адреса (Ollama, llama.cpp, LM Studio на localhost) работают всегда.
use std::sync::atomic::{AtomicBool, Ordering};

static OFFLINE: AtomicBool = AtomicBool::new(false);

pub const OFFLINE_MSG: &str = "Режим Offline: сетевые запросы отключены. Включите другой режим на странице «Роутер».";

pub fn set_offline(v: bool) {
    OFFLINE.store(v, Ordering::SeqCst);
}

pub fn is_offline() -> bool {
    OFFLINE.load(Ordering::SeqCst)
}

pub fn require_online() -> Result<(), String> {
    if is_offline() { Err(OFFLINE_MSG.into()) } else { Ok(()) }
}

/// Адрес указывает на этот компьютер (localhost, 127.0.0.1, [::1]).
pub fn is_local_url(u: &str) -> bool {
    let Some(rest) = u.strip_prefix("http://").or_else(|| u.strip_prefix("https://")) else { return false };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = host.rsplit_once('@').map_or(host, |(_, h)| h);
    let name = if host.starts_with('[') { host.split(']').next().map(|h| format!("{h}]")).unwrap_or_default() } else { host.split(':').next().unwrap_or("").to_string() };
    matches!(name.as_str(), "localhost" | "127.0.0.1" | "[::1]")
}

/// Блокирует обращение к внешнему адресу в режиме Offline.
pub fn guard_url(u: &str) -> Result<(), String> {
    if is_offline() && !is_local_url(u) { Err(OFFLINE_MSG.into()) } else { Ok(()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_detection() {
        assert!(is_local_url("http://localhost:11434"));
        assert!(is_local_url("http://127.0.0.1:8081/v1"));
        assert!(is_local_url("http://[::1]:8080/x"));
        assert!(!is_local_url("https://api.openai.com/v1"));
        assert!(!is_local_url("http://localhost.evil.com/v1"));
        assert!(!is_local_url("http://evil.com@127.0.0.1.evil.com/"));
        assert!(!is_local_url("ftp://localhost"));
    }

    #[test]
    fn guard_follows_flag() {
        set_offline(true);
        assert!(guard_url("https://example.com").is_err());
        assert!(guard_url("http://127.0.0.1:1234/v1").is_ok());
        assert!(require_online().is_err());
        set_offline(false);
        assert!(guard_url("https://example.com").is_ok());
        assert!(require_online().is_ok());
    }
}
