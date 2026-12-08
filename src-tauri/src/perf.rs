//! Производительность: срок жизни модели в памяти и защита от дублей фоновых задач.
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::OnceLock;

const GIB: u64 = 1024 * 1024 * 1024;

/// Чем меньше ОЗУ, тем раньше Ollama выгружает модель.
fn keep_alive_for(total: u64) -> &'static str {
    match total / GIB {
        0..=10 => "5m",
        11..=22 => "15m",
        _ => "30m",
    }
}

pub fn keep_alive() -> &'static str {
    static VALUE: OnceLock<&str> = OnceLock::new();
    VALUE.get_or_init(|| {
        let mut sys = sysinfo::System::new();
        sys.refresh_memory();
        keep_alive_for(sys.total_memory())
    })
}

static WARMUP: AtomicU64 = AtomicU64::new(0);

/// Новый прогрев отменяет ожидание предыдущих.
pub fn next_warmup() -> u64 {
    WARMUP.fetch_add(1, Ordering::SeqCst) + 1
}

pub fn is_latest_warmup(id: u64) -> bool {
    WARMUP.load(Ordering::SeqCst) == id
}

static PRESSED: AtomicBool = AtomicBool::new(false);

/// Пока жив, второе отслеживание нажатия на сферу не запускается.
pub struct PressGuard(());

impl PressGuard {
    pub fn acquire() -> Option<Self> {
        (!PRESSED.swap(true, Ordering::SeqCst)).then(|| PressGuard(()))
    }
}

impl Drop for PressGuard {
    fn drop(&mut self) {
        PRESSED.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keep_alive_depends_on_ram() {
        assert_eq!(keep_alive_for(8 * GIB), "5m");
        assert_eq!(keep_alive_for(16 * GIB - 1), "15m");
        assert_eq!(keep_alive_for(32 * GIB), "30m");
    }

    #[test]
    fn only_one_press_and_latest_warmup() {
        let first = PressGuard::acquire();
        assert!(first.is_some() && PressGuard::acquire().is_none());
        drop(first);
        assert!(PressGuard::acquire().is_some());
        let old = next_warmup();
        let new = next_warmup();
        assert!(!is_latest_warmup(old) && is_latest_warmup(new));
    }
}
