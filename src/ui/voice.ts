// PRISM v17 — голос: запись с микрофона, локальное распознавание (через Rust), озвучивание системными голосами.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { encodeWav, toBase64, resampleMono, plainForSpeech, splitSentences, micErrorText, errText } from "./voiceUtil";
export { encodeWav, toBase64, resampleMono, plainForSpeech, splitSentences, micErrorText, errText };

export type SttEngine = "windows" | "whisper" | "browser";
export interface VoiceSettings {
  sttEngine: SttEngine;
  lang: string;            // "ru" | "en" | "auto" ...
  voiceURI: string;        // "" — голос по умолчанию для языка
  rate: number;            // 0.5 … 2
  autoSpeak: boolean;      // озвучивать ответы
  voiceMode: boolean;      // голосовой режим: слушаю → отвечаю → слушаю
  localVoicesOnly: boolean;// только локальные голоса (не уходят в сеть)
  allowCloudStt: boolean;  // разрешить облачное распознавание браузера (по умолчанию выключено)
  silenceMs: number;       // пауза, после которой запись завершается
  autoSend: boolean;       // отправлять распознанный текст сразу
}
export const DEFAULT_VOICE: VoiceSettings = {
  sttEngine: "windows", lang: "ru", voiceURI: "", rate: 1, autoSpeak: false, voiceMode: false,
  localVoicesOnly: true, allowCloudStt: false, silenceMs: 1600, autoSend: true,
};
const KEY = "prism.voice";
export const loadVoice = (): VoiceSettings => {
  try { return { ...DEFAULT_VOICE, ...JSON.parse(localStorage.getItem(KEY) || "{}") }; } catch { return DEFAULT_VOICE; }
};
export const saveVoice = (v: VoiceSettings) => {
  try { localStorage.setItem(KEY, JSON.stringify(v)); window.dispatchEvent(new Event("prism-voice")); } catch { /* ignore */ }
};

// ── запись ──────────────────────────────────────────────────────────────────
export interface RecHandle { stop: () => void; cancel: () => void; done: Promise<ArrayBuffer | null> }

/** Запись с микрофона. onLevel — уровень 0..1; запись останавливается сама после паузы речи (silenceMs) или через maxMs. */
export async function startRecording(opts: { silenceMs: number; maxMs?: number; onLevel?: (l: number) => void; onSpeech?: () => void }): Promise<RecHandle> {
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error("Микрофон недоступен в этом окне"), { name: "NotFoundError" });
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AC();
  const src = ctx.createMediaStreamSource(stream);
  const an = ctx.createAnalyser(); an.fftSize = 1024; src.connect(an);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  let cancelled = false, finished = false, heard = false;
  let lastVoice = performance.now(); const t0 = performance.now();
  // порог речи подстраивается под шум: берём калибровку первых ~300 мс
  let noise = 0, calib = 0;
  const data = new Float32Array(an.fftSize);
  let resolve!: (b: ArrayBuffer | null) => void;
  const done = new Promise<ArrayBuffer | null>((r) => { resolve = r; });
  const finish = () => {
    if (finished) return; finished = true;
    clearInterval(timer);
    try { proc.disconnect(); src.disconnect(); } catch { /* ignore */ }
    stream.getTracks().forEach((t) => t.stop());
    const rate = ctx.sampleRate;
    void ctx.close().catch(() => {});
    if (cancelled || !heard) { resolve(null); return; }
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const all = new Float32Array(total); let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; }
    resolve(encodeWav(resampleMono(all, rate, 16000), 16000));
  };
  proc.onaudioprocess = (e: AudioProcessingEvent) => { if (!finished) chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
  src.connect(proc); proc.connect(ctx.destination); // ScriptProcessor работает только при подключении к выходу (звук не воспроизводится: выход не заполняется)
  const timer = setInterval(() => {
    an.getFloatTimeDomainData(data);
    let sum = 0; for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    const rms = Math.sqrt(sum / data.length), now = performance.now();
    opts.onLevel?.(Math.min(1, rms * 8));
    if (now - t0 < 300) { noise = (noise * calib + rms) / (calib + 1); calib++; return; }
    const thr = Math.max(0.012, noise * 2.5);
    if (rms > thr) { if (!heard) opts.onSpeech?.(); heard = true; lastVoice = now; }
    if (heard && now - lastVoice > opts.silenceMs) finish();
    else if (!heard && now - t0 > 12000) finish(); // никто не заговорил
    else if (now - t0 > (opts.maxMs ?? 60000)) finish();
  }, 80);
  return { stop: finish, cancel: () => { cancelled = true; finish(); }, done };
}

// ── озвучивание ─────────────────────────────────────────────────────────────
export const ttsSupported = () => typeof window !== "undefined" && "speechSynthesis" in window;

export function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  return new Promise((res) => {
    if (!ttsSupported()) return res([]);
    const get = () => window.speechSynthesis.getVoices();
    const v = get();
    if (v.length) return res(v);
    const h = () => { window.speechSynthesis.removeEventListener("voiceschanged", h); res(get()); };
    window.speechSynthesis.addEventListener("voiceschanged", h);
    setTimeout(() => { window.speechSynthesis.removeEventListener("voiceschanged", h); res(get()); }, 1500);
  });
}

export function pickVoice(voices: SpeechSynthesisVoice[], s: VoiceSettings): SpeechSynthesisVoice | null {
  const pool = s.localVoicesOnly ? voices.filter((v) => v.localService) : voices;
  const exact = pool.find((v) => v.voiceURI === s.voiceURI);
  if (exact) return exact;
  const l = s.lang === "auto" ? "ru" : s.lang.toLowerCase();
  return pool.find((v) => v.lang.toLowerCase().startsWith(l)) ?? null;
}

let speakToken = 0;
export function stopSpeaking() { speakToken++; if (ttsSupported()) window.speechSynthesis.cancel(); }

/** Озвучивает текст. Возвращает промис, который завершается по окончанию или остановке. */
export async function speak(text: string, s: VoiceSettings, onStart?: () => void): Promise<void> {
  if (!ttsSupported()) throw new Error("Озвучивание не поддерживается в этом окне");
  const plain = plainForSpeech(text);
  if (!plain) return;
  stopSpeaking();
  const my = ++speakToken;
  const voices = await loadVoices();
  const voice = pickVoice(voices, s);
  if (s.localVoicesOnly && !voice && voices.length > 0 && !voices.some((v) => v.localService && v.lang.toLowerCase().startsWith(s.lang === "auto" ? "ru" : s.lang))) {
    throw new Error(`В Windows нет локального голоса для языка «${s.lang}». Установите голос: Параметры → Время и язык → Речь, или разрешите любые голоса в настройках голоса.`);
  }
  let first = true;
  for (const part of splitSentences(plain)) {
    if (my !== speakToken) return;
    await new Promise<void>((res, rej) => {
      const u = new SpeechSynthesisUtterance(part);
      if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = s.lang === "auto" ? "ru-RU" : s.lang;
      u.rate = Math.max(0.5, Math.min(2, s.rate));
      u.onstart = () => { if (first) { first = false; onStart?.(); } };
      u.onend = () => res();
      u.onerror = (e) => (e.error === "canceled" || e.error === "interrupted" ? res() : rej(new Error(`Ошибка озвучивания: ${e.error}`)));
      window.speechSynthesis.speak(u);
    });
  }
}

// ── облачное распознавание браузера (только с явного согласия) ─────────────
type SR = { new (): { lang: string; interimResults: boolean; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onerror: (e: { error: string }) => void; onend: () => void; start: () => void; stop: () => void; abort: () => void } };
export const browserSttSupported = () => !!((window as unknown as { SpeechRecognition?: SR }).SpeechRecognition || (window as unknown as { webkitSpeechRecognition?: SR }).webkitSpeechRecognition);
function browserListen(lang: string): { done: Promise<string>; stop: () => void } {
  const W = window as unknown as { SpeechRecognition?: SR; webkitSpeechRecognition?: SR };
  const C = W.SpeechRecognition || W.webkitSpeechRecognition!;
  const r = new C(); r.lang = lang === "auto" ? "ru-RU" : lang.length === 2 ? `${lang}-${lang.toUpperCase()}`.replace("RU-RU", "ru-RU").replace("EN-EN", "en-US") : lang; r.interimResults = false;
  let text = "";
  const done = new Promise<string>((res, rej) => {
    r.onresult = (e) => { text = Array.from(e.results).map((x) => x[0].transcript).join(" "); };
    r.onerror = (e) => rej(new Error(e.error === "not-allowed" ? "Доступ к микрофону запрещён" : e.error === "network" ? "Нет связи с облачным сервисом распознавания" : `Ошибка распознавания: ${e.error}`));
    r.onend = () => res(text);
  });
  r.start();
  return { done, stop: () => r.stop() };
}

// ── хук голосового режима ───────────────────────────────────────────────────
export type VoiceState = "idle" | "listening" | "processing" | "speaking";

export function useVoice(onText: (text: string, auto: boolean) => void) {
  const [cfg, setCfg] = useState<VoiceSettings>(loadVoice);
  const [state, setState] = useState<VoiceState>("idle");
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<RecHandle | null>(null);
  const br = useRef<{ stop: () => void } | null>(null);
  const cfgRef = useRef(cfg); cfgRef.current = cfg;
  const cb = useRef(onText); cb.current = onText;
  const alive = useRef(true);
  const loop = useRef(false); // голосовой режим активен

  useEffect(() => {
    const h = () => setCfg(loadVoice());
    window.addEventListener("prism-voice", h);
    return () => { alive.current = false; window.removeEventListener("prism-voice", h); stopSpeaking(); rec.current?.cancel(); br.current?.stop(); };
  }, []);

  const listen = useCallback(async () => {
    const c = cfgRef.current;
    if (state === "listening" || state === "processing") return;
    stopSpeaking(); setError(null); setHeard(false);
    try {
      if (c.sttEngine === "browser") {
        if (!c.allowCloudStt) throw new Error("Облачное распознавание выключено в настройках конфиденциальности.");
        if ((await api.routerGet().catch(() => null))?.mode === "offline") throw new Error("Режим Offline: облачное распознавание отключено. Выберите «Windows (локально)» или whisper.cpp.");
        if (!browserSttSupported()) throw new Error("Браузерное распознавание речи недоступно в этом окне. Выберите «Windows (локально)» или whisper.cpp в настройках голоса.");
        setState("listening");
        const h = browserListen(c.lang); br.current = h;
        const text = (await h.done).trim(); br.current = null;
        if (!alive.current) return;
        setState("idle");
        if (text) cb.current(text, c.autoSend); else setError("Речь не распознана.");
        return;
      }
      const h = await startRecording({ silenceMs: c.silenceMs, onLevel: (l) => alive.current && setLevel(l), onSpeech: () => alive.current && setHeard(true) });
      rec.current = h; setState("listening");
      const wav = await h.done; rec.current = null; setLevel(0);
      if (!alive.current) return;
      if (!wav) { setState("idle"); loop.current = false; setError("Речь не обнаружена. Нажмите микрофон и говорите ближе к микрофону."); return; }
      setState("processing");
      const text = (await api.voiceTranscribe(c.sttEngine, c.lang, toBase64(wav))).trim();
      if (!alive.current) return;
      setState("idle");
      if (text) cb.current(text, c.autoSend); else { setError("Речь не распознана. Попробуйте ещё раз или выберите другой движок в настройках голоса."); loop.current = false; }
    } catch (e) {
      rec.current = null; br.current = null; setLevel(0);
      if (!alive.current) return;
      setState("idle"); loop.current = false;
      setError(errText(e));
    }
  }, [state]);

  const stopListening = useCallback(() => { loop.current = false; rec.current?.stop(); br.current?.stop(); }, []);
  const cancel = useCallback(() => { loop.current = false; rec.current?.cancel(); br.current?.stop(); stopSpeaking(); if (alive.current) { setState("idle"); setLevel(0); } }, []);

  /** Озвучить ответ (если включено), затем в голосовом режиме снова слушать. */
  const onAnswer = useCallback(async (text: string) => {
    const c = cfgRef.current;
    if (!(c.autoSpeak || c.voiceMode)) return;
    try {
      await speak(text, c, () => alive.current && setState("speaking"));
    } catch (e) { if (alive.current) setError(String((e as Error).message ?? e)); loop.current = false; }
    if (!alive.current) return;
    setState((s) => (s === "speaking" ? "idle" : s));
    if (c.voiceMode && loop.current) void listen();
  }, [listen]);

  const stopSpeech = useCallback(() => { stopSpeaking(); if (alive.current) setState((s) => (s === "speaking" ? "idle" : s)); loop.current = false; }, []);
  const startVoiceLoop = useCallback(() => { loop.current = true; void listen(); }, [listen]);
  const update = useCallback((p: Partial<VoiceSettings>) => { const n = { ...cfgRef.current, ...p }; setCfg(n); saveVoice(n); }, []);

  return { cfg, state, level, heard, error, clearError: () => setError(null), listen: () => { loop.current = cfgRef.current.voiceMode; void listen(); }, startVoiceLoop, stopListening, cancel, onAnswer, stopSpeech, update };
}
