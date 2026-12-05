//! Скачивание больших файлов: докачка после обрыва, проверка размера и SHA-256, отмена, прогресс.
//! Перенаправления выполняются вручную и только на https: так виден заголовок `x-linked-etag`
//! Hugging Face (это SHA-256 файла) и исключена передача на небезопасный адрес.

use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tokio::sync::Notify;

use super::ollama::{AiErr, PullProgress};

pub struct Downloaded {
    pub bytes: u64,
    /// Совпала ли контрольная сумма с эталоном (если эталон был известен).
    pub verified: bool,
}

pub enum Fetch {
    Done(Downloaded),
    Cancelled,
}

pub fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit())
}

pub fn part_path(dest: &Path) -> PathBuf {
    let mut n = dest.as_os_str().to_owned();
    n.push(".part");
    PathBuf::from(n)
}

fn client() -> Result<reqwest::Client, AiErr> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .user_agent("PRISM-Desktop")
        .build()
        .map_err(|e| AiErr::new("api", e.to_string()))
}

fn hash_file(p: &Path) -> std::io::Result<String> {
    let mut f = std::fs::File::open(p)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Скачивает `url` в `dest`. Отмена оставляет `.part` для докачки.
pub async fn fetch<F: FnMut(PullProgress)>(
    url: &str,
    dest: &Path,
    label: &str,
    expected_sha: Option<&str>,
    cancel: &Notify,
    mut on: F,
) -> Result<Fetch, AiErr> {
    tokio::select! {
        biased;
        _ = cancel.notified() => Ok(Fetch::Cancelled),
        r = fetch_inner(url, dest, label, expected_sha, &mut on) => r,
    }
}

async fn fetch_inner<F: FnMut(PullProgress)>(
    url: &str,
    dest: &Path,
    label: &str,
    expected_sha: Option<&str>,
    on: &mut F,
) -> Result<Fetch, AiErr> {
    let e = |m: String| AiErr::new("api", m);
    if !url.starts_with("https://") {
        return Err(e("Скачивание разрешено только по https".into()));
    }
    let c = client()?;
    let part = part_path(dest);
    let have = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);

    let mut cur = url.to_string();
    let mut linked_sha: Option<String> = None;
    let mut resp = None;
    for _ in 0..6 {
        let mut rb = c.get(&cur);
        if have > 0 {
            rb = rb.header(reqwest::header::RANGE, format!("bytes={have}-"));
        }
        let r = rb.send().await.map_err(|er| e(format!("Нет связи с сервером: {}", er.without_url())))?;
        if r.status().is_redirection() {
            if let Some(v) = r.headers().get("x-linked-etag").and_then(|v| v.to_str().ok()) {
                let v = v.trim_matches('"').to_lowercase();
                if is_sha256_hex(&v) {
                    linked_sha = Some(v);
                }
            }
            let loc = r
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| e("Сервер вернул перенаправление без адреса".into()))?
                .to_string();
            let next = reqwest::Url::parse(&cur).and_then(|b| b.join(&loc)).map_err(|er| e(er.to_string()))?;
            if next.scheme() != "https" {
                return Err(e("Небезопасное перенаправление (не https)".into()));
            }
            cur = next.to_string();
            continue;
        }
        resp = Some(r);
        break;
    }
    let resp = resp.ok_or_else(|| e("Слишком много перенаправлений".into()))?;

    let code = resp.status().as_u16();
    let (mut file, mut done, total) = match code {
        206 => {
            let f = std::fs::OpenOptions::new().append(true).open(&part).map_err(|er| e(er.to_string()))?;
            (f, have, resp.content_length().map(|l| l + have))
        }
        200..=299 => {
            let f = std::fs::File::create(&part).map_err(|er| e(format!("Не удалось создать файл: {er}")))?;
            (f, 0u64, resp.content_length())
        }
        416 => {
            let _ = std::fs::remove_file(&part);
            return Err(e("Незавершённый файл не подошёл для докачки и удалён. Нажмите «Скачать» ещё раз.".into()));
        }
        401 | 403 => return Err(e("Доступ к файлу закрыт (возможно, нужна лицензия или вход на сайте модели)".into())),
        404 => return Err(e("Файл не найден на сервере (возможно, его переименовали)".into())),
        429 => return Err(e("Сервер просит подождать (429). Повторите позже".into())),
        _ => return Err(e(format!("Сервер ответил ошибкой ({code})"))),
    };

    let mut stream = resp.bytes_stream();
    let mut last = Instant::now();
    on(PullProgress { name: label.into(), status: "downloading".into(), total: total.unwrap_or(0), completed: done });
    loop {
        let chunk = match tokio::time::timeout(Duration::from_secs(60), stream.next()).await {
            Err(_) => {
                return Err(e("Соединение прервано (нет данных 60 с). Нажмите «Скачать» ещё раз: загрузка продолжится с того же места.".into()))
            }
            Ok(None) => break,
            Ok(Some(Err(er))) => {
                return Err(e(format!(
                    "Связь прервана: {}. Нажмите «Скачать» ещё раз: загрузка продолжится с того же места.",
                    er.without_url()
                )))
            }
            Ok(Some(Ok(b))) => b,
        };
        file.write_all(&chunk).map_err(|er| e(format!("Ошибка записи на диск: {er}")))?;
        done += chunk.len() as u64;
        if last.elapsed() > Duration::from_millis(250) {
            on(PullProgress { name: label.into(), status: "downloading".into(), total: total.unwrap_or(0), completed: done });
            last = Instant::now();
        }
    }
    file.flush().map_err(|er| e(er.to_string()))?;
    drop(file);

    let size = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    if let Some(t) = total {
        if size != t {
            return Err(e(format!("Файл скачан не полностью ({size} из {t} байт). Нажмите «Скачать» ещё раз.")));
        }
    }

    on(PullProgress { name: label.into(), status: "verifying".into(), total: size, completed: size });
    let p2 = part.clone();
    let actual = tauri::async_runtime::spawn_blocking(move || hash_file(&p2))
        .await
        .map_err(|er| e(er.to_string()))?
        .map_err(|er| e(format!("Не удалось проверить файл: {er}")))?;
    let want = expected_sha.map(str::to_lowercase).filter(|s| is_sha256_hex(s)).or(linked_sha);
    let verified = match &want {
        Some(w) if *w == actual => true,
        Some(_) => {
            let _ = std::fs::remove_file(&part);
            return Err(e("Контрольная сумма не совпала: файл повреждён и удалён. Скачайте его заново.".into()));
        }
        None => false,
    };

    let _ = std::fs::remove_file(dest);
    std::fs::rename(&part, dest).map_err(|er| e(format!("Не удалось сохранить файл: {er}")))?;
    on(PullProgress { name: label.into(), status: "success".into(), total: size, completed: size });
    Ok(Fetch::Done(Downloaded { bytes: size, verified }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha_validation() {
        assert!(is_sha256_hex(&"a".repeat(64)));
        assert!(!is_sha256_hex("abc"));
        assert!(!is_sha256_hex(&"g".repeat(64)));
    }

    #[test]
    fn part_name() {
        assert_eq!(part_path(Path::new("m/x.gguf")), PathBuf::from("m/x.gguf.part"));
    }

    #[test]
    fn hashing_matches_known_vector() {
        let dir = std::env::temp_dir().join("prism_hash_test.txt");
        std::fs::write(&dir, b"abc").unwrap();
        let h = hash_file(&dir).unwrap();
        let _ = std::fs::remove_file(&dir);
        assert_eq!(h, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
