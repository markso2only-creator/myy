import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "./api";
import Markdown from "./Markdown";
import { MicButton, VoiceStatus } from "./VoiceUi";
import { useVoice } from "./voice";
import { lastMessages } from "./sphereLayout";
import * as Ic from "./icons";

interface Line { key: string; role: "user" | "assistant" | "error"; content: string; settings?: boolean }

// Состояние живёт на уровне модуля: при сворачивании и повторном раскрытии набранный текст и лента сохраняются.
const keep: { input: string; lines: Line[]; cid: number | null } = { input: "", lines: [], cid: null };
const SETTINGS_KINDS = ["not_running", "no_model", "model_missing"];

/**
 * Компактный чат в сфере. Использует тот же AI Engine, что и полное окно (команда send_message):
 * та же выбранная модель, роутер, память, контекст и история SQLite. Отдельного движка нет.
 */
export default function SpherePanel({ orb, onClose }: { orb: ReactNode; onClose: () => void }) {
  const [lines, setLines] = useState<Line[]>(keep.lines);
  const [input, setInput] = useState(keep.input);
  const [busy, setBusy] = useState(false);
  const [stream, setStream] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [ext, setExt] = useState(false); // генерацию ведёт другое окно
  const cid = useRef<number | null>(keep.cid);
  const busyRef = useRef(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const buf = useRef(""); const raf = useRef(0);

  const sync = (l: Line[]) => { keep.lines = l; setLines(l); };

  // При раскрытии берём самый свежий диалог из общей истории, чтобы сфера и полное окно продолжали один разговор.
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const list = await api.conversations();
        if (dead || busyRef.current) return;
        const id = list.length ? list[0].id : null;
        if (id !== null && id !== cid.current) {
          cid.current = id; keep.cid = id;
          const m = await api.messages(id, 6);
          if (dead) return;
          sync(lastMessages(m, 6).map((x) => ({ key: `m${x.id}`, role: x.role, content: x.content })));
        }
      } catch { /* история недоступна — начнём новый диалог при отправке */ }
    })();
    getCurrentWindow().setFocus().catch(() => {});
    setTimeout(() => taRef.current?.focus(), 60);
    return () => { dead = true; };
  }, []);

  useEffect(() => { keep.input = input; }, [input]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [lines, stream]);
  useEffect(() => {
    const el = taRef.current; if (!el) return;
    el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 90)}px`;
  }, [input]);

  useEffect(() => {
    const flush = () => { raf.current = 0; const d = buf.current; buf.current = ""; if (d) setStream((s) => (s ?? "") + d); };
    const a = listen<{ conversation_id: number; delta: string }>("ai-chunk", (e) => {
      if (!busyRef.current || e.payload.conversation_id !== cid.current) return;
      setStatus(""); buf.current += e.payload.delta;
      if (!raf.current) raf.current = requestAnimationFrame(flush); // не чаще одного обновления за кадр
    });
    const b = listen<{ conversation_id: number; text: string }>("ai-status", (e) => { if (busyRef.current && e.payload.conversation_id === cid.current) setStatus(e.payload.text); });
    const c = listen<string>("sphere-state", (e) => setExt(!busyRef.current && (e.payload === "thinking" || e.payload === "speaking")));
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
      void a.then((f) => f()); void b.then((f) => f()); void c.then((f) => f());
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const send = useCallback(async (override?: string) => {
    const text = (override ?? input).trim();
    if (!text || busyRef.current || ext) return;
    busyRef.current = true; setBusy(true); setInput(""); keep.input = ""; setStream(""); setStatus("");
    const tmpKey = `t${Date.now()}`;
    let cur = [...keep.lines, { key: tmpKey, role: "user" as const, content: text }];
    sync(cur);
    try {
      let id = cid.current;
      if (id === null) { id = (await api.create()).id; cid.current = id; keep.cid = id; }
      const out = await api.send(id, text);
      cur = cur.filter((l) => l.key !== tmpKey);
      cur.push({ key: `m${out.user.id}`, role: "user", content: out.user.content });
      if (out.assistant) cur.push({ key: `m${out.assistant.id}`, role: "assistant", content: out.assistant.content });
      if (out.error) cur.push({ key: `e${Date.now()}`, role: "error", content: out.error, settings: !!out.error_kind && SETTINGS_KINDS.includes(out.error_kind) });
      sync(lastMessages(cur, 12));
      void emit("history-changed", { conversation_id: id }); // полное окно подтянет новый диалог
      if (out.assistant) void voice.onAnswer(out.assistant.content);
    } catch (e) {
      sync([...cur, { key: `e${Date.now()}`, role: "error", content: String(e) }]);
    } finally {
      busyRef.current = false; setBusy(false); setStream(null); setStatus("");
      setTimeout(() => taRef.current?.focus(), 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, ext]);

  const voice = useVoice((text, auto) => { if (auto) void send(text); else { setInput((c) => (c ? `${c} ${text}` : text)); taRef.current?.focus(); } });

  const openFull = (view?: string) => { void invoke("open_full", { view: view ?? "chat" }); };
  const newChat = () => { if (busyRef.current) return; cid.current = null; keep.cid = null; sync([]); setTimeout(() => taRef.current?.focus(), 0); };
  const blocked = busy || ext;

  return (
    <>
      <div className="sq-card">
        <div className="sq-head">
          <b>PRISM</b>
          <span className="sq-sub">{ext ? "отвечает…" : busy ? (status || "думает…") : "быстрый чат"}</span>
          <div className="sq-tools">
            <button onClick={newChat} disabled={busy} title="Новый чат" aria-label="Новый чат"><Ic.Plus /></button>
            <button onClick={() => openFull("chat")} title="Открыть полное приложение" aria-label="Открыть полное приложение"><Ic.Chat /></button>
            <button onClick={onClose} title="Свернуть (Esc)" aria-label="Свернуть"><Ic.Close /></button>
          </div>
        </div>
        <div className="sq-msgs">
          {lines.length === 0 && stream === null && <p className="sq-empty">Спросите что угодно: ответ появится здесь, а диалог сохранится в истории PRISM.</p>}
          {lines.map((l) => (
            <div key={l.key} className={`sq-msg ${l.role}`}>
              {l.role === "assistant" ? <Markdown text={l.content} /> : <div className="plain">{l.content}</div>}
              {l.settings && <button className="txt-btn" onClick={() => openFull("settings")}>Открыть настройки</button>}
            </div>
          ))}
          {stream === "" && <div className="sq-msg assistant typing">{status || "PRISM думает…"}</div>}
          {stream !== null && stream !== "" && <div className="sq-msg assistant"><Markdown text={stream} /></div>}
          <div ref={endRef} />
        </div>
        <VoiceStatus v={voice} />
      </div>
      <div className="sq-row">
        <div className="sq-dock">
          <MicButton v={voice} className="sq-ic" />
          <textarea
            ref={taRef} rows={1} value={input} placeholder={ext ? "Идёт ответ в другом окне…" : "Спросите PRISM…"}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
          />
          {busy
            ? <button className="sq-ic stop" onClick={() => api.stop().catch(() => {})} title="Остановить" aria-label="Остановить"><Ic.Stop /></button>
            : <button className="sq-ic go" onClick={() => void send()} disabled={!input.trim() || blocked} title="Отправить" aria-label="Отправить"><Ic.Send /></button>}
        </div>
        <div className="sq-orb">{orb}</div>
      </div>
    </>
  );
}
