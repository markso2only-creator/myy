import { parseGen, Gen } from "./lib";
// Темы оформления. Переменные ставятся на <html>; без темы («default») действуют цвета из styles.css.
// Тема хранится в localStorage: окна сферы, панели и чата делят один origin, поэтому
// событие "storage" мгновенно переключает тему во всех открытых окнах.
export interface Theme { id: string; name: string; h?: number; h2?: number; sat?: number; bgSat?: number; dark?: number; light?: boolean; apple?: boolean; mono?: boolean; scene?: string; swatch: string }

export const THEMES: Theme[] = [
  // Космос (v34): звёздное небо, планета с кольцами, сине-фиолетовое стекло — как на макете «PRISM: Космический AI-ассистент»
  { id: "cosmos", name: "Космос", h: 232, h2: 262, sat: 92, bgSat: 62, swatch: "radial-gradient(circle at 40% 35%,#8fb4ff,#3b4dff 40%,#160b3d 70%,#02030a)" },
  // Сцены (v35): то же оформление, что у «Космоса», но другой оттенок и свой фон (public/themes/<scene>.jpg 1032×722; можно заменить своей картинкой).
  { id: "scene-green", name: "Зелёный неон", h: 140, h2: 118, sat: 85, bgSat: 55, scene: "green", swatch: "radial-gradient(circle at 40% 35%,#c9ffd0,#22d84a 38%,#05300f 70%,#010603)" },
  { id: "scene-crystal", name: "Кристаллы", h: 268, h2: 285, sat: 90, bgSat: 60, scene: "crystal", swatch: "linear-gradient(135deg,#e3dcff,#8d6cff 45%,#1b0b44)" },
  { id: "scene-room", name: "Ночная комната", h: 278, h2: 300, sat: 85, bgSat: 55, scene: "room", swatch: "linear-gradient(135deg,#ffd7a0,#7a3fc4 45%,#150d3f)" },
  { id: "scene-aurora", name: "Северное сияние", h: 245, h2: 170, sat: 88, bgSat: 58, scene: "aurora", swatch: "linear-gradient(135deg,#47ffc3,#7a5cff 50%,#14104a)" },
  { id: "mac", name: "macOS · тёмная", h: 211, h2: 211, apple: true, swatch: "linear-gradient(135deg,#1c1c1e 50%,#0a84ff 50%)" },
  { id: "mac-light", name: "macOS · светлая", h: 211, h2: 211, light: true, apple: true, swatch: "linear-gradient(135deg,#f5f5f7 50%,#007aff 50%)" },
  // Apple Planet (v25): спокойная графитово-синяя палитра, системный шрифт, стеклянные панели, пружинные переходы
  { id: "planet", name: "Apple Planet", h: 212, h2: 196, sat: 82, bgSat: 14, apple: true, swatch: "radial-gradient(circle at 35% 30%,#cfe6ff,#3d8bff 45%,#0b1530)" },
  { id: "planet-light", name: "Apple Planet · светлая", h: 212, h2: 196, light: true, apple: true, swatch: "radial-gradient(circle at 35% 30%,#ffffff,#9cc7ff 50%,#4a8dff)" },
  { id: "default", name: "Ледяное стекло", swatch: "linear-gradient(135deg,#2f6bff,#8fd3ff)" },
  { id: "violet", name: "Фиолет", h: 262, h2: 288, swatch: "linear-gradient(135deg,hsl(262,85%,58%),hsl(288,90%,70%))" },
  { id: "ocean", name: "Океан", h: 195, h2: 175, swatch: "linear-gradient(135deg,hsl(195,85%,50%),hsl(175,90%,65%))" },
  { id: "emerald", name: "Изумруд", h: 155, h2: 130, swatch: "linear-gradient(135deg,hsl(155,85%,42%),hsl(130,90%,62%))" },
  { id: "green", name: "Зелёная (полностью)", h: 140, h2: 115, sat: 70, bgSat: 38, mono: true, swatch: "linear-gradient(135deg,#07170d 45%,#2fbf62)" },
  { id: "sunset", name: "Закат", h: 18, h2: 340, swatch: "linear-gradient(135deg,hsl(18,90%,55%),hsl(340,90%,68%))" },
  { id: "rose", name: "Роза", h: 335, h2: 315, swatch: "linear-gradient(135deg,hsl(335,85%,56%),hsl(315,90%,72%))" },
  { id: "amber", name: "Янтарь", h: 38, h2: 22, swatch: "linear-gradient(135deg,hsl(38,92%,52%),hsl(22,92%,64%))" },
  { id: "neon", name: "Неон", h: 300, h2: 180, swatch: "linear-gradient(135deg,hsl(300,95%,58%),hsl(180,95%,60%))" },
  { id: "graphite", name: "Графит", h: 215, h2: 215, sat: 14, bgSat: 7, swatch: "linear-gradient(135deg,hsl(215,14%,48%),hsl(215,14%,76%))" },
  { id: "midnight", name: "Полночь (OLED)", h: 225, h2: 205, dark: 0.45, swatch: "linear-gradient(135deg,#05070f,hsl(225,85%,60%))" },
  { id: "light", name: "Светлая (лёд)", h: 215, h2: 190, light: true, swatch: "linear-gradient(135deg,#f4f7ff,hsl(215,85%,55%))" },
  { id: "light-mint", name: "Светлая мята", h: 160, h2: 140, light: true, swatch: "linear-gradient(135deg,#f2fbf7,hsl(160,80%,40%))" },
  { id: "light-peach", name: "Светлый персик", h: 20, h2: 345, light: true, swatch: "linear-gradient(135deg,#fff6f1,hsl(20,90%,55%))" },
  { id: "light-lilac", name: "Светлая сирень", h: 270, h2: 295, light: true, swatch: "linear-gradient(135deg,#f8f5ff,hsl(270,80%,60%))" },
  { id: "auto", name: "Авто (как Windows)", swatch: "linear-gradient(90deg,#0b0d25 50%,#f4f7ff 50%)" },
  { id: "custom", name: "Свой цвет", swatch: "conic-gradient(hsl(0,90%,60%),hsl(60,90%,60%),hsl(120,90%,55%),hsl(180,90%,55%),hsl(240,90%,65%),hsl(300,90%,65%),hsl(0,90%,60%))" },
];

const KEY = "prism.theme";
const HUE_KEY = "prism.theme.hue";
const SCALE_KEY = "prism.scale";
const LITE_KEY = "prism.lite";
const FONT_KEY = "prism.font";
const APPLE_KEY = "prism.applelook";
const rd = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const wr = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };
export const getScale = () => Math.min(130, Math.max(85, Number(rd(SCALE_KEY)) || 100));
export const getLite = () => rd(LITE_KEY) === "1";
export const setScale = (v: number) => { wr(SCALE_KEY, String(v)); applyTheme(); };
export const getFontAnton = () => rd(FONT_KEY) !== "system";
export const setFontAnton = (on: boolean) => { wr(FONT_KEY, on ? "anton" : "system"); applyTheme(); };
/** Оформление «как у Apple» для всех тем (по умолчанию включено); цвета темы остаются акцентом. */
export const getAppleLook = () => rd(APPLE_KEY) !== "0";
export const setAppleLook = (on: boolean) => { wr(APPLE_KEY, on ? "1" : "0"); applyTheme(); };
export const setLite = (on: boolean) => { wr(LITE_KEY, on ? "1" : "0"); applyTheme(); };

function hsl(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 360) + 360) % 360; s /= 100; l /= 100;
  const k = (n: number) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
  const f = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))));
  return [f(0), f(8), f(4)];
}
const tri = (c: [number, number, number]) => c.join(",");
const hex = (c: [number, number, number]) => "#" + c.map((x) => x.toString(16).padStart(2, "0")).join("");

function vars(h: number, h2: number, sat = 90, bgSat = 45, dark = 1, light = false): Record<string, string> {
  if (light) {
    return {
      "--ac": tri(hsl(h, sat, 52)), "--acl": tri(hsl(h, sat, 62)),
      "--g1": hex(hsl(h, sat, 50)), "--g2": hex(hsl(h2, sat, 62)), "--hi": hex(hsl(h, sat, 40)),
      "--bgA": tri(hsl(h, 60, 94)), "--bgB": tri(hsl(h, 60, 97)),
      "--bg0": hex(hsl(h, 60, 96)), "--bg1": hex(hsl(h, 55, 93)),
      "--fg": tri(hsl(h, 40, 16)), "--fgh": hex(hsl(h, 40, 14)), "--fgm": hex(hsl(h, 22, 38)),
      "--ov": tri(hsl(h, 50, 30)), "--sh": tri(hsl(h, 50, 35)), "--inp": "rgba(255,255,255,.75)",
      "--errt": "#b4232f", "--okt": "#138a52", "--optbg": "#ffffff",
    };
  }
  const k = dark;
  return {
    "--ac": tri(hsl(h, sat, 62)), "--acl": tri(hsl(h, Math.min(sat, 100), 80)),
    "--g1": hex(hsl(h, sat, 55)), "--g2": hex(hsl(h2, sat, 68)), "--hi": hex(hsl(h, Math.min(sat + 10, 100), 78)),
    "--bgA": tri(hsl(h, bgSat, 16 * k)), "--bgB": tri(hsl(h, bgSat + 5, 8 * k)),
    "--bg0": hex(hsl(h, bgSat + 5, 6 * k)), "--bg1": hex(hsl(h, bgSat, 9 * k)),
  };
}

/** Переменные темы. У «mono» в цвет темы окрашены также текст, поверхности и поля. */
export function themeVars(t: Theme): Record<string, string> {
  const v = vars(t.h!, t.h2!, t.sat, t.bgSat, t.dark, t.light);
  if (!t.mono) return v;
  const h = t.h!;
  return {
    ...v,
    "--fg": tri(hsl(h, 40, 90)), "--fgh": hex(hsl(h, 50, 95)), "--fgm": hex(hsl(h, 25, 68)),
    "--ov": tri(hsl(h, 60, 80)), "--sh": tri(hsl(h, 60, 4)), "--inp": `rgba(${tri(hsl(h, 40, 14))},.75)`,
    "--okt": hex(hsl(h, 65, 70)), "--optbg": hex(hsl(h, 40, 10)),
  };
}

const GEN_KEY = "prism.gen";
export const genTheme = (g: Gen): Theme => ({ ...g, id: "generated", swatch: "" });
export const getGen = (): Gen | null => { try { return parseGen(rd(GEN_KEY) ?? ""); } catch { return null; } };
export function applyGen(g: Gen) { wr(GEN_KEY, JSON.stringify(g)); setTheme("generated"); }

const ALL = ["--ac", "--acl", "--g1", "--g2", "--hi", "--bgA", "--bgB", "--bg0", "--bg1", "--fg", "--fgh", "--fgm", "--ov", "--sh", "--inp", "--errt", "--okt", "--optbg"];

// Для новых установок (тема ещё не выбрана) по умолчанию действует «Космос».
export const DEFAULT_THEME = "cosmos";
export const getThemeId = () => { try { return localStorage.getItem(KEY) || DEFAULT_THEME; } catch { return DEFAULT_THEME; } };
export const getHue = () => { try { const n = Number(localStorage.getItem(HUE_KEY) ?? 210); return Number.isFinite(n) ? n : 210; } catch { return 210; } };

export function applyTheme() {
  document.documentElement.classList.toggle("lite", getLite());
  document.documentElement.classList.toggle("font-system", !getFontAnton());
  // масштаб только у полного окна: панель и сфера имеют фиксированный размер
  if (document.body.dataset.window === "full") (document.body.style as CSSStyleDeclaration & { zoom: string }).zoom = String(getScale() / 100);
  const root = document.documentElement.style;
  ALL.forEach((v) => root.removeProperty(v));
  let id = getThemeId();
  if (id === "auto") id = window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "default";
  const gen = id === "generated" ? getGen() : null;
  const t = gen ? genTheme(gen) : THEMES.find((x) => x.id === id);
  const light = !!t?.light;
  document.documentElement.classList.toggle("light", light);
  const cosmos = id === "cosmos" || !!t?.scene;
  if (t?.scene) document.documentElement.dataset.scene = t.scene; else delete document.documentElement.dataset.scene;
  document.documentElement.classList.toggle("cosmos", cosmos);
  document.documentElement.classList.toggle("apple", !cosmos && (!!t?.apple || getAppleLook()));
  document.documentElement.classList.toggle("mac", id === "mac" || id === "mac-light");
  root.colorScheme = light ? "light" : "dark";
  if (!t || id === "default") return;
  const v = id === "custom" ? vars(getHue(), getHue() + 30) : themeVars(t);
  Object.entries(v).forEach(([k, val]) => root.setProperty(k, val));
}

export function setTheme(id: string, hue?: number) {
  try {
    localStorage.setItem(KEY, id);
    if (hue !== undefined) localStorage.setItem(HUE_KEY, String(Math.round(hue)));
  } catch { /* хранилище недоступно — тема действует до закрытия окна */ }
  applyAnimated();
}

let animTimer: ReturnType<typeof setTimeout> | undefined;
function applyAnimated() {
  const r = document.documentElement.classList;
  r.add("theme-anim");
  applyTheme();
  clearTimeout(animTimer);
  animTimer = setTimeout(() => r.remove("theme-anim"), 600);
}

export function initTheme() {
  // один раз переводим на новый стиль; потом можно выбрать любую тему в настройках
  if (!rd("prism.mac28")) { wr(KEY, "mac"); wr(APPLE_KEY, "1"); wr("prism.mac28", "1"); }
  // v34: один раз переводим на тему «Космос» (макет «Космический AI-ассистент»); потом выбор в настройках сохраняется.
  if (!rd("prism.cosmos34")) { wr(KEY, "cosmos"); wr("prism.cosmos34", "1"); }
  applyTheme();
  window.matchMedia?.("(prefers-color-scheme: light)").addEventListener?.("change", () => { if (getThemeId() === "auto") applyTheme(); });
  window.addEventListener("storage", (e) => { if (e.key === KEY || e.key === HUE_KEY || e.key === SCALE_KEY || e.key === LITE_KEY || e.key === FONT_KEY || e.key === APPLE_KEY || e.key === GEN_KEY) applyAnimated(); });
}
