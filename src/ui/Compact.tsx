import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, WebMode, WEB_NEXT, WEB_LABEL } from "./api";
import Markdown from "./Markdown";
import TaskStrip from "./TaskStrip";
import { useVoice, stopSpeaking } from "./voice";
import { useImages, toImageIn } from "./vision";
import { AttachImageButton, ImageTray, useVisionGate } from "./VisionUi";
import { MicButton, VoiceStatus, VoiceToggles } from "./VoiceUi";

const SETTINGS_KINDS = ["not_running", "no_model", "model_missing"];

const Svg = ({ children, fill = false }: { children: ReactNode; fill?: boolean }) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill={fill ? "currentColor" : "none"} stroke={fill ? "none" : "currentColor"} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);
const Sparkle = () => (
  <Svg fill>
    <path d="M12 2l2.2 6.6L21 11l-6.8 2.4L12 20l-2.2-6.6L3 11l6.8-2.4L12 2z" />
    <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" opacity=".7" />
  </Svg>
);
const ArrowUp = () => <Svg><path d="M12 19V5M5 12l7-7 7 7" strokeWidth="2.5" /></Svg>;
const StopIcon = () => <Svg fill><rect x="6" y="6" width="12" height="12" rx="2.5" /></Svg>;
const Expand = () => <Svg><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></Svg>;
const Gear = () => (
  <Svg>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z" />
  </Svg>
);

const Globe = () => (
  <Svg>
    <circle cx="12" cy="12" r="10" />
    <path d="M2 12h20" />
    <path d="M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z" />
  </Svg>
);

const WEB_NOTE = "Поиск в интернете включён: текст вашего вопроса отправляется в поисковую систему DuckDuckGo, страницы загружаются напрямую. История чата не отправляется.";

const openFull = (view: string) => invoke("open_full", { view }).catch(() => {});

export default function Compact() {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [menu, setMenu] = useState(false);
  const [closing, setClosing] = useState(false);
  const [lastUser, setLastUser] = useState<string | null>(null);
  const [answer, setAnswer] = useState<string | null>(null);
  const [stream, setStream] = useState<string | null>(null);
  const [err, setErr] = useState<{ text: string; settings: boolean } | null>(null);
  const [ready, setReady] = useState(true);
  const [confirmClear, setConfirmClear] = useState(false);
  const [webMode, setWebMode] = useState<WebMode>("auto");
  const [status, setStatus] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const cidRef = useRef<number | null>(null);
  const busyRef = useRef(false);
  const expandedRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const pics = useImages();
  const gate = useVisionGate();
  const voice = useVoice((text, auto) => { if (auto) void send(text); else { setInput((cur) => (cur ? `${cur} ${text}` : text)); inputRef.current?.focus(); } });
  const bodyRef = useRef<HTMLDivElement>(null);

  // Окно растёт вверх (оно прозрачное), затем плавно раскрывается содержимое.
  const setExp = async (v: boolean) => {
    if (expandedRef.current === v) return;
    expandedRef.current = v;
    if (v) {
      await invoke("panel_set_expanded", { expanded: true }).catch(() => {});
      setExpanded(true);
    } else {
      setExpanded(false);
      setTimeout(() => {
        if (!expandedRef.current) invoke("panel_set_expanded", { expanded: false }).catch(() => {});
      }, 360);
    }
  };

  useEffect(() => {
    inputRef.current?.focus();
    api.webMode().then(setWebMode).catch(() => {});
    Promise.all([api.settings(), api.status()])
      .then(([s, st]) => {
        const ok = s.model.startsWith("remote::") || (st.state === "running" && st.models.some((m) => m.name === s.model));
        setReady(ok);
        if (!ok) void setExp(true);
      })
      .catch(() => {});
    const a = listen<{ conversation_id: number; delta: string }>("ai-chunk", (e) => {
      if (busyRef.current && e.payload.conversation_id === cidRef.current) {
        setStatus("");
        setStream((s) => (s ?? "") + e.payload.delta);
      }
    });
    const s2 = listen<{ conversation_id: number; text: string }>("ai-status", (e) => {
      if (busyRef.current && e.payload.conversation_id === cidRef.current) setStatus(e.payload.text);
    });
    const d = listen<{ message: { content: string } | null }>("task-done", (e) => {
      setAnswer(e.payload.message?.content ?? null);
    });
    const b = listen("panel-closing", () => setClosing(true));
    const c = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (payload) inputRef.current?.focus();
    });
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") invoke("close_panel").catch(() => {});
    };
    window.addEventListener("keydown", key);
    return () => {
      a.then((f) => f());
      s2.then((f) => f());
      b.then((f) => f());
      d.then((f) => f());
      c.then((f) => f());
      window.removeEventListener("keydown", key);
    };
  }, []);

  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [stream, answer, err, menu, lastUser]);

  const send = async (override?: unknown) => {
    const typed = (typeof override === "string" ? override : input).trim();
    const sending = pics.images;
    if ((!typed && !sending.length) || busy) return;
    const text = typed || "Опиши это изображение и перепиши весь текст на нём.";
    let imageMode: "ocr" | undefined; let consent: boolean | undefined;
    if (sending.length) {
      try {
        await setExp(true);
        const plan = await api.visionPlan();
        if (plan.target !== "local") {
          const ch = await gate.ask(plan);
          if (ch === "cancel") return;
          if (ch === "models") { openFull("models"); return; }
          if (ch === "ocr") imageMode = "ocr"; else consent = true;
        }
      } catch (e) { setErr({ text: String(e), settings: false }); return; }
    }
    stopSpeaking();
    setMenu(false);
    setErr(null);
    setNotice(null);
    setStatus("");
    setLastUser(sending.length ? `🖼×${sending.length} ${text}` : text);
    pics.clear();
    setAnswer(null);
    setStream("");
    setInput("");
    busyRef.current = true;
    setBusy(true);
    await setExp(true);
    try {
      let id = cidRef.current;
      if (id === null) {
        id = (await api.create()).id;
        cidRef.current = id;
      }
      const out = await api.send(id, text, sending.length ? sending.map(toImageIn) : undefined, imageMode, consent);
      setAnswer(out.assistant?.content ?? null);
      if (out.assistant) void voice.onAnswer(out.assistant.content);
      if (out.error) {
        setErr({ text: out.error, settings: out.error_kind !== null && SETTINGS_KINDS.includes(out.error_kind) });
      }
    } catch (e) {
      setErr({ text: String(e), settings: false });
    } finally {
      busyRef.current = false;
      setStream(null);
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  const newDialog = () => {
    if (busy) return;
    cidRef.current = null;
    setLastUser(null);
    setAnswer(null);
    setErr(null);
    setMenu(false);
    setConfirmClear(false);
    void setExp(!ready);
    inputRef.current?.focus();
  };

  const toggleMenu = async () => {
    setConfirmClear(false);
    if (menu) {
      setMenu(false);
      if (!lastUser && ready) void setExp(false);
    } else {
      setMenu(true);
      await setExp(true);
    }
  };

  const copyAnswer = async () => {
    if (answer) await navigator.clipboard.writeText(answer).catch(() => {});
    setMenu(false);
  };

  const clearAll = async () => {
    if (!confirmClear) return setConfirmClear(true);
    try {
      await api.clear();
    } catch (e) {
      setErr({ text: String(e), settings: false });
    }
    newDialog();
  };

  const toggleWeb = async () => {
    try {
      const mode = await api.setWebMode(WEB_NEXT[webMode]);
      setWebMode(mode);
      if (mode === "on") {
        setNotice(WEB_NOTE);
        setMenu(false);
        await setExp(true);
      } else {
        setNotice(null);
        if (!lastUser && ready) void setExp(false);
      }
    } catch (e) {
      setErr({ text: String(e), settings: false });
    }
  };

  const shown = busy ? stream : answer;

  return (
    <div className={`cp-root${closing ? " closing" : ""}`}>
      <div className={`cp-card${expanded ? " expanded" : ""}`}>
        <div className={`cp-body${expanded ? " open" : ""}`} ref={bodyRef}>
          {menu ? (
            <div className="cp-menu">
              <button onClick={newDialog} disabled={busy}>Новый диалог</button>
              <button onClick={copyAnswer} disabled={!answer}>Скопировать последний ответ</button>
              <button onClick={() => openFull("history")}>История диалогов</button>
              <button className={confirmClear ? "danger" : ""} onClick={clearAll} disabled={busy}>
                {confirmClear ? "Нажмите ещё раз: удалить всю историю" : "Очистить историю"}
              </button>
            </div>
          ) : (
            <>
              {!ready && !lastUser && (
                <div className="cp-note">
                  Локальная модель не готова: проверьте Ollama и выберите модель.
                  <button className="cp-link" onClick={() => openFull("settings")}>Открыть настройки</button>
                </div>
              )}
              {notice && !lastUser && <div className="cp-note info">{notice}</div>}
              {lastUser && <div className="cp-user">{lastUser}</div>}
              {busy && stream === "" && (
                <div className="cp-typing" aria-label="PRISM думает">
                  {status && <span className="cp-status">{status}</span>}
                  <i /><i /><i />
                </div>
              )}
              {typeof shown === "string" && shown !== "" && (
                <div className="cp-answer"><Markdown text={shown} /></div>
              )}
              {err && (
                <div className="cp-error">
                  {err.text}
                  {err.settings && <button className="cp-link" onClick={() => openFull("settings")}>Открыть настройки</button>}
                </div>
              )}
            </>
          )}
        </div>

        <div className="cp-row">
          <span className="cp-mark"><Sparkle /></span>
          <input
            ref={inputRef}
            className="cp-input"
            value={input}
            placeholder="Чем я могу помочь?"
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => { pics.onPaste(e); }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <span className="cp-div" />
          {busy ? (
            <button className="cp-send stop" onClick={() => api.stop().catch(() => {})} aria-label="Остановить генерацию" title="Остановить"><StopIcon /></button>
          ) : (
            <button className="cp-send" onClick={() => void send()} disabled={!input.trim() && !pics.images.length} aria-label="Отправить" title="Отправить"><ArrowUp /></button>
          )}
        </div>

        <ImageTray images={pics.images} error={pics.error} onRemove={pics.remove} onDismissError={() => pics.setError(null)}
          onText={(t) => { setInput((cur) => (cur ? `${cur} ${t}` : t)); inputRef.current?.focus(); }} />
        {gate.element}
        <VoiceStatus v={voice} />
        <TaskStrip />

        <div className="cp-actions">
          <button className={`cp-icon${menu ? " on" : ""}`} onClick={toggleMenu} aria-label="Дополнительные функции" title="Дополнительные функции"><Sparkle /></button>
          <button className="cp-icon" onClick={() => openFull("settings")} aria-label="Настройки" title="Настройки"><Gear /></button>
          <button className={`cp-icon${webMode === "on" ? " on" : ""}${webMode === "auto" ? " auto" : ""}`} onClick={toggleWeb} aria-pressed={webMode === "on"} aria-label="Поиск в интернете" title={`Поиск в интернете — ${WEB_LABEL[webMode]}`}><Globe /></button>
          <AttachImageButton onFiles={pics.addFiles} className="cp-icon" />
          <MicButton v={voice} className="cp-icon" />
          <VoiceToggles v={voice} className="cp-icon" />
          <button className="cp-full" onClick={() => openFull("chat")}><Expand />Открыть полную версию</button>
        </div>
      </div>
    </div>
  );
}
