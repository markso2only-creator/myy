//! Возможности модели: чат, код, vision, инструменты, рассуждение, эмбеддинги.
//! Чистые функции без Tauri (тестируются отдельно). Источник сведений:
//! * локальная модель Ollama — поле `capabilities` из `/api/show` (достоверно, если Ollama ответила);
//! * иначе (облачные и внешние API, Ollama недоступна) — приблизительная оценка по имени модели.
//! Оценка по имени помечается `source = "name"`, интерфейс показывает её как «по названию».
use super::vision_core::name_looks_vision;
use serde::Serialize;

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct ModelCaps {
    /// Может вести диалог (не модель-эмбеддер).
    pub chat: bool,
    pub code: bool,
    pub vision: bool,
    pub tools: bool,
    pub reasoning: bool,
    pub embedding: bool,
    /// "ollama" — сообщила Ollama; "name" — оценка по названию.
    pub source: String,
    /// Хоть что-то о модели удалось определить (для «по названию»).
    pub known: bool,
}

/// Имя без префикса провайдера: "remote::openai::gpt-4o" → "gpt-4o".
fn bare(model: &str) -> String {
    model.rsplit("::").next().unwrap_or(model).to_lowercase()
}

fn any(m: &str, keys: &[&str]) -> bool {
    keys.iter().any(|k| m.contains(k))
}

pub fn is_embedding_name(m: &str) -> bool {
    any(m, &["embed", "bge-", "minilm", "e5-", "gte-", "arctic-embed", "snowflake-arctic-embed"])
}

fn code_by_name(m: &str) -> bool {
    any(m, &["coder", "codestral", "starcoder", "codellama", "codegemma", "devstral", "granite-code", "-code", "code-"])
}

/// Оценка по названию (приблизительная).
pub fn caps_by_name(model: &str) -> ModelCaps {
    let m = bare(model);
    let embedding = is_embedding_name(&m);
    let vision = !embedding && name_looks_vision(&m);
    let reasoning = !embedding && any(&m, &["deepseek-r1", "-r1", "qwq", "reason", "thinking", "qwen3", "gpt-oss", "magistral", "phi4-reasoning", "gpt-5"])
        || ["o1", "o3", "o4"].iter().any(|p| m == *p || m.starts_with(&format!("{p}-")));
    let tools = !embedding
        && any(
            &m,
            &["qwen3", "qwen2.5", "llama3.1", "llama3.2", "llama3.3", "llama4", "mistral", "mixtral", "command-r", "gpt-oss", "gpt-4", "gpt-5", "claude", "gemini", "hermes", "firefunction", "granite3", "devstral", "magistral", "deepseek-v3", "grok"],
        );
    let code = !embedding && code_by_name(&m);
    let known = embedding || vision || reasoning || tools || code;
    ModelCaps { chat: !embedding, code, vision, tools, reasoning, embedding, source: "name".into(), known }
}

/// По списку capabilities от Ollama (`completion`, `vision`, `tools`, `thinking`, `embedding`, `insert`).
pub fn caps_from_ollama(model: &str, caps: &[String]) -> ModelCaps {
    let has = |k: &str| caps.iter().any(|c| c == k);
    let embedding = has("embedding") && !has("completion");
    let m = bare(model);
    ModelCaps {
        chat: !embedding,
        code: !embedding && code_by_name(&m), // Ollama не сообщает «умеет код» — это оценка по названию
        vision: has("vision"),
        tools: has("tools"),
        reasoning: has("thinking"),
        embedding,
        source: "ollama".into(),
        known: true,
    }
}

/// Если выбранная роутером модель не умеет вести диалог (эмбеддинги), возвращает причину замены на текущую.
pub fn chat_guard(chosen: &str, current: &str) -> Option<String> {
    if chosen != current && !caps_by_name(chosen).chat {
        Some(format!("Модель «{}» предназначена для поиска (эмбеддинги) и не отвечает в чате; оставлена выбранная модель", bare(chosen)))
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedding_models_cannot_chat() {
        for m in ["nomic-embed-text", "bge-m3", "mxbai-embed-large", "all-minilm", "remote::openai::text-embedding-3-small"] {
            let c = caps_by_name(m);
            assert!(c.embedding && !c.chat && !c.tools && !c.vision, "{m}");
        }
        assert!(caps_by_name("qwen3:4b").chat);
    }

    #[test]
    fn name_heuristics() {
        let c = caps_by_name("qwen2.5-coder:7b");
        assert!(c.code && c.tools && c.chat);
        let c = caps_by_name("deepseek-r1:8b");
        assert!(c.reasoning && c.chat && !c.vision);
        let c = caps_by_name("gemma3:4b");
        assert!(c.vision && c.chat);
        let c = caps_by_name("gemma3:1b");
        assert!(!c.vision);
        let c = caps_by_name("remote::openai::gpt-4o");
        assert!(c.tools && c.known);
        let c = caps_by_name("some-unknown-model");
        assert!(c.chat && !c.known && !c.tools && !c.vision);
        assert_eq!(c.source, "name");
    }

    #[test]
    fn ollama_caps_win() {
        let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let c = caps_from_ollama("whatever:1b", &v(&["completion", "vision", "tools"]));
        assert!(c.vision && c.tools && c.chat && !c.reasoning && c.source == "ollama");
        let c = caps_from_ollama("qwen3:4b", &v(&["completion", "thinking"]));
        assert!(c.reasoning && !c.tools); // Ollama сказала «нет tools» — доверяем ей, а не названию
        let c = caps_from_ollama("nomic-embed-text", &v(&["embedding"]));
        assert!(c.embedding && !c.chat);
    }

    #[test]
    fn guard_keeps_current_for_embedders() {
        assert!(chat_guard("nomic-embed-text", "qwen3:4b").is_some());
        assert!(chat_guard("qwen3:4b", "qwen3:4b").is_none());
        assert!(chat_guard("llama3.2:3b", "qwen3:4b").is_none());
    }
}
