// Чистая логика проверки слотов роутера (без обращения к Tauri) — покрыта тестами.
export interface SlotCtx {
  installed: Set<string>; // имена локальных моделей Ollama
  isCloud: boolean;
  mode: "manual" | "auto" | "offline" | "online";
  chat?: boolean; // false — модель-эмбеддер; undefined — ещё не известно
}

/** Предупреждение для выбранной в слоте модели; пустая строка — всё в порядке. */
export function slotWarning(model: string, ctx: SlotCtx): string {
  if (!model) return "";
  if (ctx.chat === false) return "Эта модель для поиска (эмбеддинги), в чате она не отвечает — роутер её пропустит.";
  if (ctx.isCloud && ctx.mode === "offline") return "Облачная модель: в режиме Offline она будет проигнорирована.";
  if (!model.startsWith("remote::") && ctx.installed.size > 0 && !ctx.installed.has(model)) return "Модель не установлена в Ollama.";
  return "";
}

export interface CapsLike { chat: boolean; vision: boolean; tools: boolean; reasoning: boolean; source: string }

/** Короткие подписи возможностей для чипов. */
export function capLabels(c: CapsLike): string[] {
  if (!c.chat) return ["эмбеддинги"];
  const out = ["чат"];
  if (c.vision) out.push("зрение");
  if (c.tools) out.push("инструменты");
  if (c.reasoning) out.push("рассуждение");
  return out;
}
