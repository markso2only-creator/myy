//! Agent Core PRISM: быстрый маршрутизатор намерений.
//! Решает по правилам, без вызова модели (нулевая задержка): команда памяти, нужен ли поиск
//! в интернете, нужны ли воспоминания и фрагменты прошлых чатов. Простые вопросы и болтовня
//! идут напрямую в модель, без лишних инструментов.

use super::memory;

#[derive(Debug, PartialEq)]
pub enum Intent {
    /// «Запомни …» — сохранить факт.
    Remember(String),
    /// «Забудь …» — удалить похожую запись.
    Forget(String),
    /// Сложная задача: план, этапы, проверка (Task Planner).
    Task(String),
    /// Обычный разговор с моделью.
    Chat,
}

#[derive(Debug)]
pub struct Decision {
    pub intent: Intent,
    pub smalltalk: bool,
    pub search_web: bool,
    pub auto_web: bool,
    pub use_memory: bool,
    pub recall: bool,
    /// Углублённое исследование: несколько запросов и больше источников.
    pub research: bool,
    /// Поисковые запросы (пусто, если поиск не нужен).
    pub queries: Vec<String>,
}

/// Ссылка на прошлые разговоры: нужен поиск по старым чатам.
pub fn needs_recall(text: &str) -> bool {
    let q = text.to_lowercase();
    [
        "в прошлый раз", "раньше мы", "мы обсуждали", "ты говорил", "ты писал", "я говорил",
        "я писал", "помнишь", "что я просил", "как мы решили", "мы договорились",
    ]
    .iter()
    .any(|c| q.contains(c))
}

/// web_mode: "auto" | "on" | "off".
pub fn decide(text: &str, web_mode: &str) -> Decision {
    let intent = if let Some(f) = memory::parse_remember(text) {
        Intent::Remember(f)
    } else if let Some(q) = memory::parse_forget(text) {
        Intent::Forget(q)
    } else if let Some(t) = parse_task(text) {
        Intent::Task(t)
    } else {
        Intent::Chat
    };
    let chat = intent == Intent::Chat;
    let smalltalk = is_smalltalk(text);
    let auto_web = chat && !smalltalk && web_mode == "auto" && should_auto_search(text);
    let search_web = chat && !smalltalk && (web_mode == "on" || auto_web);
    let research = search_web && is_research(text);
    let queries = if search_web { plan_queries(text, research) } else { Vec::new() };
    Decision {
        intent,
        smalltalk,
        search_web,
        auto_web,
        use_memory: chat && !smalltalk,
        recall: chat && needs_recall(text),
        research,
        queries,
    }
}

/// Сложная задача: явная команда («задача: …», «/задача …») или «создай/разработай/… + крупный объект».
pub fn parse_task(text: &str) -> Option<String> {
    let t = text.trim();
    for p in ["задача:", "/задача", "/task", "/план", "план:"] {
        if let Some(rest) = memory::strip_prefix_ci(t, p) {
            let rest = rest.trim();
            if rest.chars().count() >= 6 {
                return Some(rest.to_string());
            }
        }
    }
    let lower = t.to_lowercase();
    let words: Vec<&str> = lower.split_whitespace().collect();
    let verbs = ["создай", "сделай", "разработай", "напиши", "спроектируй", "составь", "подготовь", "спланируй", "организуй"];
    let objects = [
        "сайт", "лендинг", "приложени", "программ", "бота", "игру", "презентаци", "бизнес-план", "бизнес план",
        "отчёт", "отчет", "стратеги", "сценарий", "скрипт", "план ",
    ];
    let padded = format!("{lower} ");
    if words.len() >= 3 && verbs.contains(&words[0]) && objects.iter().any(|o| padded.contains(o)) {
        return Some(t.to_string());
    }
    None
}

/// Нужно ли углублённое исследование (сравнение, обзор, длинный вопрос).
pub fn is_research(text: &str) -> bool {
    let q = text.to_lowercase();
    let cues = [
        "сравни", "сравнение", "отличия", "чем отличается", "что лучше", " vs ", "versus", "исследуй",
        "исследование", "изучи", "обзор", "анализ", "плюсы и минусы", "подробно", "в деталях",
    ];
    cues.iter().any(|c| q.contains(c)) || q.split_whitespace().count() >= 12
}

const COMMAND_WORDS: &[&str] = &[
    "сравни", "сравнить", "что", "лучше", "чем", "отличается", "расскажи", "найди", "объясни", "подробно",
    "про", "об", "изучи", "исследуй", "сделай", "обзор",
];

fn strip_commands(text: &str) -> String {
    text.split_whitespace()
        .filter(|w| !COMMAND_WORDS.contains(&w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase().as_str()))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Поисковые запросы без вызова модели. Обычный вопрос — один запрос.
/// Исследование — до трёх: исходный, по каждой стороне сравнения («X или Y», «X vs Y») и по ключевым словам.
pub fn plan_queries(text: &str, research: bool) -> Vec<String> {
    let base = super::web::make_query(text);
    let mut qs = vec![base.clone()];
    if research {
        let lower = text.to_lowercase();
        for sep in [" vs. ", " vs ", " versus ", " против ", " или "] {
            if lower.contains(sep) {
                for part in lower.split(sep) {
                    let p = strip_commands(part.trim_matches(|c: char| !c.is_alphanumeric() && !c.is_whitespace()));
                    if (3..=80).contains(&p.chars().count()) {
                        qs.push(p);
                    }
                }
                break;
            }
        }
        if qs.len() == 1 {
            let kw: String = strip_commands(&lower).split_whitespace().take(6).collect::<Vec<_>>().join(" ");
            if kw.split_whitespace().count() >= 2 && kw != base.to_lowercase() {
                qs.push(kw);
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    qs.retain(|q| seen.insert(q.to_lowercase()));
    qs.truncate(3);
    qs
}

/// Эвристика первого уровня: свежие и изменчивые факты требуют интернета
/// даже если пользователь не нажимал кнопку поиска. Это не заменяет полноценный
/// агент-планировщик, но убирает необходимость вручную включать поиск для новостей,
/// цен, погоды, версий и других актуальных сведений.
pub fn should_auto_search(text: &str) -> bool {
    let q = text.to_lowercase();
    let cues = [
        "найди в интернете", "поищи в интернете", "поищи в сети", "найди в сети",
        "проверь в интернете", "посмотри в интернете", "загугли",
        "последние новости", "свежие новости", "новости сегодня", "новости за сегодня",
        "актуальная информация", "актуальные данные", "на данный момент",
        "прямо сейчас", "на сегодня", "сегодняшняя", "сегодняшний курс",
        "погода", "прогноз погоды", "курс доллара", "курс евро", "курс валют",
        "сколько стоит сейчас", "текущая цена", "актуальная цена",
        "последняя версия", "последнее обновление", "вышло ли обновление",
        "когда выйдет", "дата выхода", "расписание на сегодня",
        "кто сейчас", "состав команды сейчас", "результат матча",
        "latest news", "current price", "price today", "weather today",
        "current version", "latest version", "release date", "today's",
        "right now", "look up online", "search the web"
    ];
    cues.iter().any(|cue| q.contains(cue))
}

/// Приветствия, благодарности и короткая болтовня: интернет не нужен,
/// даже если включена кнопка поиска.
pub fn is_smalltalk(text: &str) -> bool {
    let q: String = text
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric() || c.is_whitespace())
        .collect();
    let q = q.trim();
    if q.is_empty() {
        return true;
    }
    let words = q.split_whitespace().count();
    let smalltalk = [
        "привет", "приветик", "здравствуй", "здравствуйте", "здарова", "хай", "хэй", "добрый день",
        "добрый вечер", "доброе утро", "доброй ночи", "пока", "до свидания", "спасибо", "благодарю",
        "ок", "окей", "хорошо", "понял", "понятно", "ясно", "круто", "отлично", "ага", "да", "нет",
        "как дела", "что делаешь", "ты тут", "hello", "hi", "hey", "thanks", "thank you", "bye", "ok",
    ];
    words <= 4 && smalltalk.iter().any(|g| q == *g || q.starts_with(&format!("{g} ")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smalltalk_skips_everything() {
        let d = decide("привет", "on");
        assert!(d.smalltalk && !d.search_web && !d.use_memory);
    }

    #[test]
    fn off_mode_never_searches() {
        assert!(!decide("последние новости", "off").search_web);
    }

    #[test]
    fn on_mode_searches_regular_questions() {
        assert!(decide("расскажи про вулканы Камчатки", "on").search_web);
    }

    #[test]
    fn memory_commands_are_detected() {
        assert_eq!(decide("Запомни, что я люблю чай", "auto").intent, Intent::Remember("я люблю чай".into()));
        assert!(matches!(decide("забудь про чай", "auto").intent, Intent::Forget(_)));
        let d = decide("запомни мой проект называется PRISM", "on");
        assert!(!d.search_web && !d.use_memory);
    }

    #[test]
    fn task_detection() {
        assert!(parse_task("Создай сайт для магазина").is_some());
        assert!(parse_task("Задача: подготовь план запуска приложения").is_some());
        assert!(parse_task("напиши стих про осень").is_none());
        assert!(parse_task("привет").is_none());
        assert!(matches!(decide("создай сайт для магазина", "auto").intent, Intent::Task(_)));
        let d = decide("создай сайт для магазина", "on");
        assert!(!d.search_web && !d.use_memory);
    }

    #[test]
    fn research_queries() {
        assert!(!is_research("какая погода сегодня"));
        assert!(is_research("сравни Rust или Go для серверов"));
        let q = plan_queries("сравни Rust или Go для серверов", true);
        assert!(q.len() >= 2 && q.len() <= 3);
        assert_eq!(plan_queries("какой курс доллара", false).len(), 1);
        let d = decide("сравни Rust или Go для серверов", "on");
        assert!(d.research && d.queries.len() >= 2);
    }

    #[test]
    fn recall_cues() {
        assert!(decide("помнишь, что мы обсуждали про сайт?", "auto").recall);
        assert!(!decide("напиши стих", "auto").recall);
    }
}
