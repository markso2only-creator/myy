//! Статистика использования: запрос → строка в таблице `usage` (та же база history.db).
//! Метрики берутся из финального пакета Ollama (время, токены), ничего не выдумывается.
use crate::storage::history::History;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::sync::OnceLock;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};

static START: OnceLock<Instant> = OnceLock::new();

pub fn init() {
    let _ = START.get_or_init(Instant::now);
}

const DDL: &str = "
CREATE TABLE IF NOT EXISTS usage(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  model TEXT NOT NULL,
  total_ms INTEGER NOT NULL,
  prompt_tokens INTEGER NOT NULL,
  gen_tokens INTEGER NOT NULL,
  eval_ms INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage(ts);";

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub struct Sample {
    pub total_ms: i64,
    pub prompt_tokens: i64,
    pub gen_tokens: i64,
    pub eval_ms: i64,
}

pub fn record(app: &AppHandle, model: &str, s: &Sample) {
    let h = app.state::<History>();
    h.with_conn(|c| {
        let _ = c.execute_batch(DDL);
        let _ = c.execute(
            "INSERT INTO usage(ts, model, total_ms, prompt_tokens, gen_tokens, eval_ms) VALUES(?1, ?2, ?3, ?4, ?5, ?6)",
            params![now(), model, s.total_ms, s.prompt_tokens, s.gen_tokens, s.eval_ms],
        );
    });
}

#[derive(Serialize)]
pub struct ModelStat {
    pub model: String,
    pub requests: i64,
    pub avg_ms: i64,
    pub gen_tokens: i64,
}

#[derive(Serialize)]
pub struct DayStat {
    pub day: String,
    pub requests: i64,
}

#[derive(Serialize)]
pub struct Summary {
    pub requests: i64,
    pub avg_ms: i64,
    pub prompt_tokens: i64,
    pub gen_tokens: i64,
    pub avg_tps: f64,
    pub uptime_secs: u64,
    pub conversations: i64,
    pub messages: i64,
    pub models: Vec<ModelStat>,
    pub days: Vec<DayStat>,
}

fn summary_inner(c: &Connection, days: i64) -> rusqlite::Result<Summary> {
    c.execute_batch(DDL)?;
    let since = now() - days * 86_400;
    let (requests, avg_ms, prompt_tokens, gen_tokens, eval_ms): (i64, i64, i64, i64, i64) = c.query_row(
        "SELECT COUNT(*), COALESCE(CAST(AVG(total_ms) AS INTEGER), 0), COALESCE(SUM(prompt_tokens), 0), \
         COALESCE(SUM(gen_tokens), 0), COALESCE(SUM(eval_ms), 0) FROM usage WHERE ts >= ?1",
        params![since],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    let avg_tps = if eval_ms > 0 { gen_tokens as f64 / (eval_ms as f64 / 1000.0) } else { 0.0 };

    let models = {
        let mut st = c.prepare(
            "SELECT model, COUNT(*), COALESCE(CAST(AVG(total_ms) AS INTEGER), 0), COALESCE(SUM(gen_tokens), 0) \
             FROM usage WHERE ts >= ?1 GROUP BY model ORDER BY COUNT(*) DESC LIMIT 20",
        )?;
        let rows = st.query_map(params![since], |r| {
            Ok(ModelStat { model: r.get(0)?, requests: r.get(1)?, avg_ms: r.get(2)?, gen_tokens: r.get(3)? })
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    let day_rows = {
        let mut st = c.prepare(
            "SELECT strftime('%Y-%m-%d', ts, 'unixepoch', 'localtime') AS d, COUNT(*) \
             FROM usage WHERE ts >= ?1 GROUP BY d ORDER BY d",
        )?;
        let rows = st.query_map(params![since], |r| Ok(DayStat { day: r.get(0)?, requests: r.get(1)? }))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    let conversations: i64 = c.query_row("SELECT COUNT(*) FROM conversations", [], |r| r.get(0))?;
    let messages: i64 = c.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))?;
    let uptime_secs = START.get().map(|t| t.elapsed().as_secs()).unwrap_or(0);

    Ok(Summary {
        requests,
        avg_ms,
        prompt_tokens,
        gen_tokens,
        avg_tps,
        uptime_secs,
        conversations,
        messages,
        models,
        days: day_rows,
    })
}

#[tauri::command]
pub fn stats_summary(h: State<'_, History>, days: i64) -> Result<Summary, String> {
    h.with_conn(|c| summary_inner(c, days.clamp(1, 365))).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn stats_clear(h: State<'_, History>) -> Result<(), String> {
    h.with_conn(|c| {
        c.execute_batch(DDL)?;
        c.execute("DELETE FROM usage", []).map(|_| ())
    })
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summary_counts_and_clear() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE conversations(id INTEGER PRIMARY KEY, title TEXT);
             CREATE TABLE messages(id INTEGER PRIMARY KEY, conversation_id INTEGER, role TEXT, content TEXT, created_at INTEGER);",
        )
        .unwrap();
        c.execute_batch(DDL).unwrap();
        for (m, ms) in [("a", 1000_i64), ("a", 3000), ("b", 500)] {
            c.execute(
                "INSERT INTO usage(ts, model, total_ms, prompt_tokens, gen_tokens, eval_ms) VALUES(?1, ?2, ?3, 10, 20, 500)",
                params![now(), m, ms],
            )
            .unwrap();
        }
        let s = summary_inner(&c, 7).unwrap();
        assert_eq!(s.requests, 3);
        assert_eq!(s.gen_tokens, 60);
        assert_eq!(s.models.len(), 2);
        assert_eq!(s.models[0].model, "a");
        assert_eq!(s.models[0].avg_ms, 2000);
        assert_eq!(s.days.len(), 1);
        assert!((s.avg_tps - 40.0).abs() < 0.01);
    }
}
