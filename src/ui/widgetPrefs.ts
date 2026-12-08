export interface WidgetPrefs { on: boolean; compact: boolean; opacity: number }
export const WIDGET_KEY = "prism.widget";
export const WIDGET_POS = "prism.widget.pos";

export function readPrefs(raw: string | null): WidgetPrefs {
  let d: Partial<WidgetPrefs> = {};
  try { d = JSON.parse(raw ?? "{}") ?? {}; } catch { /* значения по умолчанию */ }
  const o = Number(d.opacity);
  return { on: d.on === true, compact: d.compact === true, opacity: o >= 30 && o <= 100 ? o : 85 };
}
