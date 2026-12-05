//! Каталог локальных моделей: единый источник для менеджера моделей и первоначальной настройки.
//! Размеры и требования к ОЗУ — ориентировочные (q4-квантизация, контекст 3–4 тыс. токенов),
//! они не измерялись на конкретном ПК. Лицензии указаны по страницам моделей — пользователь
//! должен сам ознакомиться с условиями перед использованием.

use serde::Serialize;

#[derive(Serialize, Clone)]
pub struct GgufSource {
    pub repo: &'static str,
    pub file: &'static str,
}

#[derive(Serialize, Clone)]
pub struct CatalogModel {
    pub id: &'static str,
    pub title: &'static str,
    /// fast | balance | code | think | heavy
    pub group: &'static str,
    pub purpose: &'static str,
    /// Тег в библиотеке Ollama (если модель доступна через Ollama).
    pub ollama: Option<&'static str>,
    /// Файл GGUF для встроенного движка llama.cpp (если есть).
    pub gguf: Option<GgufSource>,
    /// Ориентировочный размер загрузки, ГБ.
    pub size_gb: f32,
    /// Рекомендуемый минимум оперативной памяти, ГБ.
    pub ram_gb: u32,
    pub license: &'static str,
}

#[allow(clippy::too_many_arguments)]
fn m(
    id: &'static str,
    title: &'static str,
    group: &'static str,
    purpose: &'static str,
    ollama: Option<&'static str>,
    size_gb: f32,
    ram_gb: u32,
    license: &'static str,
) -> CatalogModel {
    CatalogModel { id, title, group, purpose, ollama, gguf: None, size_gb, ram_gb, license }
}

pub fn all() -> Vec<CatalogModel> {
    let mut v = vec![
        m("qwen2.5-0.5b", "Qwen 2.5 · 0.5B", "fast", "Для самых слабых ПК: простые ответы, русский базовый", Some("qwen2.5:0.5b"), 0.4, 2, "Apache-2.0"),
        m("qwen3-0.6b", "Qwen 3 · 0.6B", "fast", "Очень быстрая, короткие ответы", Some("qwen3:0.6b"), 0.5, 2, "Apache-2.0"),
        m("gemma3-1b", "Gemma 3 · 1B", "fast", "Лёгкая модель Google, русский средний", Some("gemma3:1b"), 0.8, 3, "Gemma Terms of Use"),
        m("llama3.2-1b", "Llama 3.2 · 1B", "fast", "Компактная, английский лучше русского", Some("llama3.2:1b"), 1.3, 3, "Llama 3.2 Community License"),
        m("qwen2.5-1.5b", "Qwen 2.5 · 1.5B", "fast", "Надёжный выбор для старта: понимает русский", Some("qwen2.5:1.5b"), 1.0, 4, "Apache-2.0"),
        m("granite4-1b", "Granite 4 · 1B", "fast", "Быстрая модель IBM, чёткие ответы", Some("granite4:1b"), 1.5, 4, "Apache-2.0"),
        m("qwen3-1.7b", "Qwen 3 · 1.7B", "balance", "Быстрая и лучше рассуждает, русский хороший", Some("qwen3:1.7b"), 1.4, 4, "Apache-2.0"),
        m("qwen3.5-2b", "Qwen 3.5 · 2B", "balance", "Новее и умнее 0.8B, быстрая", Some("qwen3.5:2b"), 1.2, 4, "см. страницу модели"),
        m("qwen2.5-3b", "Qwen 2.5 · 3B", "balance", "Умнее 1.5B, помещается в 6 ГБ ОЗУ", Some("qwen2.5:3b"), 1.9, 6, "Qwen Research (некоммерческая)"),
        m("llama3.2-3b", "Llama 3.2 · 3B", "balance", "Универсальная, английский лучше русского", Some("llama3.2:3b"), 2.0, 6, "Llama 3.2 Community License"),
        m("phi4-mini", "Phi-4 mini", "balance", "Сильна в логике и коде, русский слабее", Some("phi4-mini"), 2.5, 6, "MIT"),
        m("qwen3-4b", "Qwen 3 · 4B", "balance", "Умная, медленнее на слабом железе", Some("qwen3:4b"), 2.5, 8, "Apache-2.0"),
        m("gemma3-4b", "Gemma 3 · 4B", "balance", "Качественный русский", Some("gemma3:4b"), 3.3, 8, "Gemma Terms of Use"),
        m("qwen2.5-coder-1.5b", "Qwen 2.5 Coder · 1.5B", "code", "Быстрый помощник для кода", Some("qwen2.5-coder:1.5b"), 1.0, 4, "Apache-2.0"),
        m("qwen2.5-coder-3b", "Qwen 2.5 Coder · 3B", "code", "Точнее для кода", Some("qwen2.5-coder:3b"), 1.9, 6, "Qwen Research (некоммерческая)"),
        m("deepseek-r1-1.5b", "DeepSeek-R1 · 1.5B", "think", "Показывает ход рассуждений, медленнее", Some("deepseek-r1:1.5b"), 1.1, 4, "MIT"),
        m("qwen2.5-7b", "Qwen 2.5 · 7B", "heavy", "Намного умнее, нужно много памяти", Some("qwen2.5:7b"), 4.7, 10, "Apache-2.0"),
        m("llama3.1-8b", "Llama 3.1 · 8B", "heavy", "Сильная, но тяжёлая", Some("llama3.1:8b"), 4.9, 12, "Llama 3.1 Community License"),
    ];
    // Модели для встроенного движка (GGUF, Hugging Face). Имена файлов сверены по спискам файлов репозиториев.
    v.push(CatalogModel {
        gguf: Some(GgufSource { repo: "Qwen/Qwen2.5-1.5B-Instruct-GGUF", file: "qwen2.5-1.5b-instruct-q4_k_m.gguf" }),
        ..m("gguf-qwen2.5-1.5b", "Qwen 2.5 · 1.5B (встроенный движок)", "fast", "Работает без Ollama, русский понимает", None, 1.12, 4, "Apache-2.0")
    });
    v.push(CatalogModel {
        gguf: Some(GgufSource { repo: "Qwen/Qwen3-1.7B-GGUF", file: "Qwen3-1.7B-Q8_0.gguf" }),
        ..m("gguf-qwen3-1.7b", "Qwen 3 · 1.7B (встроенный движок)", "balance", "Работает без Ollama, точнее 1.5B, но тяжелее (Q8)", None, 2.17, 5, "Apache-2.0")
    });
    v.push(CatalogModel {
        gguf: Some(GgufSource { repo: "bartowski/Llama-3.2-3B-Instruct-GGUF", file: "Llama-3.2-3B-Instruct-Q4_K_M.gguf" }),
        ..m("gguf-llama3.2-3b", "Llama 3.2 · 3B (встроенный движок)", "balance", "Работает без Ollama, универсальная", None, 2.02, 6, "Llama 3.2 Community License")
    });
    v
}

pub fn find(id: &str) -> Option<CatalogModel> {
    all().into_iter().find(|m| m.id == id)
}

#[tauri::command]
pub fn catalog_list() -> Vec<CatalogModel> {
    all()
}

/// Подбор модели по объёму оперативной памяти: самая сильная из «быстрых/сбалансированных»,
/// которая помещается с запасом (требование ≤ 75% ОЗУ), иначе самая лёгкая.
pub fn recommend(ram_total_mb: u64) -> Option<CatalogModel> {
    let ram_gb = ram_total_mb as f32 / 1024.0;
    let ok = |m: &CatalogModel| {
        m.ollama.is_some()
            && matches!(m.group, "fast" | "balance")
            && m.ram_gb as f32 <= ram_gb * 0.75
            && m.license != "Qwen Research (некоммерческая)"
    };
    // Предпочитаем проверенные «рабочие лошадки» по порядку.
    for id in ["qwen3-4b", "qwen3-1.7b", "qwen2.5-1.5b", "qwen3-0.6b", "qwen2.5-0.5b"] {
        if let Some(m) = find(id) {
            if ok(&m) {
                return Some(m);
            }
        }
    }
    find("qwen2.5-0.5b")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_unique_and_sources_valid() {
        let list = all();
        let mut ids: Vec<_> = list.iter().map(|m| m.id).collect();
        ids.sort();
        let n = ids.len();
        ids.dedup();
        assert_eq!(n, ids.len(), "повторяющиеся id в каталоге");
        for m in &list {
            assert!(m.ollama.is_some() || m.gguf.is_some(), "{}: нет источника", m.id);
            if let Some(g) = &m.gguf {
                assert!(super::super::llamacpp::valid_gguf_name(g.file), "{}: плохое имя файла", m.id);
            }
        }
    }

    #[test]
    fn recommend_scales_with_ram() {
        assert_eq!(recommend(2 * 1024).unwrap().id, "qwen2.5-0.5b");
        assert_eq!(recommend(4 * 1024).unwrap().id, "qwen3-0.6b");
        assert_eq!(recommend(6 * 1024).unwrap().id, "qwen3-1.7b");
        assert_eq!(recommend(8 * 1024).unwrap().id, "qwen3-1.7b");
        assert_eq!(recommend(12 * 1024).unwrap().id, "qwen3-4b");
    }
}
