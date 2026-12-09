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

export const FRAG = `
precision highp float;
uniform vec2  uRes;
uniform float uTime;     // время внутренних атмосферных процессов
uniform float uSpin;     // независимое медленное вращение всей планеты
uniform vec3  uC1;       // основной цвет
uniform vec3  uC2;       // второй цвет
uniform vec3  uHi;       // светлый акцент
uniform float uEnergy;   // 0..1 — реакция на генерацию / клик
uniform vec2  uTilt;     // наклон от курсора, радианы
uniform float uLight;    // 1 — светлая тема (мягче свечение)
uniform vec2  uRot;      // поворот мышью: рыскание поверхности и наклон оси, радианы
uniform float uRing;     // 1 — рисовать кольцо
uniform float uR;        // радиус сферы в долях высоты холста
const float RING_IN = 1.30;
const float RING_OUT = 1.84;

float hash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1); p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
  return s;
}
mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1,0,0, 0,c,-s, 0,s,c); }
mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c,0,s, 0,1,0, -s,0,c); }
mat3 rotZ(float a) { float c = cos(a), s = sin(a); return mat3(c,-s,0, s,c,0, 0,0,1); }

// плотность кольца в точке плоскости (локальные координаты планеты)
float ringDensity(vec3 pr) {
  float r = length(pr.xz);
  float k = (r - RING_IN) / (RING_OUT - RING_IN);
  if (k <= 0.0 || k >= 1.0) return 0.0;
  float edge = smoothstep(0.0, 0.06, k) * smoothstep(1.0, 0.9, k);
  float bands = 0.5 + 0.5 * sin(k * 46.0 + fbm(vec3(k * 9.0, 0.3, 1.0)) * 6.0);
  float grain = fbm(vec3(k * 30.0, 2.0, 0.0));
  float gap = smoothstep(0.50, 0.54, k) * (1.0 - smoothstep(0.58, 0.62, k)); // щель Кассини
  return edge * (0.30 + 0.55 * bands * (0.6 + 0.8 * grain)) * (1.0 - 0.85 * gap);
}

void main() {
  vec2 uv = (gl_FragCoord.xy - 0.5 * uRes) / uRes.y;
  vec2 p = uv / uR;                                // единичная сфера
  float px = 1.0 / (uR * uRes.y);                  // размер пикселя в единицах радиуса

  // ориентация планеты: наклон оси, крен кольца и лёгкий параллакс от курсора
  mat3 O = rotY(uSpin) * rotZ(-0.30) * rotX(-0.32 + uTilt.y * 0.4 + uRot.y) * rotY(uTilt.x * 0.5);
  mat3 M = O;                                     // мир -> локальные (транспонирование ортогональной = обратная)
  // для ортогональной матрицы M^-1 = M^T; GLSL ES 1.00 без transpose(): умножение вектора слева даёт M^T * v
  vec3 ro = vec3(0.0, 0.0, 5.0) * M;
  vec3 rd = normalize(vec3(p * 0.2043, -1.0)) * M;
  vec3 Lw = normalize(vec3(-0.55 + 0.12 * sin(uTime * 0.11), 0.62 + 0.08 * cos(uTime * 0.09), 0.65)); // мягко «плывущий» свет
  vec3 L = Lw * M;
  vec3 V = -rd;

  // --- сфера
  float b = dot(ro, rd), c = dot(ro, ro) - 1.0;
  float h = b * b - c;
  float tS = 1e9;
  float cover = clamp((1.0 - length(p)) / px + 0.5, 0.0, 1.0);
  vec4 base = vec4(0.0);
  if (h > 0.0 || cover > 0.0) {
    float hh = max(h, 0.0);
    tS = -b - sqrt(hh);
    vec3 pl = ro + rd * tS;
    vec3 n = normalize(pl);

    // поверхность: вращение + газовые полосы + светлые завихрения
    mat3 Rs = rotY(uTime * 0.018 + uRot.x);
    vec3 q = Rs * n;
    float flow = uTime * (0.05 + 0.10 * uEnergy);
    float w = fbm(q * 2.2 + vec3(0.0, flow, 0.0));
    float w2 = fbm(q * 4.0 + w * 2.0 + vec3(flow, 0.0, 0.0));
    float band = 0.5 + 0.5 * sin(q.y * 7.5 + w * 4.2 + w2 * 1.5);
    vec3 deep = uC1 * 0.42;
    vec3 albedo = mix(deep, uC1, smoothstep(0.1, 0.9, band));
    albedo = mix(albedo, uC2, smoothstep(0.50, 0.95, w2) * 0.55);
    albedo = mix(albedo, uHi, smoothstep(0.72, 0.98, w * 0.6 + w2 * 0.55) * 0.55);

    // рельеф: нормаль возмущается градиентом шума (конечные разности в касательной плоскости)
    vec3 T1 = normalize(cross(n, vec3(0.0, 1.0, 0.0)) + vec3(1e-3, 0.0, 0.0));
    vec3 T2 = cross(n, T1);
    float h0 = fbm(q * 4.0);
    float h1 = fbm((Rs * normalize(n + T1 * 0.02)) * 4.0);
    float h2 = fbm((Rs * normalize(n + T2 * 0.02)) * 4.0);
    vec3 nb = normalize(n - 0.030 * (T1 * (h1 - h0) + T2 * (h2 - h0)) / 0.02);

    // облака: отдельный слой, вращается быстрее поверхности; даёт тень на поверхность (параллакс высоты)
    mat3 Rc = rotY(uTime * 0.030 + uRot.x * 1.1 + 1.3);
    vec3 cflow = vec3(0.0, flow * 0.6, 0.0);
    float cloud = smoothstep(0.54, 0.80, fbm((Rc * n) * 3.3 + cflow));
    float cshadow = smoothstep(0.54, 0.80, fbm((Rc * normalize(n - L * 0.07)) * 3.3 + cflow));
    albedo *= 1.0 - 0.42 * cshadow * (1.0 - cloud);

    // освещение
    float ndl = dot(nb, L);
    float ndlS = dot(n, L);
    float diff = smoothstep(-0.20, 1.0, ndl);
    // тень кольца на планете
    float shadow = 1.0;
    if (uRing > 0.5 && L.y != 0.0) {
      float s = -pl.y / L.y;
      if (s > 0.0) shadow = 1.0 - 0.75 * ringDensity(pl + L * s);
    }
    float lit = diff * shadow;
    vec3 col = albedo * (0.16 + 1.10 * lit);
    col += uC2 * 0.18 * (1.0 - diff) * smoothstep(-0.5, 0.2, ndl) * 0.8;      // тёплый/холодный отсвет у терминатора
    vec3 Hh = normalize(L + V);
    vec3 ns = normalize(mix(n, nb, 0.3));
    float spec = pow(max(dot(ns, Hh), 0.0), 64.0) * 0.30 * shadow;
    float sheen = pow(max(dot(ns, Hh), 0.0), 12.0) * 0.07 * shadow;
    // стеклянная кромка и отражение софтбокса
    float ndv = max(dot(n, V), 0.0);
    float fres = pow(1.0 - ndv, 3.0);
    vec3 refl = reflect(rd, n);
    float box = smoothstep(0.80, 0.97, dot(refl, normalize(Lw * M + vec3(-0.1, 0.35, 0.2))));
    vec3 env = mix(uC1 * 0.25, uHi, clamp(refl.y * 0.5 + 0.5, 0.0, 1.0)) * 0.55 + vec3(box * 0.9);
    col += env * (0.10 + 0.75 * fres) * (0.35 + 0.65 * diff);
    col += vec3(1.0) * (spec + sheen);
    // облака поверх поверхности (освещены по-своему, чуть выше — поэтому светлее у терминатора)
    float cdiff = smoothstep(-0.30, 0.9, ndlS);
    vec3 cloudCol = mix(vec3(0.88, 0.95, 1.0), uHi, 0.22) * (0.20 + 1.0 * cdiff * shadow);
    col = mix(col, cloudCol, cloud * 0.62);
    // атмосфера: рассеяние сильнее на освещённой стороне
    // Atmospheric limb: restrained blue-grey scattering, not a neon outline.
    col += uHi * fres * (0.18 + 0.20 * uEnergy) * (0.12 + 0.72 * smoothstep(-0.15, 0.7, ndlS));
    // затемнение к краю (объём) и внутреннее затенение на ночной стороне
    col *= mix(0.60, 1.0, pow(ndv, 0.40));
    col *= 1.0 + 0.20 * uEnergy;
    base = vec4(col * cover, cover);
  }

  // свечение вокруг планеты
  float d = length(p);
  float glowK = mix(0.20, 0.11, uLight) * (1.0 + 0.30 * uEnergy);
  float glow = exp(-(d - 1.0) * 4.0) * glowK * (1.0 - cover) * step(0.0, d - 0.94);
  vec3 glowCol = mix(uC1, uHi, 0.45) * glow;
  base.rgb += glowCol;
  base.a = clamp(base.a + glow * 0.9, 0.0, 1.0);

  // --- кольцо
  vec4 ring = vec4(0.0);
  float tR = 1e9;
  if (uRing > 0.5 && abs(rd.y) > 1e-4) {
    tR = -ro.y / rd.y;
    if (tR > 0.0) {
      vec3 pr = ro + rd * tR;
      float dens = ringDensity(pr);
      if (dens > 0.0) {
        float k = (length(pr.xz) - RING_IN) / (RING_OUT - RING_IN);
        // тень планеты на кольце
        float bb = dot(pr, L), cc = dot(pr, pr) - 1.0, hq = bb * bb - cc;
        float sh = (bb < 0.0 && hq > 0.0) ? smoothstep(0.0, 0.35, hq) : 0.0;
        // Muted mineral/ice ring: fine tonal variation instead of neon rainbow bands.
        float ringTone = 0.5 + 0.5 * sin(k * 34.0 + dens * 4.0);
        vec3 rc = mix(vec3(0.30, 0.39, 0.44), vec3(0.72, 0.81, 0.82), ringTone * 0.42);
        rc = mix(rc, uHi, 0.12);
        float lightSide = 0.35 + 0.65 * abs(dot(vec3(0.0, 1.0, 0.0), L));
        vec3 col = rc * (0.18 + 0.95 * lightSide * (1.0 - 0.85 * sh));
        float a = clamp(dens * (0.48 + 0.12 * uEnergy), 0.0, 0.68);
        ring = vec4(col * a, a);
      }
    }
  }

  // --- композиция (premultiplied alpha)
  vec4 outc;
  bool ringFront = tR < tS;
  if (ringFront) outc = ring + base * (1.0 - ring.a);
  else outc = base + ring * (1.0 - base.a);

  // лёгкий тональный маппинг, чтобы блик не «выжигал» цвет
  outc.rgb = outc.rgb / (1.0 + 0.18 * outc.rgb);
  outc.rgb = min(outc.rgb, vec3(outc.a));
  gl_FragColor = outc;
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
