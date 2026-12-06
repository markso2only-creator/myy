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
