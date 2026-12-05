//! Долговременная память PRISM: факты, предпочтения, решения и проекты пользователя в SQLite.
//! Работает между чатами и перезапусками приложения. Сохраняется только то, что пользователь
//! попросил запомнить («запомни …») или добавил вручную в настройках — случайные сообщения не пишутся.
//! Поиск — по ключевым словам с грубым русским стеммингом (основа = первые 4 буквы) (мгновенно, без внешних моделей).
//! Семантический поиск через embedding-модели Ollama пока не реализован.

use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

use crate::storage::history::History;

const MAX_TEXT: usize = 500;
const MAX_MEMORIES: usize = 500;
const STEM_LEN: usize = 4;
const COLS: &str = "id, text, kind, created_at, updated_at";

const STOP: &[&str] = &[
    "что", "как", "это", "для", "про", "его", "она", "они", "мне", "меня", "мой", "моя", "мои",
    "наш", "ваш", "или", "при", "над", "под", "без", "все", "всё", "так", "там", "тут", "еще",
    "ещё", "уже", "был", "была", "было", "были", "есть", "быть", "можно", "нужно", "надо",
    "какой", "какая", "какие", "когда", "где", "кто", "чем", "тоже", "очень", "чтобы", "если",
    "запомни", "запомните", "забудь", "забудьте", "расскажи", "скажи", "объясни", "напиши", "покажи", "сделай", "помоги", "прошлый", "помнишь", "обсуждали", "говорил",
    "говорили", "раньше", "the", "and", "for", "that", "this", "with", "what", "how", "you",
    "are", "was", "remember", "forget",
];

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Memory {
    pub id: i64,
    pub text: String,
    pub kind: String,
    pub created_at: i64,
    pub updated_at: i64,
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Memory> {
    Ok(Memory { id: r.get(0)?, text: r.get(1)?, kind: r.get(2)?, created_at: r.get(3)?, updated_at: r.get(4)? })
}

/// Ключевые слова: нижний регистр, без стоп-слов, основа слова — первые 4 буквы.
pub fn tokens(text: &str) -> HashSet<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 3 && !STOP.contains(w))
        .map(|w| w.chars().take(STEM_LEN).collect::<String>())
        .collect()
}

/// Сколько ключевых слов должно совпасть: для коротких запросов хватает одного.
fn needed(query_len: usize) -> usize {
    if query_len <= 2 { 1 } else { 2 }
}

fn clean(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_TEXT).collect()
}

pub fn guess_kind(text: &str) -> &'static str {
    let t = text.to_lowercase();
    let has = |ws: &[&str]| ws.iter().any(|w| t.contains(*w));
    if has(&["предпочита", "люблю", "нравится", "не люблю", "всегда отвечай"]) {
        "preference"
    } else if has(&["решил", "решение", "выбрал", "договорились"]) {
        "decision"
    } else if has(&["проект", "приложени", "сайт", "программ", "репозитор"]) {
        "project"
    } else {
        "fact"
    }
}

pub fn list(c: &Connection) -> rusqlite::Result<Vec<Memory>> {
    let mut st = c.prepare(&format!("SELECT {COLS} FROM memories ORDER BY updated_at DESC, id DESC"))?;
    let rows = st.query_map([], |r| row(r))?;
    rows.collect()
}

/// Добавляет запись. Если уже есть очень похожая — обновляет её (устаревшее заменяется новым).
/// Возвращает запись и признак «обновлена существующая».
pub fn add(c: &Connection, text: &str) -> Result<(Memory, bool), String> {
    let text = clean(text);
    if text.chars().count() < 3 {
        return Err("слишком короткая запись".into());
    }
    let err = |e: rusqlite::Error| e.to_string();
    let new_t = tokens(&text);
    let existing = list(c).map_err(err)?;
    let mut best: Option<(&Memory, f32)> = None;
    for m in &existing {
        let old_t = tokens(&m.text);
        let union = new_t.union(&old_t).count();
        if union == 0 {
            continue;
        }
        let j = new_t.intersection(&old_t).count() as f32 / union as f32;
        if j >= 0.6 && best.map_or(true, |(_, b)| j > b) {
            best = Some((m, j));
        }
    }
    let t = now();
    let kind = guess_kind(&text).to_string();
    if let Some((m, _)) = best {
        c.execute(
            "UPDATE memories SET text = ?1, kind = ?2, updated_at = ?3 WHERE id = ?4",
            params![text, kind, t, m.id],
        )
        .map_err(err)?;
        return Ok((Memory { id: m.id, text, kind, created_at: m.created_at, updated_at: t }, true));
    }
    if existing.len() >= MAX_MEMORIES {
        return Err("память заполнена, удалите ненужные записи в настройках".into());
    }
    c.execute(
        "INSERT INTO memories(text, kind, created_at, updated_at) VALUES(?1, ?2, ?3, ?3)",
        params![text, kind, t],
    )
    .map_err(err)?;
    Ok((Memory { id: c.last_insert_rowid(), text, kind, created_at: t, updated_at: t }, false))
}

pub fn update(c: &Connection, id: i64, text: &str) -> Result<(), String> {
    let text = clean(text);
    if text.chars().count() < 3 {
        return Err("слишком короткая запись".into());
    }
    let n = c
        .execute(
            "UPDATE memories SET text = ?1, kind = ?2, updated_at = ?3 WHERE id = ?4",
            params![text, guess_kind(&text), now(), id],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("запись не найдена".into());
    }
    Ok(())
}

pub fn delete(c: &Connection, id: i64) -> rusqlite::Result<()> {
    c.execute("DELETE FROM memories WHERE id = ?1", params![id])?;
    Ok(())
}

pub fn clear(c: &Connection) -> rusqlite::Result<()> {
    c.execute("DELETE FROM memories", [])?;
    Ok(())
}

/// Релевантные запросу воспоминания: совпадение ключевых слов, свежие выше.
pub fn search(c: &Connection, query: &str, limit: usize) -> rusqlite::Result<Vec<Memory>> {
    let q = tokens(query);
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let need = needed(q.len());
    let mut scored: Vec<(usize, Memory)> = list(c)?
        .into_iter()
        .filter_map(|m| {
            let s = q.intersection(&tokens(&m.text)).count();
            if s >= need { Some((s, m)) } else { None }
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.updated_at.cmp(&a.1.updated_at)));
    Ok(scored.into_iter().take(limit).map(|(_, m)| m).collect())
}

pub fn best_match(c: &Connection, query: &str) -> rusqlite::Result<Option<Memory>> {
    Ok(search(c, query, 1)?.into_iter().next())
}

/// Фрагменты старых сообщений из других чатов (когда пользователь ссылается на прошлое).
pub fn search_old_messages(c: &Connection, query: &str, exclude_cid: i64, limit: usize) -> rusqlite::Result<Vec<String>> {
    let q = tokens(query);
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let need = needed(q.len());
    let mut st = c.prepare(
        "SELECT role, content FROM messages WHERE conversation_id != ?1 ORDER BY id DESC LIMIT 600",
    )?;
    let rows = st.query_map(params![exclude_cid], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let mut scored: Vec<(usize, String, String)> = Vec::new();
    for r in rows {
        let (role, content) = r?;
        let s = q.intersection(&tokens(&content)).count();
        if s >= need {
            scored.push((s, role, content));
        }
    }
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    Ok(scored
        .into_iter()
        .take(limit)
        .map(|(_, role, content)| {
            let who = if role == "user" { "Пользователь" } else { "PRISM" };
            let snip: String = content.chars().take(220).collect();
            format!("{who}: {snip}")
        })
        .collect())
}

/// Системное сообщение с найденным контекстом (None, если добавить нечего).
pub fn context_block(mems: &[Memory], old: &[String]) -> Option<String> {
    if mems.is_empty() && old.is_empty() {
        return None;
    }
    let mut s = String::new();
    if !mems.is_empty() {
        s.push_str("Из долговременной памяти (используй, только если относится к вопросу; не упоминай, что это память):\n");
        for m in mems {
            let t: String = m.text.chars().take(240).collect();
            s.push_str(&format!("- {t}\n"));
        }
    }
    if !old.is_empty() {
        s.push_str("\nФрагменты прошлых диалогов (могут быть неточны):\n");
        for o in old {
            s.push_str(&format!("- {o}\n"));
        }
    }
    Some(s)
}

/// Отрезает префикс без учёта регистра; после него должна идти не буква/цифра.
pub(crate) fn strip_prefix_ci<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    let n = prefix.chars().count();
    let mut lowered = String::new();
    let mut count = 0;
    let mut end = text.len();
    for (i, ch) in text.char_indices() {
        if count == n {
            end = i;
            break;
        }
        lowered.extend(ch.to_lowercase());
        count += 1;
    }
    if count < n || lowered != prefix {
        return None;
    }
    let rest = &text[end..];
    match rest.chars().next() {
        Some(c) if c.is_alphanumeric() => None,
        _ => Some(rest),
    }
}

fn after_command(text: &str, prefixes: &[&str]) -> Option<String> {
    let t = text.trim_start();
    for p in prefixes {
        if let Some(rest) = strip_prefix_ci(t, p) {
            let rest = rest.trim_matches(|c: char| c.is_whitespace() || ",:;-—–".contains(c));
            let rest = strip_prefix_ci(rest, "что")
                .or_else(|| strip_prefix_ci(rest, "that"))
                .map(|r| r.trim_start())
                .unwrap_or(rest);
            if rest.chars().count() >= 3 {
                return Some(rest.to_string());
            }
        }
    }
    None
}

/// «Запомни, что …» → текст факта.
pub fn parse_remember(text: &str) -> Option<String> {
    after_command(text, &["запомни", "запомните", "запиши в память", "remember"])
}

/// «Забудь про …» → запрос для поиска записи.
pub fn parse_forget(text: &str) -> Option<String> {
    after_command(text, &["забудь", "забудьте", "удали из памяти", "forget"])
}

// ---------- команды для интерфейса ----------

fn e(err: rusqlite::Error) -> String {
    err.to_string()
}

#[tauri::command]
pub fn memory_list(h: State<'_, History>) -> Result<Vec<Memory>, String> {
    h.with_conn(|c| list(c)).map_err(e)
}

#[tauri::command]
pub fn memory_add(h: State<'_, History>, text: String) -> Result<Memory, String> {
    h.with_conn(|c| add(c, &text)).map(|(m, _)| m)
}

#[tauri::command]
pub fn memory_update(h: State<'_, History>, id: i64, text: String) -> Result<(), String> {
    h.with_conn(|c| update(c, id, &text))
}

#[tauri::command]
pub fn memory_delete(h: State<'_, History>, id: i64) -> Result<(), String> {
    h.with_conn(|c| delete(c, id)).map_err(e)
}

#[tauri::command]
pub fn memory_clear(h: State<'_, History>) -> Result<(), String> {
    h.with_conn(|c| clear(c)).map_err(e)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> History {
        History::in_memory().unwrap()
    }

    #[test]
    fn parse_commands() {
        assert_eq!(parse_remember("Запомни, что я люблю чай").as_deref(), Some("я люблю чай"));
        assert_eq!(parse_remember("запомни: мой проект называется PRISM").as_deref(), Some("мой проект называется PRISM"));
        assert_eq!(parse_remember("запомнить бы это"), None);
        assert_eq!(parse_remember("запомни"), None);
        assert_eq!(parse_forget("Забудь про чай").as_deref(), Some("про чай"));
        assert_eq!(parse_remember("привет"), None);
    }

    #[test]
    fn add_and_list() {
        let h = db();
        let (m, upd) = h.with_conn(|c| add(c, "Мой проект называется PRISM")).unwrap();
        assert!(!upd);
        assert_eq!(m.kind, "project");
        assert_eq!(h.with_conn(|c| list(c)).unwrap().len(), 1);
    }

    #[test]
    fn similar_fact_updates_old_one() {
        let h = db();
        h.with_conn(|c| add(c, "Мой проект называется PRISM")).unwrap();
        let (_, upd) = h.with_conn(|c| add(c, "Мой проект называется PRISM Desktop")).unwrap();
        assert!(upd);
        let all = h.with_conn(|c| list(c)).unwrap();
        assert_eq!(all.len(), 1);
        assert!(all[0].text.contains("Desktop"));
    }

    #[test]
    fn search_finds_relevant_and_ignores_unrelated() {
        let h = db();
        h.with_conn(|c| add(c, "Я предпочитаю тёмную тему в редакторе")).unwrap();
        h.with_conn(|c| add(c, "Мой проект называется PRISM")).unwrap();
        let found = h.with_conn(|c| search(c, "как запустить проект PRISM?", 3)).unwrap();
        assert_eq!(found.len(), 1);
        assert!(found[0].text.contains("PRISM"));
        let none = h.with_conn(|c| search(c, "расскажи про вулканы", 3)).unwrap();
        assert!(none.is_empty());
    }

    #[test]
    fn russian_word_forms_match() {
        let h = db();
        h.with_conn(|c| add(c, "Мне нравятся собаки")).unwrap();
        let found = h.with_conn(|c| search(c, "расскажи про собак", 3)).unwrap();
        assert_eq!(found.len(), 1);
    }

    #[test]
    fn update_delete_clear() {
        let h = db();
        let (m, _) = h.with_conn(|c| add(c, "Факт номер один")).unwrap();
        h.with_conn(|c| update(c, m.id, "Факт номер два")).unwrap();
        assert!(h.with_conn(|c| list(c)).unwrap()[0].text.contains("два"));
        assert!(h.with_conn(|c| update(c, 9999, "нет такой")).is_err());
        h.with_conn(|c| delete(c, m.id)).unwrap();
        assert!(h.with_conn(|c| list(c)).unwrap().is_empty());
        h.with_conn(|c| add(c, "Ещё один факт")).unwrap();
        h.with_conn(|c| clear(c)).unwrap();
        assert!(h.with_conn(|c| list(c)).unwrap().is_empty());
    }

    #[test]
    fn memory_survives_deleting_chats_and_old_messages_are_searchable() {
        let h = db();
        h.with_conn(|c| add(c, "Я работаю над сайтом магазина")).unwrap();
        let a = h.create().unwrap();
        h.add(a.id, "user", "Давай сделаем сайт магазина кроссовок").unwrap();
        h.delete(a.id).unwrap();
        assert_eq!(h.with_conn(|c| list(c)).unwrap().len(), 1);
        let b = h.create().unwrap();
        let c2 = h.create().unwrap();
        h.add(b.id, "user", "Нужен логотип для сайта магазина кроссовок").unwrap();
        let old = h.with_conn(|c| search_old_messages(c, "что мы обсуждали про сайт магазина", c2.id, 3)).unwrap();
        assert_eq!(old.len(), 1);
    }
}
