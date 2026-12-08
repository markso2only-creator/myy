// Экспорт и импорт настроек оформления PRISM. Ключи API и переписка сюда не входят.
import { THEMES } from "./theme";
import { parseGen } from "./themeGen";

export type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const UNDO = "prism.settings.undo";
const num = (min: number, max: number) => (v: string) => /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max;
const flag = (v: string) => v === "0" || v === "1";
const RULES: Record<string, (v: string) => boolean> = {
  "prism.theme": (v) => v === "generated" || THEMES.some((t) => t.id === v),
  "prism.gen": (v) => { try { parseGen(v); return true; } catch { return false; } },
  "prism.theme.hue": num(0, 360),
  "prism.scale": num(85, 130),
  "prism.lite": flag,
  "prism.font": (v) => v === "anton" || v === "system",
  "prism.applelook": flag,
};

type Values = Record<string, string | null>;
const snapshot = (s: Store): Values => Object.fromEntries(Object.keys(RULES).map((k) => [k, s.getItem(k)]));
const write = (s: Store, v: Values) => {
  for (const [k, x] of Object.entries(v)) x === null ? s.removeItem(k) : s.setItem(k, x);
};

export const exportSettings = (s: Store) => JSON.stringify({ app: "prism", format: 1, values: snapshot(s) }, null, 2);

/** Сначала проверяет всё, потом пишет: при ошибке настройки не меняются. */
function parse(text: string): Values {
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new Error("Это не JSON."); }
  const d = data as { app?: unknown; format?: unknown; values?: unknown } | null;
  if (d?.app !== "prism" || d.format !== 1 || typeof d.values !== "object" || !d.values) throw new Error("Это не файл настроек PRISM.");
  const out: Values = {};
  for (const [k, v] of Object.entries(d.values)) {
    if (!Object.prototype.hasOwnProperty.call(RULES, k)) throw new Error(`Неизвестная настройка: ${k}`);
    if (v !== null && (typeof v !== "string" || !RULES[k](v))) throw new Error(`Недопустимое значение: ${k}`);
    out[k] = v;
  }
  return out;
}

export function importSettings(s: Store, text: string) {
  const next = parse(text);
  const previous = exportSettings(s);
  write(s, next);
  s.setItem(UNDO, previous);
}

export const canUndo = (s: Store) => s.getItem(UNDO) !== null;

export function undoImport(s: Store) {
  const saved = s.getItem(UNDO);
  if (!saved) return;
  write(s, (JSON.parse(saved) as { values: Values }).values);
  s.removeItem(UNDO);
}

const PROFILES = "prism.profiles";

export function profiles(s: Store): Record<string, string> {
  try { return JSON.parse(s.getItem(PROFILES) ?? "{}") as Record<string, string>; } catch { return {}; }
}
export function saveProfile(s: Store, name: string) {
  if (!name.trim()) throw new Error("Введите название.");
  s.setItem(PROFILES, JSON.stringify({ ...profiles(s), [name.trim()]: exportSettings(s) }));
}
export function deleteProfile(s: Store, name: string) {
  const all = profiles(s);
  delete all[name];
  s.setItem(PROFILES, JSON.stringify(all));
}
