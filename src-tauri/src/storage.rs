// Раньше — storage/history.rs (содержимое без изменений)
pub mod history {
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::{
    path::Path,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::State;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS conversations(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS memories(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'fact',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS attachments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  thumb BLOB);
CREATE TABLE IF NOT EXISTS agent_runs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  goal TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  summary TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS agent_actions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  tool TEXT NOT NULL,
  summary TEXT NOT NULL,
  risk TEXT NOT NULL,
  status TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_attach_msg ON attachments(message_id);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);";

#[derive(Serialize)]
pub struct Conversation {
    pub id: i64,
    pub title: String,
    pub updated_at: i64,
    pub preview: String,
}

#[derive(Serialize, Clone)]
pub struct Message {
    pub id: i64,
    pub conversation_id: i64,
    pub role: String,
    pub content: String,
    pub created_at: i64,
}

pub struct History(Mutex<Connection>);

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

impl History {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        Self::init(Connection::open(path)?)
    }
    pub fn in_memory() -> rusqlite::Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }
    fn init(c: Connection) -> rusqlite::Result<Self> {
        c.execute_batch("PRAGMA foreign_keys = ON;")?;
        c.execute_batch(SCHEMA)?;
        Ok(Self(Mutex::new(c)))
    }

    pub fn create(&self) -> rusqlite::Result<Conversation> {
        let c = self.0.lock().unwrap();
        let t = now();
        c.execute(
            "INSERT INTO conversations(title, created_at, updated_at) VALUES('', ?1, ?1)",
            params![t],
        )?;
        Ok(Conversation { id: c.last_insert_rowid(), title: String::new(), updated_at: t, preview: String::new() })
    }

    /// Только диалоги, в которых есть сообщения.
    pub fn list(&self) -> rusqlite::Result<Vec<Conversation>> {
        let c = self.0.lock().unwrap();
        let mut st = c.prepare(
            "SELECT id, title, updated_at,
                    COALESCE((SELECT substr(content, 1, 90) FROM messages m WHERE m.conversation_id = conversations.id ORDER BY m.id DESC LIMIT 1), '')
             FROM conversations
             WHERE EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = conversations.id)
             ORDER BY updated_at DESC, id DESC",
        )?;
        let rows = st.query_map([], |r| {
            Ok(Conversation { id: r.get(0)?, title: r.get(1)?, updated_at: r.get(2)?, preview: r.get(3)? })
        })?;
        rows.collect()
    }

    pub fn messages(&self, cid: i64) -> rusqlite::Result<Vec<Message>> {
        let c = self.0.lock().unwrap();
        let mut st = c.prepare(
            "SELECT id, conversation_id, role, content, created_at
             FROM messages WHERE conversation_id = ?1 ORDER BY id",
        )?;
        let rows = st.query_map(params![cid], |r| {
            Ok(Message {
                id: r.get(0)?,
                conversation_id: r.get(1)?,
                role: r.get(2)?,
                content: r.get(3)?,
                created_at: r.get(4)?,
            })
        })?;
        rows.collect()
    }

    /// Последние `limit` сообщений диалога (в хронологическом порядке): большие диалоги открываются быстро.
    pub fn messages_tail(&self, cid: i64, limit: i64) -> rusqlite::Result<Vec<Message>> {
        let c = self.0.lock().unwrap();
        let mut st = c.prepare(
            "SELECT id, conversation_id, role, content, created_at FROM (
                SELECT id, conversation_id, role, content, created_at
                FROM messages WHERE conversation_id = ?1 ORDER BY id DESC LIMIT ?2
             ) ORDER BY id",
        )?;
        let rows = st.query_map(params![cid, limit], |r| {
            Ok(Message { id: r.get(0)?, conversation_id: r.get(1)?, role: r.get(2)?, content: r.get(3)?, created_at: r.get(4)? })
        })?;
        rows.collect()
    }

    pub fn add(&self, cid: i64, role: &str, content: &str) -> rusqlite::Result<Message> {
        let c = self.0.lock().unwrap();
        let t = now();
        c.execute(
            "INSERT INTO messages(conversation_id, role, content, created_at) VALUES(?1, ?2, ?3, ?4)",
            params![cid, role, content, t],
        )?;
        let id = c.last_insert_rowid();
        if role == "user" {
            let title: String = content
                .trim()
                .chars()
                .take(40)
                .map(|ch| if ch.is_control() { ' ' } else { ch })
                .collect();
            c.execute(
                "UPDATE conversations SET title = ?1 WHERE id = ?2 AND title = ''",
                params![title, cid],
            )?;
        }
        c.execute("UPDATE conversations SET updated_at = ?1 WHERE id = ?2", params![t, cid])?;
        Ok(Message {
            id,
            conversation_id: cid,
            role: role.to_string(),
            content: content.to_string(),
            created_at: t,
        })
    }

    /// Доступ к соединению для модулей, работающих с той же базой (например, память).
    pub fn with_conn<R>(&self, f: impl FnOnce(&Connection) -> R) -> R {
        let c = self.0.lock().unwrap();
        f(&c)
    }

    pub fn get_setting(&self, key: &str) -> rusqlite::Result<Option<String>> {
        self.0
            .lock()
            .unwrap()
            .query_row("SELECT value FROM settings WHERE key = ?1", params![key], |r| r.get(0))
            .optional()
    }

    pub fn set_setting(&self, key: &str, value: &str) -> rusqlite::Result<()> {
        self.0.lock().unwrap().execute(
            "INSERT INTO settings(key, value) VALUES(?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn delete(&self, cid: i64) -> rusqlite::Result<()> {
        self.0.lock().unwrap().execute("DELETE FROM conversations WHERE id = ?1", params![cid])?;
        Ok(())
    }

    pub fn clear(&self) -> rusqlite::Result<()> {
        self.0.lock().unwrap().execute("DELETE FROM conversations", [])?;
        Ok(())
    }
}

fn e(err: rusqlite::Error) -> String {
    err.to_string()
}

#[tauri::command]
pub fn list_conversations(h: State<'_, History>) -> Result<Vec<Conversation>, String> {
    h.list().map_err(e)
}

#[tauri::command]
pub fn create_conversation(h: State<'_, History>) -> Result<Conversation, String> {
    h.create().map_err(e)
}

#[tauri::command]
pub fn get_messages(h: State<'_, History>, conversation_id: i64, limit: Option<i64>) -> Result<Vec<Message>, String> {
    h.messages_tail(conversation_id, limit.unwrap_or(400).clamp(20, 20_000)).map_err(e)
}

#[tauri::command]
pub fn delete_conversation(h: State<'_, History>, conversation_id: i64) -> Result<(), String> {
    h.delete(conversation_id).map_err(e)
}

#[tauri::command]
pub fn clear_history(h: State<'_, History>) -> Result<(), String> {
    h.clear().map_err(e)
}
}

use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub sphere_x: Option<i32>,
    pub sphere_y: Option<i32>,
    pub autostart_initialized: bool,
    pub autostart_disabled: bool,
    /// Пользователь скрыл сферу (приложение доступно из трея и по горячей клавише).
    pub sphere_hidden: bool,
}

pub struct Storage {
    path: Option<PathBuf>,
    data: Mutex<Settings>,
}

/// Никогда не падает: при проблемах с диском работает в памяти.
pub fn init(app: &AppHandle) {
    let dir = app
        .path()
        .app_data_dir()
        .ok()
        .filter(|d| fs::create_dir_all(d).is_ok());

    let settings_path = dir.as_ref().map(|d| d.join("settings.json"));
    let data = settings_path
        .as_ref()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    app.manage(Storage { path: settings_path, data: Mutex::new(data) });

    let hist = dir
        .as_ref()
        .and_then(|d| history::History::open(&d.join("history.db")).ok())
        .or_else(|| {
            eprintln!("storage: history.db недоступна, история только в памяти");
            history::History::in_memory().ok()
        })
        .expect("sqlite in-memory");
    app.manage(hist);
}

impl Storage {
    pub fn get(&self) -> Settings {
        self.data.lock().unwrap().clone()
    }

    pub fn update(&self, f: impl FnOnce(&mut Settings)) {
        let mut d = self.data.lock().unwrap();
        f(&mut d);
        if let (Some(p), Ok(json)) = (&self.path, serde_json::to_string_pretty(&*d)) {
            if let Err(e) = fs::write(p, json) {
                eprintln!("storage: не удалось записать настройки: {e}");
            }
        }
    }
}

/// Простой лог в %APPDATA%\app.prism.desktop\prism.log (без секретов).
pub fn log(app: &AppHandle, msg: &str) {
    use std::io::Write;
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = fs::create_dir_all(&dir);
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(dir.join("prism.log")) {
            let _ = writeln!(f, "{msg}");
        }
    }
}
