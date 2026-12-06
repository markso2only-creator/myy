//! Проверка обновлений через GitHub Releases. PRISM ничего не устанавливает сам: показывает, что вышла
//! новая версия, и открывает страницу загрузки; установщик затем обновляет программу поверх, а настройки,
//! история и память лежат в %APPDATA%\app.prism.desktop и остаются нетронутыми.
use serde::{Deserialize, Serialize};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::net;
use crate::storage::history::History;

const CURRENT: &str = env!("CARGO_PKG_VERSION");

#[derive(Serialize)]
pub struct UpdateCfg {
    pub repo: String,
    pub auto: bool,
    pub current: String,
}

#[derive(Serialize, Clone)]
pub struct UpdateInfo {
    pub current: String,
    pub latest: String,
    pub newer: bool,
    pub url: String,
    pub asset: Option<String>,
    pub notes: String,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    assets: Vec<Asset>,
}

/// «владелец/репозиторий» GitHub.
pub fn valid_repo(s: &str) -> bool {
    let ok = |p: &str| !p.is_empty() && p.len() <= 60 && p.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) && !p.starts_with('.');
    match s.split_once('/') {
        Some((a, b)) => ok(a) && ok(b) && !b.contains('/'),
        None => false,
    }
}

fn parse_ver(s: &str) -> Option<(u64, u64, u64)> {
    let s = s.trim().trim_start_matches(['v', 'V']);
    let core = s.split(['-', '+']).next()?;
    let mut it = core.split('.').map(|p| p.parse::<u64>().ok());
    let a = it.next()??;
    let b = it.next().unwrap_or(Some(0))?;
    let c = it.next().unwrap_or(Some(0))?;
    Some((a, b, c))
}

pub fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_ver(latest), parse_ver(current)) {
        (Some(l), Some(c)) => l > c,
        _ => false,
    }
}

fn only_github(u: &str) -> bool {
    u.starts_with("https://github.com/") || u.starts_with("https://objects.githubusercontent.com/")
}

fn setting(h: &History, k: &str) -> String {
    h.get_setting(k).ok().flatten().unwrap_or_default()
}

#[tauri::command]
pub fn update_get(h: State<'_, History>) -> UpdateCfg {
    UpdateCfg { repo: setting(&h, "update.repo"), auto: setting(&h, "update.auto") == "1", current: CURRENT.into() }
}

#[tauri::command]
pub fn update_set(h: State<'_, History>, repo: String, auto: bool) -> Result<(), String> {
    let repo = repo.trim().to_string();
    if !repo.is_empty() && !valid_repo(&repo) {
        return Err("Репозиторий указывается в виде владелец/название, например myname/prism".into());
    }
    let e = |e: rusqlite::Error| e.to_string();
    h.set_setting("update.repo", &repo).map_err(e)?;
    h.set_setting("update.auto", if auto { "1" } else { "0" }).map_err(e)?;
    Ok(())
}

async fn fetch(repo: &str) -> Result<UpdateInfo, String> {
    net::require_online()?;
    let c = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .user_agent(format!("PRISM-Desktop/{CURRENT}"))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = c
        .get(format!("https://api.github.com/repos/{repo}/releases/latest"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Нет связи с GitHub: {}", e.without_url()))?;
    match resp.status().as_u16() {
        200 => {}
        404 => return Err("Релизы не найдены: репозиторий приватный, не существует или в нём нет опубликованных релизов".into()),
        403 | 429 => return Err("GitHub временно ограничил число запросов, попробуйте позже".into()),
        code => return Err(format!("GitHub ответил {code}")),
    }
    let rel: Release = resp.json().await.map_err(|_| "Не удалось разобрать ответ GitHub".to_string())?;
    let asset = rel
        .assets
        .iter()
        .filter(|a| only_github(&a.browser_download_url))
        .find(|a| a.name.to_lowercase().ends_with(".exe"))
        .or_else(|| rel.assets.iter().filter(|a| only_github(&a.browser_download_url)).find(|a| a.name.to_lowercase().ends_with(".msi")))
        .map(|a| a.browser_download_url.clone());
    let url = if only_github(&rel.html_url) { rel.html_url.clone() } else { format!("https://github.com/{repo}/releases") };
    let latest = rel.tag_name.trim_start_matches(['v', 'V']).to_string();
    Ok(UpdateInfo {
        current: CURRENT.into(),
        newer: is_newer(&latest, CURRENT),
        latest,
        url,
        asset,
        notes: rel.body.unwrap_or_default().chars().take(600).collect(),
    })
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<UpdateInfo, String> {
    let repo = setting(&app.state::<History>(), "update.repo");
    if repo.is_empty() {
        return Err("Сначала укажите репозиторий GitHub с релизами PRISM (владелец/название)".into());
    }
    let r = fetch(&repo).await;
    let _ = app.state::<History>().set_setting("update.last", &now().to_string());
    r
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Фоновая проверка при запуске: только если включена пользователем, не чаще раза в сутки и не в режиме Offline.
pub fn auto_check(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        let (repo, on, last) = {
            let h = app.state::<History>();
            (setting(&h, "update.repo"), setting(&h, "update.auto") == "1", setting(&h, "update.last").parse::<u64>().unwrap_or(0))
        };
        if !on || repo.is_empty() || net::is_offline() || now().saturating_sub(last) < 86_400 {
            return;
        }
        if let Ok(info) = fetch(&repo).await {
            let _ = app.state::<History>().set_setting("update.last", &now().to_string());
            if info.newer {
                let _ = app.emit("update-available", info);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions() {
        assert!(is_newer("21.1.0", "21.0.0"));
        assert!(is_newer("v22.0.0", "21.9.9"));
        assert!(!is_newer("21.0.0", "21.0.0"));
        assert!(!is_newer("20.0.0", "21.0.0"));
        assert!(!is_newer("abc", "21.0.0"));
        assert!(is_newer("21.0.1-beta", "21.0.0"));
    }

    #[test]
    fn repo_names() {
        assert!(valid_repo("owner/prism-desktop"));
        assert!(!valid_repo("owner"));
        assert!(!valid_repo("a/b/c"));
        assert!(!valid_repo("../etc"));
        assert!(!valid_repo("owner/pri sm"));
        assert!(!valid_repo("/x"));
    }

    #[test]
    fn only_github_hosts() {
        assert!(only_github("https://github.com/a/b/releases/download/v1/x.exe"));
        assert!(!only_github("https://evil.com/github.com/x.exe"));
        assert!(!only_github("http://github.com/x"));
    }
}
