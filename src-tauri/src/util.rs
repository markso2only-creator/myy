//! Общие утилиты: запуск внешних процессов с таймаутом и без окна консоли.
use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub struct Captured {
    pub stdout: String,
    pub stderr: String,
    pub ok: bool,
}

/// Запускает процесс, ждёт не дольше `secs` секунд (по таймауту процесс убивается). Консольное окно не показывается.
pub fn run_with_timeout(mut cmd: Command, secs: u64) -> Result<Captured, String> {
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("Не удалось запустить процесс: {e}"))?;
    let mut so = child.stdout.take().ok_or("нет stdout")?;
    let mut se = child.stderr.take().ok_or("нет stderr")?;
    let t1 = std::thread::spawn(move || {
        let mut v = Vec::new();
        let _ = so.read_to_end(&mut v);
        v
    });
    let t2 = std::thread::spawn(move || {
        let mut v = Vec::new();
        let _ = se.read_to_end(&mut v);
        v
    });
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) => {
                if start.elapsed() > Duration::from_secs(secs) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("Процесс работал слишком долго и был остановлен".into());
                }
                std::thread::sleep(Duration::from_millis(40));
            }
            Err(e) => return Err(e.to_string()),
        }
    };
    let out = t1.join().unwrap_or_default();
    let err = t2.join().unwrap_or_default();
    Ok(Captured {
        stdout: String::from_utf8_lossy(&out).to_string(),
        stderr: String::from_utf8_lossy(&err).to_string(),
        ok: status.success(),
    })
}

/// PowerShell: скрипт передаётся через -EncodedCommand (UTF-16LE base64), политика выполнения не обходится и не меняется.
pub fn powershell(script: &str) -> Command {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let utf16: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let mut c = Command::new("powershell.exe");
    c.args(["-NoProfile", "-NonInteractive", "-EncodedCommand", &STANDARD.encode(utf16)]);
    c
}

#[cfg(test)]
mod tests {
    #[test]
    fn timeout_kills() {
        #[cfg(unix)]
        {
            let mut c = std::process::Command::new("sleep");
            c.arg("5");
            assert!(super::run_with_timeout(c, 1).is_err());
        }
    }
    #[test]
    fn captures() {
        #[cfg(unix)]
        {
            let mut c = std::process::Command::new("echo");
            c.arg("привет");
            let r = super::run_with_timeout(c, 5).unwrap();
            assert!(r.ok && r.stdout.trim() == "привет");
        }
    }
}
