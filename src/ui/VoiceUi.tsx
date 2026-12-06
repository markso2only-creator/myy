import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, VoiceCfg } from "./api";
import * as Ic from "./icons";
import { useVoice, VoiceSettings, loadVoice, saveVoice, loadVoices, speak, stopSpeaking, ttsSupported, browserSttSupported, startRecording, errText } from "./voice";

type V = ReturnType<typeof useVoice>;

/** Кнопка микрофона: запись / идёт распознавание / озвучивание (остановка). */
export function MicButton({ v, className = "attach" }: { v: V; className?: string }) {
  const { state } = v;
  const click = () => {
    if (state === "listening") v.stopListening();
    else if (state === "speaking") v.stopSpeech();
    else if (state === "idle") v.cfg.voiceMode ? v.startVoiceLoop() : v.listen();
  };
  const title = state === "listening" ? "Слушаю — нажмите, чтобы закончить" : state === "processing" ? "Распознаю речь…" : state === "speaking" ? "Остановить озвучивание" : v.cfg.voiceMode ? "Голосовой режим: нажмите и говорите" : "Продиктовать сообщение";
  return (
    <button type="button" className={`${className} mic mic-${state}`} onClick={click} disabled={state === "processing"} aria-label={title} title={title}
      style={state === "listening" ? { ["--lvl" as string]: v.level } : undefined}>
      {state === "speaking" ? <Ic.Speaker /> : <Ic.Mic />}
      {state === "listening" && <i className="mic-ring" />}
      {state === "processing" && <i className="mic-spin" />}
    </button>
  );
}

/** Строка состояния голоса: что происходит сейчас и ошибки. */
export function VoiceStatus({ v }: { v: V }) {
  if (v.state === "idle" && !v.error) return null;
  const text = v.state === "listening" ? (v.heard ? "Слушаю…" : "Говорите…") : v.state === "processing" ? "Распознаю речь локально…" : v.state === "speaking" ? "PRISM говорит…" : "";
  return (
    <div className={`voice-status${v.error ? " err" : ""}`} role="status">
      {v.state !== "idle" && <span className={`vdot vdot-${v.state}`} />}
      <span>{v.error ?? text}</span>
      {v.state !== "idle" && <button className="txt-btn" onClick={v.cancel}>Отмена</button>}
      {v.error && v.state === "idle" && <button className="txt-btn" onClick={v.clearError}>Скрыть</button>}
    </div>
  );
}

/** Переключатель текстового / голосового режима и озвучивания ответов. */
export function VoiceToggles({ v, className = "attach" }: { v: V; className?: string }) {
  return (
    <>
      <button type="button" className={`${className}${v.cfg.autoSpeak ? " on" : ""}`} onClick={() => { if (v.cfg.autoSpeak) v.stopSpeech(); v.update({ autoSpeak: !v.cfg.autoSpeak }); }}
        aria-pressed={v.cfg.autoSpeak} aria-label="Озвучивать ответы" title={v.cfg.autoSpeak ? "Ответы озвучиваются — нажмите, чтобы выключить" : "Озвучивать ответы"}>
        <Ic.Speaker />
      </button>
      <button type="button" className={`${className}${v.cfg.voiceMode ? " on" : ""}`} onClick={() => { v.cancel(); v.update({ voiceMode: !v.cfg.voiceMode }); }}
        aria-pressed={v.cfg.voiceMode} aria-label="Голосовой режим" title={v.cfg.voiceMode ? "Голосовой режим включён (говорите — PRISM ответит голосом)" : "Включить голосовой режим"}>
        <Ic.Wave />
      </button>
    </>
  );
}

const WHISPER_MODELS = [
  { file: "ggml-tiny.bin", label: "tiny (≈75 МБ, быстро, качество низкое)" },
  { file: "ggml-base.bin", label: "base (≈142 МБ, баланс)" },
  { file: "ggml-small-q5_1.bin", label: "small q5_1 (≈180 МБ, лучше для русского)" },
  { file: "ggml-small.bin", label: "small (≈466 МБ, лучшее качество из этих)" },
];
const hfWhisper = (f: string) => `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${f}`;

/** Настройки голоса (в Настройках). */
export function VoiceSettingsPanel() {
  const [s, setS] = useState<VoiceSettings>(loadVoice);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [cfg, setCfg] = useState<VoiceCfg | null>(null);
  const [recs, setRecs] = useState<string[] | null>(null);
  const [exe, setExe] = useState("");
  const [msg, setMsg] = useState("");
  const [prog, setProg] = useState<{ file: string; pct: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [lvl, setLvl] = useState<number | null>(null);

  const upd = (p: Partial<VoiceSettings>) => { const n = { ...s, ...p }; setS(n); saveVoice(n); };
  const refresh = useCallback(async () => {
    const [c, r] = await Promise.allSettled([api.voiceGet(), api.voiceRecognizers()]);
    if (c.status === "fulfilled") { setCfg(c.value); setExe(c.value.whisper_exe); }
    if (r.status === "fulfilled") setRecs(r.value);
  }, []);
  useEffect(() => { void refresh(); void loadVoices().then(setVoices); }, [refresh]);
  useEffect(() => {
    const u = listen<{ file: string; phase: string; total: number; completed: number }>("gguf-progress", (e) => {
      const p = e.payload;
      setProg(p.phase === "done" ? null : { file: p.file, pct: p.total > 0 ? Math.round((p.completed / p.total) * 100) : 0 });
    });
    return () => { void u.then((f) => f()); };
  }, []);

  const shownVoices = (s.localVoicesOnly ? voices.filter((v) => v.localService) : voices).sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true); setMsg("");
    try { await fn(); setMsg(ok); await refresh(); } catch (e) { setMsg(String(e)); } finally { setBusy(false); setProg(null); }
  };
  const testMic = async () => {
    setMsg(""); setLvl(0);
    try {
      let max = 0;
      const h = await startRecording({ silenceMs: 60000, maxMs: 2500, onLevel: (l) => { max = Math.max(max, l); setLvl(l); } });
      setTimeout(() => h.cancel(), 2500);
      await h.done;
      setMsg(max > 0.05 ? "Микрофон работает: сигнал есть." : "Микрофон открылся, но сигнала почти нет — проверьте, что выбран нужный микрофон и он не выключен.");
    } catch (e) { setMsg(errText(e)); }
    setLvl(null);
  };
  const winOk = recs !== null && recs.some((r) => r.toLowerCase().startsWith(s.lang === "auto" ? "ru" : s.lang.toLowerCase()));

  return (
    <div className="voice-settings">
      <div className="settings-block">
        <label>Распознавание речи</label>
        <select value={s.sttEngine} onChange={(e) => upd({ sttEngine: e.target.value as VoiceSettings["sttEngine"] })}>
          <option value="windows">Windows (встроенное, локально, без интернета)</option>
          <option value="whisper">whisper.cpp (локально, точнее; нужна настройка)</option>
          <option value="browser" disabled={!browserSttSupported()}>Облачное распознавание браузера{browserSttSupported() ? "" : " (недоступно в этом окне)"}</option>
        </select>
        <div className="row">
          <select value={s.lang} onChange={(e) => upd({ lang: e.target.value })}>
            <option value="ru">Русский</option><option value="en">English</option><option value="auto">Автоопределение (whisper)</option>
          </select>
          <button className="txt-btn" onClick={() => void testMic()}>Проверить микрофон</button>
          {lvl !== null && <span className="mm-bar" style={{ width: 120 }}><div style={{ width: `${Math.round(lvl * 100)}%` }} /></span>}
        </div>
        {s.sttEngine === "windows" && (
          <p className="hint">
            {recs === null ? "Проверяю установленные распознаватели Windows…" : winOk ? `Распознаватель для выбранного языка найден (${recs.join(", ")}).`
              : `В Windows не найден распознаватель для выбранного языка${recs.length ? ` (есть: ${recs.join(", ")})` : ""}. Добавьте язык с распознаванием речи в Параметры → Время и язык, либо используйте whisper.cpp.`}
            {" "}Качество встроенного движка скромнее whisper; аудио обрабатывается на вашем ПК.
          </p>
        )}
        {s.sttEngine === "whisper" && (
          <>
            <p className="hint">Скачайте сборку whisper.cpp для Windows (в ней есть whisper-cli.exe) со страницы релизов и укажите путь; модель скачивается отсюда. Всё работает локально.</p>
            <div className="row"><button className="txt-btn" onClick={() => void openUrl("https://github.com/ggml-org/whisper.cpp/releases")}>Страница релизов whisper.cpp</button></div>
            <input placeholder="Путь к whisper-cli.exe" value={exe} onChange={(e) => setExe(e.target.value)} />
            <div className="row">
              <select value={cfg?.whisper_model ?? ""} onChange={(e) => cfg && setCfg({ ...cfg, whisper_model: e.target.value })}>
                <option value="">Модель не выбрана</option>
                {(cfg?.models ?? []).map((m) => <option key={m.name} value={m.name}>{m.name} ({Math.round(m.size / 1e6)} МБ)</option>)}
              </select>
              <button className="txt-btn on" disabled={busy} onClick={() => void run(() => api.voiceSet(exe, cfg?.whisper_model ?? ""), "Настройки whisper сохранены.")}>Сохранить</button>
            </div>
            <div className="row">
              {WHISPER_MODELS.filter((m) => !cfg?.models.some((x) => x.name === m.file)).map((m) => (
                <button key={m.file} className="txt-btn" disabled={busy} onClick={() => void run(() => api.ggufDownload(hfWhisper(m.file), m.file, null), `Модель ${m.file} скачана.`)}>Скачать {m.label}</button>
              ))}
              {prog && <><span className="mm-bar" style={{ width: 140 }}><div style={{ width: `${prog.pct}%` }} /></span><span className="hint">{prog.pct}%</span><button className="txt-btn" onClick={() => void api.ggufCancel()}>Отмена</button></>}
            </div>
            {(cfg?.models ?? []).map((m) => <div className="row" key={m.name}><span className="hint">{m.name}</span><button className="txt-btn" disabled={busy} onClick={() => void run(() => api.voiceModelDelete(m.name), "Модель удалена.")}>Удалить</button></div>)}
          </>
        )}
      </div>

      <div className="settings-block">
        <label>Озвучивание ответов</label>
        {!ttsSupported() ? <p className="err">Озвучивание не поддерживается в этом окне.</p> : (
          <>
            <select value={s.voiceURI} onChange={(e) => upd({ voiceURI: e.target.value })}>
              <option value="">Голос по умолчанию для языка</option>
              {shownVoices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name} ({v.lang}){v.localService ? "" : " · онлайн"}</option>)}
            </select>
            {shownVoices.length === 0 && <p className="hint">Голосов нет. Добавьте их в Параметры Windows → Время и язык → Речь.</p>}
            <label>Скорость речи: {s.rate.toFixed(1)}×
              <input type="range" min={0.5} max={2} step={0.1} value={s.rate} onChange={(e) => upd({ rate: Number(e.target.value) })} />
            </label>
            <div className="row">
              <button className="txt-btn" onClick={() => void speak("Привет! Это проверка голоса PRISM.", s).catch((e) => setMsg(String(e.message ?? e)))}>Проверить голос</button>
              <button className="txt-btn" onClick={() => stopSpeaking()}>Остановить</button>
            </div>
            <label className="check"><input type="checkbox" checked={s.autoSpeak} onChange={(e) => upd({ autoSpeak: e.target.checked })} />Озвучивать ответы PRISM</label>
          </>
        )}
      </div>

      <div className="settings-block">
        <label>Голосовой режим и конфиденциальность</label>
        <label className="check"><input type="checkbox" checked={s.voiceMode} onChange={(e) => upd({ voiceMode: e.target.checked })} />Голосовой режим: после ответа PRISM снова слушает</label>
        <label className="check"><input type="checkbox" checked={s.autoSend} onChange={(e) => upd({ autoSend: e.target.checked })} />Отправлять распознанный текст сразу (иначе он попадёт в поле ввода)</label>
        <label>Пауза для завершения фразы: {(s.silenceMs / 1000).toFixed(1)} с
          <input type="range" min={800} max={3500} step={100} value={s.silenceMs} onChange={(e) => upd({ silenceMs: Number(e.target.value) })} />
        </label>
        <label className="check"><input type="checkbox" checked={s.localVoicesOnly} onChange={(e) => upd({ localVoicesOnly: e.target.checked, voiceURI: "" })} />Использовать только локальные голоса (онлайн-голоса отправляют текст в сеть)</label>
        <label className="check"><input type="checkbox" checked={s.allowCloudStt} onChange={(e) => upd({ allowCloudStt: e.target.checked })} />Разрешить облачное распознавание браузера (аудио уйдёт в интернет; по умолчанию выключено)</label>
        <p className="hint">Микрофон включается только после нажатия кнопки и выключается сразу после записи. Запись не сохраняется: аудио живёт в памяти и во временном файле, который удаляется сразу после распознавания. При локальных движках аудио не покидает компьютер.</p>
      </div>
      {msg && <p className="hint">{msg}</p>}
    </div>
  );
}
