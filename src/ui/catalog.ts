// PRISM v16 — каталог моделей. Только реально существующие модели из библиотеки Ollama (ollama.com/library).
// Размеры — приблизительный размер загрузки стандартного тега (обычно квантизация Q4_K_M) по данным библиотеки Ollama;
// точный размер приложение показывает при скачивании. Требования к ОЗУ — ОЦЕНКА (размер × 1,25 + 1 ГБ запас на контекст и систему),
// а не измерение. Поддержка русского — по заявленным разработчиком языкам и общей практике (good/medium/weak), не бенчмарк.

export type Category = "fast" | "general" | "reasoning" | "code" | "vision" | "embedding" | "heavy";
export type RuLevel = "good" | "medium" | "weak" | "n/a";
export type Engine = "Ollama" | "llama.cpp";

export interface ModelInfo {
  id: string;          // тег Ollama, например "qwen3:4b"
  name: string;        // человекочитаемое имя
  developer: string;
  family: string;
  params: string;      // число параметров
  category: Category;
  purpose: string;     // назначение и возможности
  caps: ("chat" | "code" | "reasoning" | "vision" | "tools" | "embedding" | "multilingual")[];
  sizeGb: number;      // размер загрузки, ГБ
  engines: Engine[];
  license: string;
  ru: RuLevel;
  local: true;         // все модели запускаются локально
  source: string;      // страница модели
  gguf?: { url: string; file: string }; // официальный GGUF для llama.cpp (если известен)
}

export const CATEGORY_LABEL: Record<Category, string> = {
  fast: "⚡ Быстрые (слабые ПК)",
  general: "⚖ Универсальные",
  reasoning: "🧠 Рассуждающие",
  code: "💻 Для кода",
  vision: "👁 Vision (изображения)",
  embedding: "🔎 Эмбеддинги (поиск)",
  heavy: "🏋 Тяжёлые (мощный ПК)",
};
export const RU_LABEL: Record<RuLevel, string> = { good: "хороший", medium: "средний", weak: "слабый", "n/a": "не применимо" };

const lib = (n: string) => `https://ollama.com/library/${n}`;
const hfq = (repo: string, file: string) => ({ url: `https://huggingface.co/Qwen/${repo}/resolve/main/${file}`, file: file.toLowerCase() });
type Draft = Omit<ModelInfo, "local" | "engines" | "source"> & { engines?: Engine[]; source?: string };
const m = (d: Draft): ModelInfo => ({
  ...d, local: true,
  engines: d.engines ?? (d.gguf ? ["Ollama", "llama.cpp"] : ["Ollama"]),
  source: d.source ?? lib(d.id.split(":")[0]),
});

const A2 = "Apache 2.0";
export const MODELS: ModelInfo[] = [
  // ── Qwen3 (Alibaba) ──
  m({ id: "qwen3.5:0.8b", name: "Qwen3.5 0.8B", developer: "Alibaba (Qwen)", family: "Qwen3.5", params: "0.8B", category: "fast", purpose: "Самая лёгкая Qwen3.5: короткие ответы и простые картинки.", caps: ["chat", "reasoning", "vision", "tools", "multilingual"], sizeGb: 1.2, license: A2, ru: "medium" }),
  m({ id: "qwen3.5:2b", name: "Qwen3.5 2B", developer: "Alibaba (Qwen)", family: "Qwen3.5", params: "2B", category: "fast", purpose: "Лёгкая мультимодальная модель для слабых ПК.", caps: ["chat", "reasoning", "vision", "tools", "multilingual"], sizeGb: 2.7, license: A2, ru: "good" }),
  m({ id: "qwen3.5:4b", name: "Qwen3.5 4B", developer: "Alibaba (Qwen)", family: "Qwen3.5", params: "4B", category: "general", purpose: "Универсальная модель с пониманием изображений.", caps: ["chat", "reasoning", "vision", "tools", "multilingual"], sizeGb: 3.3, license: A2, ru: "good" }),
  m({ id: "qwen3.5:9b", name: "Qwen3.5 9B", developer: "Alibaba (Qwen)", family: "Qwen3.5", params: "9B", category: "general", purpose: "Сильная универсальная модель с изображениями и инструментами.", caps: ["chat", "reasoning", "vision", "tools", "multilingual"], sizeGb: 6.6, license: A2, ru: "good" }),
  m({ id: "qwen3.5:27b", name: "Qwen3.5 27B", developer: "Alibaba (Qwen)", family: "Qwen3.5", params: "27B", category: "heavy", purpose: "Крупная модель для мощных ПК.", caps: ["chat", "reasoning", "vision", "tools", "multilingual"], sizeGb: 17, license: A2, ru: "good" }),
  m({ id: "qwen3.5:35b", name: "Qwen3.5 35B", developer: "Alibaba (Qwen)", family: "Qwen3.5", params: "35B", category: "heavy", purpose: "Самая крупная из добавленных, нужна большая память.", caps: ["chat", "reasoning", "vision", "tools", "multilingual"], sizeGb: 22, license: A2, ru: "good" }),
  m({ id: "qwen3:0.6b", name: "Qwen3 0.6B", developer: "Alibaba (Qwen)", family: "Qwen3", params: "0.6B", category: "fast", purpose: "Самая лёгкая модель Qwen3: простые вопросы, короткие тексты, быстрый отклик на любом ПК. Режим размышлений отключается.", caps: ["chat", "multilingual"], sizeGb: 0.52, license: A2, ru: "medium", gguf: hfq("Qwen3-0.6B-GGUF", "Qwen3-0.6B-Q8_0.gguf") }),
  m({ id: "qwen3:1.7b", name: "Qwen3 1.7B", developer: "Alibaba (Qwen)", family: "Qwen3", params: "1.7B", category: "fast", purpose: "Быстрая модель с заметно лучшим пониманием русского и логикой; хороший выбор для ПК без видеокарты.", caps: ["chat", "reasoning", "multilingual"], sizeGb: 1.4, license: A2, ru: "good", gguf: hfq("Qwen3-1.7B-GGUF", "Qwen3-1.7B-Q8_0.gguf") }),
  m({ id: "qwen3:4b", name: "Qwen3 4B", developer: "Alibaba (Qwen)", family: "Qwen3", params: "4B", category: "general", purpose: "Универсальная модель для чата, текстов и рассуждений; сильна для своего размера, хорошо знает русский.", caps: ["chat", "reasoning", "tools", "multilingual"], sizeGb: 2.5, license: A2, ru: "good" }),
  m({ id: "qwen3:8b", name: "Qwen3 8B", developer: "Alibaba (Qwen)", family: "Qwen3", params: "8B", category: "general", purpose: "Сильная универсальная модель для повседневных задач, текстов, анализа и вызова инструментов.", caps: ["chat", "reasoning", "tools", "multilingual"], sizeGb: 5.2, license: A2, ru: "good" }),
  m({ id: "qwen3:14b", name: "Qwen3 14B", developer: "Alibaba (Qwen)", family: "Qwen3", params: "14B", category: "heavy", purpose: "Высокое качество ответов и рассуждений; требует мощного ПК или видеокарты с 12+ ГБ.", caps: ["chat", "reasoning", "tools", "multilingual"], sizeGb: 9.3, license: A2, ru: "good" }),
  m({ id: "qwen3:30b", name: "Qwen3 30B-A3B (MoE)", developer: "Alibaba (Qwen)", family: "Qwen3", params: "30B (3B активных)", category: "heavy", purpose: "Mixture-of-Experts: качество крупной модели при скорости, близкой к малой; нужно много памяти.", caps: ["chat", "reasoning", "tools", "multilingual"], sizeGb: 19, license: A2, ru: "good" }),
  // ── Qwen2.5 ──
  m({ id: "qwen2.5:0.5b", name: "Qwen2.5 0.5B", developer: "Alibaba (Qwen)", family: "Qwen2.5", params: "0.5B", category: "fast", purpose: "Минимальные требования; простые ответы и короткие тексты.", caps: ["chat", "multilingual"], sizeGb: 0.4, license: A2, ru: "weak", gguf: hfq("Qwen2.5-0.5B-Instruct-GGUF", "qwen2.5-0.5b-instruct-q4_k_m.gguf") }),
  m({ id: "qwen2.5:1.5b", name: "Qwen2.5 1.5B", developer: "Alibaba (Qwen)", family: "Qwen2.5", params: "1.5B", category: "fast", purpose: "Надёжная быстрая модель для чата на русском на слабых ПК.", caps: ["chat", "multilingual"], sizeGb: 0.99, license: A2, ru: "medium", gguf: hfq("Qwen2.5-1.5B-Instruct-GGUF", "qwen2.5-1.5b-instruct-q4_k_m.gguf") }),
  m({ id: "qwen2.5:3b", name: "Qwen2.5 3B", developer: "Alibaba (Qwen)", family: "Qwen2.5", params: "3B", category: "general", purpose: "Умнее 1.5B и помещается в 4 ГБ видеопамяти. Внимание: лицензия Qwen Research ограничивает коммерческое использование.", caps: ["chat", "multilingual"], sizeGb: 1.9, license: "Qwen Research License", ru: "medium", gguf: hfq("Qwen2.5-3B-Instruct-GGUF", "qwen2.5-3b-instruct-q4_k_m.gguf") }),
  m({ id: "qwen2.5:7b", name: "Qwen2.5 7B", developer: "Alibaba (Qwen)", family: "Qwen2.5", params: "7B", category: "general", purpose: "Универсальная модель: чат, тексты, переводы, структурированные ответы; хороший русский.", caps: ["chat", "tools", "multilingual"], sizeGb: 4.7, license: A2, ru: "good" }),
  m({ id: "qwen2.5:14b", name: "Qwen2.5 14B", developer: "Alibaba (Qwen)", family: "Qwen2.5", params: "14B", category: "heavy", purpose: "Высокое качество для длинных и сложных текстов; для мощных ПК.", caps: ["chat", "tools", "multilingual"], sizeGb: 9.0, license: A2, ru: "good" }),
  // ── Qwen2.5-Coder ──
  m({ id: "qwen2.5-coder:1.5b", name: "Qwen2.5-Coder 1.5B", developer: "Alibaba (Qwen)", family: "Qwen2.5-Coder", params: "1.5B", category: "code", purpose: "Лёгкая модель для кода: скрипты, объяснения, дополнение.", caps: ["code", "chat"], sizeGb: 0.99, license: A2, ru: "weak" }),
  m({ id: "qwen2.5-coder:7b", name: "Qwen2.5-Coder 7B", developer: "Alibaba (Qwen)", family: "Qwen2.5-Coder", params: "7B", category: "code", purpose: "Сильная модель для программирования: генерация, отладка, рефакторинг на многих языках.", caps: ["code", "chat"], sizeGb: 4.7, license: A2, ru: "medium" }),
  m({ id: "qwen2.5-coder:14b", name: "Qwen2.5-Coder 14B", developer: "Alibaba (Qwen)", family: "Qwen2.5-Coder", params: "14B", category: "code", purpose: "Более точная генерация и разбор кода; для мощных ПК.", caps: ["code", "chat"], sizeGb: 9.0, license: A2, ru: "medium" }),
  // ── Meta Llama ──
  m({ id: "llama3.2:1b", name: "Llama 3.2 1B", developer: "Meta", family: "Llama 3.2", params: "1.2B", category: "fast", purpose: "Компактная модель Meta для слабых ПК; лучше всего на английском.", caps: ["chat", "tools"], sizeGb: 1.3, license: "Llama 3.2 Community License", ru: "weak" }),
  m({ id: "llama3.2:3b", name: "Llama 3.2 3B", developer: "Meta", family: "Llama 3.2", params: "3.2B", category: "general", purpose: "Универсальная малая модель для диалога и суммаризации; английский заметно лучше русского.", caps: ["chat", "tools"], sizeGb: 2.0, license: "Llama 3.2 Community License", ru: "weak" }),
  m({ id: "llama3.1:8b", name: "Llama 3.1 8B", developer: "Meta", family: "Llama 3.1", params: "8B", category: "general", purpose: "Сильная универсальная модель, вызов инструментов, длинный контекст (до 128K); официально без русского, но понимает его частично.", caps: ["chat", "tools", "multilingual"], sizeGb: 4.9, license: "Llama 3.1 Community License", ru: "medium" }),
  // ── Google Gemma ──
  m({ id: "gemma3:270m", name: "Gemma 3 270M", developer: "Google", family: "Gemma 3", params: "270M", category: "fast", purpose: "Сверхлёгкая модель для простых задач (классификация, короткие ответы).", caps: ["chat"], sizeGb: 0.29, license: "Gemma Terms of Use", ru: "weak" }),
  m({ id: "gemma3:1b", name: "Gemma 3 1B", developer: "Google", family: "Gemma 3", params: "1B", category: "fast", purpose: "Лёгкая модель Google, 140+ языков, контекст 32K.", caps: ["chat", "multilingual"], sizeGb: 0.82, license: "Gemma Terms of Use", ru: "medium" }),
  m({ id: "gemma3:4b", name: "Gemma 3 4B", developer: "Google", family: "Gemma 3", params: "4B", category: "vision", purpose: "Качественный русский; понимает изображения (мультимодальная) и текст.", caps: ["chat", "vision", "multilingual"], sizeGb: 3.3, license: "Gemma Terms of Use", ru: "good" }),
  m({ id: "gemma3:12b", name: "Gemma 3 12B", developer: "Google", family: "Gemma 3", params: "12B", category: "vision", purpose: "Сильный многоязычный чат и анализ изображений; нужен мощный ПК.", caps: ["chat", "vision", "multilingual"], sizeGb: 8.1, license: "Gemma Terms of Use", ru: "good" }),
  m({ id: "gemma3:27b", name: "Gemma 3 27B", developer: "Google", family: "Gemma 3", params: "27B", category: "heavy", purpose: "Старшая Gemma 3: высокое качество текста и изображений; требует 24+ ГБ памяти.", caps: ["chat", "vision", "multilingual"], sizeGb: 17, license: "Gemma Terms of Use", ru: "good" }),
  m({ id: "gemma2:2b", name: "Gemma 2 2B", developer: "Google", family: "Gemma 2", params: "2.6B", category: "fast", purpose: "Компактная модель предыдущего поколения; в основном английский.", caps: ["chat"], sizeGb: 1.6, license: "Gemma Terms of Use", ru: "weak" }),
  m({ id: "codegemma:2b", name: "CodeGemma 2B", developer: "Google", family: "CodeGemma", params: "2B", category: "code", purpose: "Быстрое дополнение кода (fill-in-the-middle).", caps: ["code"], sizeGb: 1.6, license: "Gemma Terms of Use", ru: "weak" }),
  // ── Microsoft Phi ──
  m({ id: "phi4-mini", name: "Phi-4-mini", developer: "Microsoft", family: "Phi-4", params: "3.8B", category: "general", purpose: "Сильна в логике, математике и коде для своего размера; поддерживает вызов функций и ряд языков, включая русский.", caps: ["chat", "reasoning", "tools", "code"], sizeGb: 2.5, license: "MIT", ru: "medium", source: lib("phi4-mini") }),
  m({ id: "phi4", name: "Phi-4", developer: "Microsoft", family: "Phi-4", params: "14B", category: "heavy", purpose: "Сильные рассуждения и код; в основном английский.", caps: ["chat", "reasoning", "code"], sizeGb: 9.1, license: "MIT", ru: "weak" }),
  m({ id: "phi3:mini", name: "Phi-3 Mini", developer: "Microsoft", family: "Phi-3", params: "3.8B", category: "general", purpose: "Лёгкая логичная модель; английский.", caps: ["chat", "reasoning"], sizeGb: 2.2, license: "MIT", ru: "weak" }),
  // ── Mistral AI ──
  m({ id: "mistral:7b", name: "Mistral 7B", developer: "Mistral AI", family: "Mistral", params: "7B", category: "general", purpose: "Классическая универсальная модель, вызов инструментов; европейские языки, русский средний.", caps: ["chat", "tools"], sizeGb: 4.4, license: A2, ru: "medium" }),
  m({ id: "mistral-nemo", name: "Mistral NeMo 12B", developer: "Mistral AI / NVIDIA", family: "Mistral NeMo", params: "12B", category: "heavy", purpose: "Многоязычная модель с контекстом 128K, вызов инструментов.", caps: ["chat", "tools", "multilingual"], sizeGb: 7.1, license: A2, ru: "medium" }),
  m({ id: "mistral-small:24b", name: "Mistral Small 3 24B", developer: "Mistral AI", family: "Mistral Small", params: "24B", category: "heavy", purpose: "Быстрая и качественная модель среднего класса; многоязычность, вызов функций.", caps: ["chat", "tools", "multilingual"], sizeGb: 14, license: A2, ru: "medium" }),
  // ── DeepSeek ──
  m({ id: "deepseek-r1:1.5b", name: "DeepSeek-R1 1.5B (distill)", developer: "DeepSeek", family: "DeepSeek-R1", params: "1.5B", category: "reasoning", purpose: "Дистиллят рассуждающей модели: показывает ход мыслей; медленнее обычных, русский слабый.", caps: ["reasoning"], sizeGb: 1.1, license: "MIT", ru: "weak" }),
  m({ id: "deepseek-r1:8b", name: "DeepSeek-R1 8B (distill)", developer: "DeepSeek", family: "DeepSeek-R1", params: "8B", category: "reasoning", purpose: "Рассуждения для математики, логики и кода; перед ответом «думает».", caps: ["reasoning", "code"], sizeGb: 5.2, license: "MIT", ru: "medium" }),
  m({ id: "deepseek-r1:14b", name: "DeepSeek-R1 14B (distill)", developer: "DeepSeek", family: "DeepSeek-R1", params: "14B", category: "reasoning", purpose: "Более глубокие рассуждения; для мощного ПК.", caps: ["reasoning", "code"], sizeGb: 9.0, license: "MIT", ru: "medium" }),
  m({ id: "deepseek-coder:1.3b", name: "DeepSeek Coder 1.3B", developer: "DeepSeek", family: "DeepSeek Coder", params: "1.3B", category: "code", purpose: "Лёгкая модель для кода: скрипты и дополнение.", caps: ["code"], sizeGb: 0.78, license: "DeepSeek License", ru: "weak" }),
  // ── IBM / HF / прочие малые ──
  m({ id: "granite3.3:2b", name: "Granite 3.3 2B", developer: "IBM", family: "Granite 3.3", params: "2B", category: "fast", purpose: "Аккуратные короткие ответы, вызов функций; английский и ряд европейских языков, русский не заявлен.", caps: ["chat", "tools"], sizeGb: 1.5, license: A2, ru: "weak" }),
  m({ id: "granite3.3:8b", name: "Granite 3.3 8B", developer: "IBM", family: "Granite 3.3", params: "8B", category: "general", purpose: "Корпоративная модель: инструкции, рассуждения, вызов функций; русский не заявлен.", caps: ["chat", "reasoning", "tools"], sizeGb: 4.9, license: A2, ru: "weak" }),
  m({ id: "smollm2:360m", name: "SmolLM2 360M", developer: "Hugging Face", family: "SmolLM2", params: "360M", category: "fast", purpose: "Крошечная модель для простых фраз; английский.", caps: ["chat"], sizeGb: 0.73, license: A2, ru: "weak" }),
  m({ id: "smollm2:1.7b", name: "SmolLM2 1.7B", developer: "Hugging Face", family: "SmolLM2", params: "1.7B", category: "fast", purpose: "Лёгкая модель общего назначения; английский.", caps: ["chat"], sizeGb: 1.8, license: A2, ru: "weak" }),
  m({ id: "tinyllama", name: "TinyLlama 1.1B", developer: "TinyLlama (StatNLP SUTD)", family: "TinyLlama", params: "1.1B", category: "fast", purpose: "Классическая компактная модель для самых слабых ПК; английский.", caps: ["chat"], sizeGb: 0.64, license: A2, ru: "weak" }),
  // ── Vision ──
  m({ id: "llama3.2-vision:11b", name: "Llama 3.2 Vision 11B", developer: "Meta", family: "Llama 3.2 Vision", params: "11B", category: "vision", purpose: "Анализ изображений, подписи, ответы на вопросы по картинке и OCR; текст — лучше на английском.", caps: ["vision", "chat"], sizeGb: 7.8, license: "Llama 3.2 Community License", ru: "weak" }),
  m({ id: "minicpm-v:8b", name: "MiniCPM-V 8B", developer: "OpenBMB", family: "MiniCPM-V", params: "8B", category: "vision", purpose: "Сильная мультимодальная модель: изображения, OCR, скриншоты; поддерживает англ. и кит.", caps: ["vision", "chat"], sizeGb: 5.5, license: "Apache 2.0 (код) / MiniCPM Model License", ru: "weak" }),
  m({ id: "moondream", name: "Moondream 2", developer: "M87 Labs (Vikhyat)", family: "Moondream", params: "1.8B", category: "vision", purpose: "Крошечная vision-модель для описания изображений на слабом ПК; английский.", caps: ["vision"], sizeGb: 1.7, license: A2, ru: "weak" }),
  // ── Эмбеддинги ──
  m({ id: "nomic-embed-text", name: "Nomic Embed Text", developer: "Nomic AI", family: "Nomic Embed", params: "137M", category: "embedding", purpose: "Эмбеддинги для семантического поиска; не для чата.", caps: ["embedding"], sizeGb: 0.27, license: A2, ru: "weak" }),
  m({ id: "bge-m3", name: "BGE-M3", developer: "BAAI", family: "BGE", params: "567M", category: "embedding", purpose: "Многоязычные эмбеддинги (100+ языков, включая русский) для поиска по документам.", caps: ["embedding", "multilingual"], sizeGb: 1.2, license: "MIT", ru: "good" }),
  m({ id: "mxbai-embed-large", name: "mxbai-embed-large", developer: "Mixedbread", family: "mxbai-embed", params: "335M", category: "embedding", purpose: "Точные англоязычные эмбеддинги для поиска.", caps: ["embedding"], sizeGb: 0.67, license: A2, ru: "weak" }),
  // ── Тяжёлые ──
  m({ id: "gpt-oss:20b", name: "gpt-oss 20B", developer: "OpenAI", family: "gpt-oss", params: "21B (3.6B активных)", category: "heavy", purpose: "Открытая рассуждающая модель OpenAI (MoE): агенты, код, вызов инструментов; нужно ~16 ГБ памяти.", caps: ["chat", "reasoning", "tools", "code"], sizeGb: 14, license: A2, ru: "medium" }),
];

// ── Оценка требований ────────────────────────────────────────────────────────
export const ramNeeded = (mdl: ModelInfo) => Math.max(1, Math.ceil((mdl.sizeGb * 1.25 + 1) * 2) / 2);

export type Verdict = "ok" | "tight" | "no";
export interface Compat { verdict: Verdict; text: string }
export interface Hw { ramGb: number; diskFreeGb: number | null; vramGb: number | null }

/** Проверка совместимости модели с ПК. Видеопамять неизвестна, пока её не укажет пользователь. */
export function checkCompat(mdl: ModelInfo, hw: Hw): Compat {
  const need = ramNeeded(mdl);
  if (hw.diskFreeGb !== null && hw.diskFreeGb < mdl.sizeGb * 1.1) {
    return { verdict: "no", text: `Не хватает места на диске: нужно ≈${(mdl.sizeGb * 1.1).toFixed(1)} ГБ, свободно ${hw.diskFreeGb.toFixed(1)} ГБ.` };
  }
  if (hw.ramGb < need) return { verdict: "no", text: `Мало оперативной памяти: нужно ≈${need} ГБ, у вас ${hw.ramGb.toFixed(0)} ГБ.` };
  if (hw.ramGb < need * 1.5) return { verdict: "tight", text: `Запустится, но впритык (нужно ≈${need} ГБ из ${hw.ramGb.toFixed(0)} ГБ): закройте тяжёлые программы.` };
  if (hw.vramGb !== null) {
    const gpu = mdl.sizeGb * 1.15 <= hw.vramGb;
    return { verdict: "ok", text: gpu ? "Полностью поместится в видеопамять — быстрая работа." : "Часть слоёв уйдёт на процессор: будет медленнее, чем на видеокарте." };
  }
  return { verdict: "ok", text: `Подходит (нужно ≈${need} ГБ ОЗУ из ${hw.ramGb.toFixed(0)} ГБ).` };
}

// ── Каталог 2.0: лицензия и сравнение ────────────────────────────────────────
export type LicenseKind = "free" | "terms" | "research";
/** Грубая классификация лицензии по названию: free — Apache/MIT (свободное использование, в т.ч. коммерческое),
 *  research — ограничение на коммерцию, terms — собственные условия разработчика (читайте перед коммерческим использованием). */
export function licenseKind(license: string): LicenseKind {
  if (/research/i.test(license)) return "research";
  if (/^(apache|mit)\b/i.test(license.trim()) && !/model license/i.test(license)) return "free";
  return "terms";
}
export const LICENSE_KIND_LABEL: Record<LicenseKind, string> = { free: "свободная (Apache/MIT)", terms: "собственные условия", research: "только исследования" };

export interface CompareRow { label: string; values: string[] }
/** Таблица сравнения 2–3 моделей по общим параметрам; совместимость считается для данного ПК. */
export function compareModels(ids: string[], hw: Hw): CompareRow[] {
  const ms = ids.map(findModel).filter((x): x is ModelInfo => !!x).slice(0, 3);
  if (ms.length < 2) return [];
  const V = { ok: "✓ подходит", tight: "⚠ впритык", no: "✗ не потянет" } as const;
  return [
    { label: "Модель", values: ms.map((x) => x.name) },
    { label: "Разработчик", values: ms.map((x) => x.developer) },
    { label: "Параметры", values: ms.map((x) => x.params) },
    { label: "Размер загрузки", values: ms.map((x) => `≈${x.sizeGb} ГБ`) },
    { label: "ОЗУ (оценка)", values: ms.map((x) => `≈${ramNeeded(x)} ГБ`) },
    { label: "Русский язык", values: ms.map((x) => RU_LABEL[x.ru]) },
    { label: "Возможности", values: ms.map((x) => x.caps.join(", ")) },
    { label: "Движки", values: ms.map((x) => x.engines.join(", ")) },
    { label: "Лицензия", values: ms.map((x) => `${x.license} — ${LICENSE_KIND_LABEL[licenseKind(x.license)]}`) },
    { label: "Ваш ПК", values: ms.map((x) => V[checkCompat(x, hw).verdict]) },
  ];
}

export type Purpose = "chat" | "code" | "vision" | "reasoning" | "fast";
export const PURPOSE_LABEL: Record<Purpose, string> = { chat: "Чат и тексты", code: "Код", vision: "Изображения", reasoning: "Рассуждения", fast: "Максимальная скорость" };

const RU_SCORE: Record<RuLevel, number> = { good: 3, medium: 2, weak: 1, "n/a": 0 };

/** Рекомендации: лучшие модели, которые комфортно (verdict ok) помещаются; для русского языка предпочтение — лучшей поддержке. */
export function recommend(hw: Hw, purpose: Purpose, limit = 3): ModelInfo[] {
  const pool = MODELS.filter((x) => {
    const okCat = purpose === "chat" ? (x.caps.includes("chat") && x.category !== "embedding" && x.category !== "vision" && !x.id.includes("coder") && x.category !== "code")
      : purpose === "code" ? x.caps.includes("code") && x.category === "code"
      : purpose === "vision" ? x.caps.includes("vision")
      : purpose === "reasoning" ? x.caps.includes("reasoning")
      : x.category === "fast";
    if (!okCat) return false;
    return checkCompat(x, hw).verdict === "ok";
  });
  const score = (x: ModelInfo) => (purpose === "fast" ? -x.sizeGb * 3 + RU_SCORE[x.ru] * 2 : x.sizeGb * 0.6 + RU_SCORE[x.ru] * 3);
  return pool.sort((a, b) => score(b) - score(a)).slice(0, limit);
}

export const findModel = (id: string) => MODELS.find((x) => x.id === id || `${x.id}:latest` === id);

// ── Совместимость со старым кодом (Settings.tsx / Models.tsx v15) ────────────
export const G_FAST = CATEGORY_LABEL.fast;
export interface CatalogModel { g: string; name: string; note: string }
export const RECOMMENDED: CatalogModel[] = MODELS.filter((x) => x.category !== "embedding")
  .map((x) => ({ g: CATEGORY_LABEL[x.category], name: x.id, note: `≈${x.sizeGb} ГБ · ${x.purpose.split(".")[0]}` }));
