// Генератор тем: параметры палитры, их проверка и локальный режим (правила по словам, без ИИ).
export interface Gen { name: string; h: number; h2: number; sat: number; bgSat: number; light: boolean; mono: boolean }

const clamp = (v: unknown, min: number, max: number, def: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.round(Math.min(max, Math.max(min, v))) : def;

/** Читает тему из JSON (файл или ответ модели). Лишний текст вокруг объекта отбрасывается. */
export function parseGen(text: string): Gen {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  let d: Record<string, unknown>;
  try { d = JSON.parse(text.slice(a, b + 1)); } catch { throw new Error("Не удалось прочитать тему."); }
  if (typeof d.h !== "number") throw new Error("В теме нет основного оттенка.");
  const h = clamp(d.h, 0, 360, 210);
  return {
    name: String(d.name || "Моя тема").slice(0, 40),
    h, h2: clamp(d.h2, 0, 360, h), sat: clamp(d.sat, 10, 95, 75), bgSat: clamp(d.bgSat, 5, 55, 35),
    light: d.light === true, mono: d.light !== true && d.mono === true,
  };
}

const HUES: [RegExp, number][] = [
  [/красн|алый|вишн|red/, 355], [/оранж|закат|осен|orange|sunset/, 24], [/ж[её]лт|золот|янтар|песо?к|gold|yellow/, 45],
  [/зел[её]н|лес|мят|изумруд|трав|green|forest/, 140], [/бирюз|мор[ес]|океан|teal|ocean/, 185],
  [/син|голуб|неб|л[её]д|blue|sky|ice/, 215], [/фиолет|сирен|лаванд|космос|purple|violet|space/, 268],
  [/роз|сакур|малин|pink|rose/, 335],
];

export function localTheme(description: string): { theme: Gen; matched: boolean } {
  const text = description.toLowerCase();
  const found = HUES.map(([re, h]) => ({ at: text.search(re), h })).filter((x) => x.at >= 0).sort((x, y) => x.at - y.at);
  const hash = [...text].reduce((s, c) => (s * 31 + c.charCodeAt(0)) % 360, 7);
  const h = found[0]?.h ?? hash;
  const soft = /спокойн|мягк|пастел|приглуш|серы|calm|soft|muted/.test(text);
  const vivid = /ярк|неон|сочн|neon|vivid/.test(text);
  const light = /светл|белы|дневн|утр|light/.test(text);
  return {
    matched: found.length > 0,
    theme: {
      name: description.trim().slice(0, 40) || "Моя тема",
      h, h2: found[1]?.h ?? (h + 25) % 360,
      sat: soft ? 40 : vivid ? 95 : 75, bgSat: soft ? 14 : 38,
      light, mono: !light && /полностью|монохром|целиком|mono/.test(text),
    },
  };
}
