//! Характеристики ПК для подбора модели и проверки свободного места. Без фоновых опросов:
//! данные запрашиваются только по команде интерфейса.

use serde::Serialize;
use std::path::Path;

#[derive(Serialize, Clone)]
pub struct SysInfo {
    pub ram_total_mb: u64,
    pub ram_free_mb: u64,
    pub disk_free_mb: u64,
    pub cpu_threads: u32,
}

/// (всего, свободно) оперативной памяти, МБ. (0, 0), если узнать не удалось.
#[cfg(windows)]
pub fn ram() -> (u64, u64) {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut m = MEMORYSTATUSEX { dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
    unsafe {
        if GlobalMemoryStatusEx(&mut m).is_ok() {
            return (m.ullTotalPhys / 1_048_576, m.ullAvailPhys / 1_048_576);
        }
    }
    (0, 0)
}

#[cfg(not(windows))]
pub fn ram() -> (u64, u64) {
    // /proc/meminfo — для разработки и тестов вне Windows.
    let text = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let kb = |key: &str| -> u64 {
        text.lines()
            .find(|l| l.starts_with(key))
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|n| n.parse::<u64>().ok())
            .unwrap_or(0)
    };
    (kb("MemTotal:") / 1024, kb("MemAvailable:") / 1024)
}

/// Свободное место на диске, где лежит `path`, МБ. 0, если узнать не удалось.
#[cfg(windows)]
pub fn disk_free_mb(path: &Path) -> u64 {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut free: u64 = 0;
    unsafe {
        if GetDiskFreeSpaceExW(PCWSTR(wide.as_ptr()), Some(&mut free), None, None).is_ok() {
            return free / 1_048_576;
        }
    }
    0
}

#[cfg(not(windows))]
pub fn disk_free_mb(_path: &Path) -> u64 {
    0
}

pub fn collect(dir: &Path) -> SysInfo {
    let (total, free) = ram();
    SysInfo {
        ram_total_mb: total,
        ram_free_mb: free,
        disk_free_mb: disk_free_mb(dir),
        cpu_threads: std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1),
    }
}

#[tauri::command]
pub fn system_info() -> SysInfo {
    let dir = super::llamacpp::models_dir();
    let _ = std::fs::create_dir_all(&dir);
    collect(&dir)
}
