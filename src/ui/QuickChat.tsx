import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { api } from "./api";
import Markdown from "./Markdown";
import { MicButton, VoiceStatus } from "./VoiceUi";
import { useVoice } from "./voice";
import * as Ic from "./icons";

interface Line { key: string; role: "user" | "assistant" | "error"; content: string; settings?: boolean }
const SETTINGS_KINDS = ["not_running", "no_model", "model_missing"];
const tail = <T,>(a: T[], n: number) => a.slice(Math.max(0, a.length - n));

/**
 * Быстрый чат: окно рядом со сферой (клик по сфере). Использует тот же AI Engine, что и полное приложение
 * (команда send_message): общие модель, роутер, память, история SQLite. Отдельного движка нет.
 */
export default function QuickChat() {
  const [lines, setLines] = useState<Line[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [stream, setStream] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [ext, setExt] = useState(false);   // ответ генерирует другое окно
  const [pinned, setPinned] = useState(false);
  const cid = useRef<number | null>(null);
  const busyRef = useRef(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const buf = useRef(""); const raf = useRef(0);

  // Подтягиваем самый свежий диалог из общей истории: сфера и полное окно продолжают один разговор.
  const loadLatest = useCallback(async () => {
    try {
      const list = await api.conversations();
      if (busyRef.current) return;
      const id = list.length ? list[0].id : null;
      if (id !== cid.current) {
        cid.current = id;
        const m = id === null ? [] : await api.messages(id, 6);
        setLines(tail(m, 6).map((x) => ({ key: `m${x.id}`, role: x.role, content: x.content })));
      }
    } catch { /* история недоступна — начнём новый диалог при отправке */ }
  }, []);

  const hide = useCallback(() => { void invoke("quick_hide"); }, []);

  useEffect(() => {
    void loadLatest();
    taRef.current?.focus();
    const a = listen("quick-open", () => { void loadLatest(); setTimeout(() => taRef.current?.focus(), 30); });
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") hide(); };
    window.addEventListener("keydown", onKey);
    return () => { void a.then((f) => f()); window.removeEventListener("keydown", onKey); };
  }, [loadLatest, hide]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [lines, stream]);
  useEffect(() => {
    const el = taRef.current; if (!el) return;
    el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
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
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
      void a.then((f) => f()); void b.then((f) => f()); void c.then((f) => f());
    };
  }, []);

  const voiceRef = useRef<ReturnType<typeof useVoice> | null>(null);
  const send = useCallback(async (override?: string) => {
    const text = (override ?? input).trim();
    if (!text || busyRef.current || ext) return;
    busyRef.current = true; setBusy(true); setInput(""); setStream(""); setStatus("");
    const tmpKey = `t${Date.now()}`;
    let cur: Line[] = [...lines, { key: tmpKey, role: "user", content: text }];
    setLines(cur);
    try {
      let id = cid.current;
      if (id === null) { id = (await api.create()).id; cid.current = id; }
      const out = await api.send(id, text);
      cur = cur.filter((l) => l.key !== tmpKey);
      cur.push({ key: `m${out.user.id}`, role: "user", content: out.user.content });
      if (out.assistant) cur.push({ key: `m${out.assistant.id}`, role: "assistant", content: out.assistant.content });
      if (out.error) cur.push({ key: `e${Date.now()}`, role: "error", content: out.error, settings: !!out.error_kind && SETTINGS_KINDS.includes(out.error_kind) });
      setLines(tail(cur, 12));
      void emit("history-changed", { conversation_id: id }); // полное окно подхватит диалог
      if (out.assistant) void voiceRef.current?.onAnswer(out.assistant.content);
    } catch (e) {
      setLines([...cur, { key: `e${Date.now()}`, role: "error", content: String(e) }]);
    } finally {
      busyRef.current = false; setBusy(false); setStream(null); setStatus("");
      setTimeout(() => taRef.current?.focus(), 0);
    }
  }, [input, ext, lines]);

  const voice = useVoice((text, auto) => { if (auto) void send(text); else { setInput((c) => (c ? `${c} ${text}` : text)); taRef.current?.focus(); } });
  voiceRef.current = voice;

  const openFull = (view: string) => { void invoke("open_full", { view }); hide(); };
  const newChat = () => { if (busyRef.current) return; cid.current = null; setLines([]); setTimeout(() => taRef.current?.focus(), 0); };
  const pin = () => { const n = !pinned; setPinned(n); void invoke("quick_pin", { on: n }); };
  const blocked = busy || ext;

  return (
    <div className="qc">
      <div className="qc-head" data-tauri-drag-region>
        <b data-tauri-drag-region>PRISM</b>
        <span className="qc-sub" data-tauri-drag-region>{ext ? "отвечает…" : busy ? (status || "думает…") : "быстрый чат"}</span>
        <div className="qc-tools">
          <button onClick={pin} className={pinned ? "on" : ""} title={pinned ? "Открепить (сворачивать при потере фокуса)" : "Закрепить (не сворачивать)"} aria-label="Закрепить"><Ic.Pin /></button>
          <button onClick={newChat} disabled={busy} title="Новый чат" aria-label="Новый чат"><Ic.Plus /></button>
          <button onClick={() => openFull("chat")} title="Открыть полное приложение" aria-label="Открыть полное приложение"><Ic.Chat /></button>
          <button onClick={hide} title="Свернуть (Esc)" aria-label="Свернуть"><Ic.Close /></button>
        </div>
      </div>
      <div className="qc-msgs">
        {lines.length === 0 && stream === null && <p className="qc-empty">Спросите что угодно. Ответ появится здесь, а диалог сохранится в истории PRISM.</p>}
        {lines.map((l) => (
          <div key={l.key} className={`qc-msg ${l.role}`}>
            {l.role === "assistant" ? <Markdown text={l.content} /> : <div className="plain">{l.content}</div>}
            {l.settings && <button className="txt-btn" onClick={() => openFull("settings")}>Открыть настройки</button>}
          </div>
        ))}
        {stream === "" && <div className="qc-msg assistant typing">{status || "PRISM думает…"}</div>}
        {stream !== null && stream !== "" && <div className="qc-msg assistant"><Markdown text={stream} /></div>}
        <div ref={endRef} />
      </div>
      <VoiceStatus v={voice} />
      <div className="qc-dock">
        <MicButton v={voice} className="qc-ic" />
        <textarea
          ref={taRef} rows={1} value={input} placeholder={ext ? "Идёт ответ в другом окне…" : "Спросите PRISM…"}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
        />
        {busy
          ? <button className="qc-ic stop" onClick={() => api.stop().catch(() => {})} title="Остановить" aria-label="Остановить"><Ic.Stop /></button>
          : <button className="qc-ic go" onClick={() => void send()} disabled={!input.trim() || blocked} title="Отправить" aria-label="Отправить"><Ic.Send /></button>}
      </div>
    </div>
  );
}
