// Общие функции без интерфейса (раньше — planetUtil.ts, visionUtil.ts, voiceUtil.ts, routerCheck.ts, widgetPrefs.ts, themeGen.ts). Без зависимостей от React и Tauri: их проверяют тесты в Node.

// ===================== planetUtil =====================
// Чистые функции для 3D-планеты (проверяются тестами без WebGL).

export type Rgb = [number, number, number];

/** "#rgb" / "#rrggbb" / "r,g,b" → [0..1]; при ошибке — запасной цвет. */
export function parseColor(s: string, fallback: Rgb): Rgb {
  const t = (s || "").trim();
  let m = /^#([0-9a-f]{6})$/i.exec(t);
  if (m) {
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  m = /^#([0-9a-f]{3})$/i.exec(t);
  if (m) {
    const [r, g, b] = m[1].split("").map((c) => parseInt(c + c, 16) / 255);
    return [r, g, b];
  }
  const parts = t.split(",").map((x) => Number(x.trim()));
  if (parts.length === 3 && parts.every((x) => Number.isFinite(x) && x >= 0 && x <= 255)) {
    return [parts[0] / 255, parts[1] / 255, parts[2] / 255];
  }
  return fallback;
}

/** Энергия планеты: плавно стремится к цели, затухает после «импульса». */
export function stepEnergy(cur: number, target: number, dt: number): number {
  const k = target > cur ? 5 : 1.6; // быстро разгоняется, медленно остывает
  const next = cur + (target - cur) * Math.min(1, k * dt);
  return Math.abs(next - target) < 0.001 ? target : next;
}

/** Нужен ли непрерывный рендер (иначе рисуем один кадр). */
export function shouldAnimate(o: { lite: boolean; reduced: boolean; visible: boolean; focused: boolean }): boolean {
  return !o.lite && !o.reduced && o.visible && o.focused;
}

// ===== Шейдеры (раньше — planetShader.ts) =====
// Шейдеры 3D-планеты PRISM. Сфера и кольцо считаются лучом прямо во фрагментном шейдере (без геометрии и текстур):
// объёмное освещение, терминатор, тень кольца, блик, стеклянная кромка (Френель), отражение софтбокса, атмосфера.
// GLSL ES 1.00 — работает в WebGL1 и WebGL2 (WebView2 / ANGLE).

export const VERT = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

// Стеклянный шар: кадр-образец (public/glass-orb.png, шар на прозрачном фоне) рисуется как есть.
// Поверх — только перекраска в цвета темы (поворот оттенка относительно цветов по умолчанию), едва заметное «течение»
// внутри шара и усиление свечения от состояния.
export const GLASS_FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform sampler2D uTex;
uniform float uHue;
uniform float uEnergy;

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 d = uv - 0.5;
  float rr = length(d) / 0.407;                       // 1.0 — кромка шара
  float e = uEnergy;
  float inner = 1.0 - smoothstep(0.45, 0.95, rr);     // 1 в центре, 0 у кромки: кромка остаётся неподвижной
  // закрутка: центр шара медленно поворачивается туда-сюда, к кромке закрутка затухает (как жидкость внутри стекла)
  float ang = (0.30 + 0.25 * e) * sin(uTime * 0.42) * inner + 0.10 * sin(uTime * 0.9 + rr * 5.0) * inner;
  float cs0 = cos(ang), sn0 = sin(ang);
  vec2 dr = vec2(d.x * cs0 - d.y * sn0, d.x * sn0 + d.y * cs0);
  float amp = 0.0050 * (1.0 + 2.0 * e) * (1.0 - smoothstep(0.55, 0.92, rr));
  vec2 off = vec2(sin(dr.y * 15.0 + uTime * 0.55), cos(dr.x * 13.0 - uTime * 0.45)) * amp;
  vec4 t = texture2D(uTex, dr + 0.5 + off);
  float a = t.a;
  vec3 c = t.rgb / max(a, 0.001);                     // текстура загружена с предумноженной альфой
  float cs = cos(uHue), sn = sin(uHue);
  vec3 k = vec3(0.57735027);
  c = c * cs + cross(k, c) * sn + k * dot(k, c) * (1.0 - cs);
  float glow = smoothstep(0.98, 1.1, rr);
  float gain = 1.0 + 0.15 * e + glow * (0.05 * sin(uTime * 0.8) + 0.30 * e);
  c = clamp(c * gain, 0.0, 1.0);
  // блик, бегущий по кромке
  float ga = uTime * (0.9 + 0.8 * e);
  vec2 gp = vec2(cos(ga), sin(ga)) * 0.407 * 0.955;
  float gd = length(d - gp) / 0.05;
  float glint = exp(-gd * gd) * (0.55 + 0.35 * e) * step(rr, 1.04);
  c = clamp(c + mix(vec3(1.0), c, 0.4) * glint, 0.0, 1.0);
  a = clamp(max(a, glint), 0.0, 1.0);
  gl_FragColor = vec4(c * a, a);
}
`;

export const FRAG = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform float uSpin;
uniform vec3 uC1;
uniform vec3 uC2;
uniform vec3 uHi;
uniform float uEnergy;
uniform vec2 uTilt;
uniform float uLight;
uniform vec2 uRot;
uniform float uRing;
uniform float uR;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1); p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i+vec3(1.,0.,0.)),f.x),mix(hash(i+vec3(0.,1.,0.)),hash(i+vec3(1.,1.,0.)),f.x),f.y),
             mix(mix(hash(i+vec3(0.,0.,1.)),hash(i+vec3(1.,0.,1.)),f.x),mix(hash(i+vec3(0.,1.,1.)),hash(i+vec3(1.,1.,1.)),f.x),f.y),f.z);
}
float fbm(vec3 p) {
  float v=0.0, a=0.5;
  for(int i=0;i<3;i++){ v+=noise(p)*a; p=p*2.02+vec3(1.7,9.2,3.1); a*=0.5; }
  return v;
}
mat3 rotY(float a){float c=cos(a),s=sin(a);return mat3(c,0.,s,0.,1.,0.,-s,0.,c);}
mat3 rotX(float a){float c=cos(a),s=sin(a);return mat3(1.,0.,0.,0.,c,-s,0.,s,c);}

void main(){
  vec2 uv=(gl_FragCoord.xy-0.5*uRes)/uRes.y;
  vec2 p=uv/uR;
  float px=1.0/(uR*uRes.y);
  float d=length(p);
  float cover=clamp((1.0-d)/px+0.5,0.0,1.0);
  vec4 outc=vec4(0.0);

  // A clean, premium liquid-glass orb: no planet texture, hard cube edges or orbit rings.
  vec3 ro=vec3(0.0,0.0,3.2);
  vec3 rd=normalize(vec3(p*0.68,-1.0));
  float b=dot(ro,rd), h=b*b-dot(ro,ro)+1.0;
  if(h>0.0 && cover>0.0){
    float t=-b-sqrt(h);
    vec3 pos=ro+rd*t;
    vec3 n=normalize(pos);
    mat3 R=rotY(uSpin*0.45+uTime*0.012+uRot.x*0.08)*rotX(-0.18+uTilt.y*0.04);
    vec3 q=R*n;
    vec3 V=normalize(-rd);
    vec3 L=normalize(vec3(-0.48,0.68,0.72));
    float ndl=max(dot(n,L),0.0);
    float fres=pow(1.0-max(dot(n,V),0.0),3.0);

    // Soft internal ribbons drift slowly inside the glass.
    float flow=uTime*0.018;
    float cloud=fbm(q*2.4+vec3(flow,-flow*0.55,0.0));
    float ribbon=pow(max(0.0,1.0-abs(sin(q.y*4.4+cloud*4.0+flow))),5.0);
    float inner=0.20+0.20*cloud+0.26*ribbon;
    vec3 core=mix(uC1,uC2,clamp(0.35+cloud*0.7,0.0,1.0));
    core=mix(core,uHi,0.18+0.32*ribbon);

    // Dark translucent body with a restrained colored volume.
    vec3 col=core*(0.18+0.36*inner+0.18*ndl);
    col+=uC2*(0.12+0.24*uEnergy)*pow(max(0.0,1.0-abs(n.y+0.18)),2.0);

    // Broad studio reflections instead of a plastic white hotspot.
    vec3 H=normalize(L+V);
    float softbox=pow(max(dot(reflect(-L,n),V),0.0),18.0);
    float strip=exp(-pow((n.x+n.y*0.52-0.48)*5.0,2.0))*0.55;
    col+=uHi*(softbox*0.24+strip*0.22);
    col+=mix(uC2,uHi,0.55)*fres*(0.55+0.55*uEnergy);
    col+=vec3(1.0)*pow(max(dot(n,H),0.0),72.0)*0.20;

    // Gentle inner glow, with a darker center for real depth.
    float center=exp(-dot(p,p)*3.2);
    col+=uC1*center*(0.10+0.08*uEnergy);
    col*=0.82+0.18*max(dot(n,V),0.0);
    float alpha=clamp(0.72+fres*0.25+cover*0.03,0.0,0.98);
    outc=vec4(col*cover,alpha*cover);
  }

  // Diffuse atmospheric bloom, fading smoothly into the background.
  float halo=exp(-max(0.0,d-0.91)*7.0)*0.16*(1.0+0.25*uEnergy);
  halo*=1.0-smoothstep(1.02,1.30,d);
  vec3 haloCol=mix(uC1,uHi,0.52)*halo;
  outc.rgb+=haloCol;
  outc.a=clamp(outc.a+halo*0.42,0.0,1.0);
  outc.rgb=min(outc.rgb,vec3(outc.a));
  gl_FragColor=outc;
}
`;

// ===================== visionUtil =====================
// Чистые функции Vision (без React/Tauri).
export const ALLOWED_EXT = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];
export const ALLOWED_MIME = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp"];
export const MAX_RAW_BYTES = 25 * 1024 * 1024;
export const MAX_SIDE = 1568;
export const THUMB_SIDE = 256;
export const MAX_IMAGES = 4;

export const extOf = (name: string) => (name.split(".").pop() ?? "").toLowerCase();

/** Проверка формата/размера до декодирования. Возвращает текст ошибки или null. */
export function checkImageFile(name: string, mime: string, size: number): string | null {
  const ok = ALLOWED_MIME.includes(mime) || (!mime && ALLOWED_EXT.includes(extOf(name)));
  if (!ok) {
    const e = extOf(name);
    const hint = ["heic", "heif", "tif", "tiff", "svg", "avif", "pdf", "raw", "psd"].includes(e) || /heic|tiff|svg|avif|pdf/.test(mime)
      ? ` Формат «${e || mime}» не поддерживается — сохраните изображение как PNG или JPEG.` : "";
    return `«${name}»: не изображение или формат не поддерживается (нужны PNG, JPEG, WebP, GIF, BMP).${hint}`;
  }
  if (size > MAX_RAW_BYTES) return `«${name}»: файл больше ${MAX_RAW_BYTES / 1024 / 1024} МБ.`;
  if (size === 0) return `«${name}»: файл пустой.`;
  return null;
}

/** Размеры после уменьшения: длинная сторона не больше max, пропорции сохраняются, не увеличиваем. */
export function fitSize(w: number, h: number, max: number): { w: number; h: number } {
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

export const stripDataUrl = (u: string) => u.slice(u.indexOf(",") + 1);

// ===================== voiceUtil =====================
// Чистые функции голосового модуля (без React и Tauri — удобно тестировать).
// ── ошибки микрофона ────────────────────────────────────────────────────────
export function micErrorText(e: unknown): string {
  const name = (e as { name?: string })?.name ?? "";
  switch (name) {
    case "NotAllowedError": case "SecurityError":
      return "Доступ к микрофону запрещён. Разрешите его в Параметры Windows → Конфиденциальность и безопасность → Микрофон (включите «Разрешить классическим приложениям доступ к микрофону»).";
    case "NotFoundError": case "OverconstrainedError": return "Микрофон не найден. Подключите микрофон и повторите.";
    case "NotReadableError": case "AbortError": return "Микрофон занят другой программой или недоступен. Закройте её и повторите.";
    default: return e instanceof Error && e.message ? `Ошибка микрофона: ${e.message}` : "Не удалось включить микрофон.";
  }
}

const MIC_NAMES = ["NotAllowedError", "SecurityError", "NotFoundError", "OverconstrainedError", "NotReadableError", "AbortError"];
export function errText(e: unknown): string {
  if (typeof e === "string") return e;
  const n = (e as { name?: string })?.name ?? "";
  return MIC_NAMES.includes(n) ? micErrorText(e) : String((e as Error)?.message ?? e);
}

// ── WAV 16 кГц моно 16 бит ──────────────────────────────────────────────────
export function encodeWav(samples: Float32Array, rate: number): ArrayBuffer {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, samples.length * 2, true);
  let o = 44;
  for (let i = 0; i < samples.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}
export function toBase64(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf); let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
export function resampleMono(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return input;
  const ratio = from / to, n = Math.floor(input.length / ratio), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const pos = i * ratio, i0 = Math.floor(pos), i1 = Math.min(i0 + 1, input.length - 1), f = pos - i0;
    out[i] = input[i0] * (1 - f) + input[i1] * f;
  }
  return out;
}


/** Markdown → обычный текст для озвучивания (без кода, ссылок и разметки). */
export function plainForSpeech(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " (фрагмент кода) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/(\*\*|__|\*|_|~~)/g, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/\|/g, " ")
    .replace(/https?:\/\/\S+/g, " ссылка ")
    .replace(/\s+/g, " ").trim();
}
/** Делит текст на фразы: длинные реплики в WebView2 иногда обрываются. */
export function splitSentences(t: string, max = 220): string[] {
  const parts = (t.match(/[^.!?…\n]+[.!?…]*/g) ?? [t]).map((x) => x.trim()).filter(Boolean);
  // слишком длинные фразы режем по словам
  const pieces: string[] = [];
  for (const p of parts) {
    if (p.length <= max) { pieces.push(p); continue; }
    let cur = "";
    for (const w of p.split(/\s+/)) {
      if (cur && (cur + " " + w).length > max) { pieces.push(cur); cur = w; } else cur = cur ? cur + " " + w : w;
    }
    if (cur) pieces.push(cur);
  }
  const out: string[] = []; let cur = "";
  for (const p of pieces) {
    if ((cur + " " + p).length > max && cur) { out.push(cur); cur = p; } else cur = cur ? cur + " " + p : p;
  }
  if (cur) out.push(cur);
  return out;
}

// ===================== routerCheck =====================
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

// ===================== widgetPrefs =====================
export interface WidgetPrefs { on: boolean; compact: boolean; opacity: number }
export const WIDGET_KEY = "prism.widget";
export const WIDGET_POS = "prism.widget.pos";

export function readPrefs(raw: string | null): WidgetPrefs {
  let d: Partial<WidgetPrefs> = {};
  try { d = JSON.parse(raw ?? "{}") ?? {}; } catch { /* значения по умолчанию */ }
  const o = Number(d.opacity);
  return { on: d.on === true, compact: d.compact === true, opacity: o >= 30 && o <= 100 ? o : 85 };
}

// ===================== themeGen =====================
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

// Угол поворота оттенка (радианы), чтобы цвета образца совпали с цветом темы. Для цветов темы по умолчанию — 0 (образец как есть).
export const GLASS_BASE: Rgb = [0.231, 0.357, 1.0]; // --g1 темы по умолчанию (#3b5bff)
export function hueOf(c: Rgb): number {
  const [r, g, b] = c;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (d < 1e-6) return 0;
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}
export function glassHue(c1: Rgb): number {
  let d = hueOf(c1) - hueOf(GLASS_BASE);
  if (d > 180) d -= 360; else if (d < -180) d += 360;
  return (d * Math.PI) / 180;
}

// Предлагаемая папка моделей на диске: «D:\» → «D:\PRISM\Models» (без двойных слэшей).
export function suggestPath(mount: string): string {
  const m = mount.trim().replace(/[\\/]+$/, "");
  return /^[A-Za-z]:$/.test(m) ? `${m}\\PRISM\\Models` : `${m}/PRISM/Models`;
}
/** Диск, на котором лежит путь (для подсветки выбранного диска). */
export function sameDisk(path: string, mount: string): boolean {
  const a = path.trim().toLowerCase().replace(/\//g, "\\"), b = mount.trim().toLowerCase().replace(/\//g, "\\");
  const root = b.replace(/\\+$/, "");
  return root !== "" && a.startsWith(root);
}

// Волна от места нажатия на кнопке: размер хватает, чтобы дойти до самого дальнего угла.
export function rippleGeometry(rect: { left: number; top: number; width: number; height: number }, x: number, y: number) {
  const px = x - rect.left, py = y - rect.top;
  const far = Math.max(Math.hypot(px, py), Math.hypot(rect.width - px, py), Math.hypot(px, rect.height - py), Math.hypot(rect.width - px, rect.height - py));
  const size = Math.ceil(far * 2);
  return { size, left: px - size / 2, top: py - size / 2 };
}
export const RIPPLE_SELECTOR = ".send, .txt-btn, .chip, .newchat, .nav button, .mode-btn, .disk-chip";

// ===== Шаблоны запросов (библиотека промптов) =====
export interface PromptItem { id: string; title: string; text: string; cat: string; own?: boolean }
export const PROMPTS_KEY = "prism.prompts";
export const BUILTIN_PROMPTS: PromptItem[] = [
  { id: "b1", cat: "Текст", title: "Улучшить текст", text: "Улучши этот текст: сделай его яснее и короче, сохрани смысл и тон. Покажи итог без пояснений:\n\n" },
  { id: "b2", cat: "Текст", title: "Краткое содержание", text: "Сделай краткое содержание текста в 5 пунктах и одной фразой — главную мысль:\n\n" },
  { id: "b3", cat: "Текст", title: "Письмо по делу", text: "Напиши вежливое деловое письмо. Кому: \nО чём: \nЧто нужно получить в ответ: " },
  { id: "b4", cat: "Код", title: "Объяснить код", text: "Объясни, что делает этот код, по шагам, и укажи возможные проблемы:\n\n```\n\n```" },
  { id: "b5", cat: "Код", title: "Найти ошибку", text: "В коде ошибка. Найди причину и предложи исправление. Ошибка: \n\n```\n\n```" },
  { id: "b6", cat: "Код", title: "Написать тесты", text: "Напиши тесты для этой функции, включая граничные случаи:\n\n```\n\n```" },
  { id: "b7", cat: "Учёба", title: "Объяснить просто", text: "Объясни простыми словами, как будто мне 12 лет, и приведи пример: " },
  { id: "b8", cat: "Учёба", title: "План изучения", text: "Составь план изучения темы на 2 недели по 30 минут в день, с проверкой знаний в конце: " },
  { id: "b9", cat: "Идеи", title: "Мозговой штурм", text: "Предложи 10 идей по теме, от обычных до необычных, к каждой — одна строка пояснения: " },
  { id: "b10", cat: "Идеи", title: "Плюсы и минусы", text: "Разбери решение по плюсам и минусам и подскажи, на что обратить внимание: " },
  { id: "b11", cat: "Перевод", title: "Перевод на английский", text: "Переведи на английский, сохранив стиль. Дай два варианта: формальный и разговорный:\n\n" },
];
export function parsePrompts(raw: string | null): PromptItem[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    if (!Array.isArray(v)) return [];
    return v.filter((x) => x && typeof x.id === "string" && typeof x.title === "string" && typeof x.text === "string")
      .map((x) => ({ id: x.id, title: x.title.slice(0, 80), text: x.text.slice(0, 8000), cat: typeof x.cat === "string" ? x.cat : "Мои", own: true }));
  } catch { return []; }
}
export function addPrompt(list: PromptItem[], title: string, text: string, now = Date.now()): PromptItem[] {
  const t = title.trim(), x = text.trim();
  if (!t || !x) return list;
  return [{ id: `u${now}`, title: t.slice(0, 80), text: x.slice(0, 8000), cat: "Мои", own: true }, ...list];
}
export function removePrompt(list: PromptItem[], id: string): PromptItem[] { return list.filter((p) => p.id !== id); }
export function filterPrompts(all: PromptItem[], q: string, cat: string): PromptItem[] {
  const s = q.trim().toLowerCase();
  return all.filter((p) => (cat === "all" || p.cat === cat) && (!s || `${p.title} ${p.text}`.toLowerCase().includes(s)));
}

/** Ошибка про хранилище Ollama (Ollama запущена не через PRISM или с другой папкой): тогда предлагаем перезапуск. */
export function needsOllamaRestart(msg: string): boolean {
  return /ollama/i.test(msg) && /(через PRISM|не была запущена|закройте ollama|папка ollama изменилась|не найден)/i.test(msg);
}
