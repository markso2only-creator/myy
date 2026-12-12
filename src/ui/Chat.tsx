import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useVoice, stopSpeaking } from "./voice";
import { MicButton, VoiceStatus, VoiceToggles } from "./VoiceUi";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, UpdateInfo, AttachmentMeta, Conversation, Message, OllamaStatus, ProviderInfo, RouterInfo, WebMode, WEB_NEXT, WEB_LABEL, REMOTE_PREFIX, isRemote } from "./api";
import Markdown from "./Markdown";
import Setup from "./Setup";
import TaskStrip from "./TaskStrip";
import Planet3D from "./Planet3D";
import * as Ic from "./icons";
import { useImages, toImageIn } from "./vision";
import { AttachImageButton, ImageTray, MsgImages, ShownImage, useVisionGate } from "./VisionUi";

const Settings = lazy(() => import("./Settings"));
const Dashboard = lazy(() => import("./Dashboard"));
const Models = lazy(() => import("./Models"));
const PcPage = lazy(() => import("./PcPage"));
const RouterPage = lazy(() => import("./RouterPage"));
const MultiAI = lazy(() => import("./MultiAI"));
const AgentPage = lazy(() => import("./AgentPage"));
const Prompts = lazy(() => import("./Prompts"));

interface UiMsg { key: string; role: "user" | "assistant" | "error"; content: string; toSettings?: boolean; imgs?: ShownImage[] }
type View = "chat" | "prompts" | "agent" | "history" | "stats" | "pc" | "models" | "router" | "multi" | "settings" | "info";

const SETTINGS_KINDS = ["not_running", "no_model", "model_missing"];
const toUi = (m: Message, imgs?: ShownImage[]): UiMsg => ({ key: `m${m.id}`, role: m.role, content: m.content, imgs: imgs && imgs.length ? imgs : undefined });
const attImgs = (all: AttachmentMeta[], mid: number): ShownImage[] => all.filter((a) => a.message_id === mid).map((a) => ({ id: a.id, name: a.name, url: `data:image/jpeg;base64,${a.thumb}` }));
const plain = (s: string) => s.replace(/[*_`#>[\]]/g, "").replace(/\s+/g, " ").trim();
const fmtAgo = (sec: number) => {
  const s = Math.max(0, Date.now() / 1000 - sec);
  if (s < 60) return "Только что";
  if (s < 3600) return `${Math.floor(s / 60)} мин назад`;
  return fmtTime(sec);
};
// Тема «Космос» меняет часть разметки (планета-картинка, меню «⋯» у диалога), поэтому следим за классом <html>.
function useCosmos() {
  const get = () => document.documentElement.classList.contains("cosmos");
  const [on, setOn] = useState(get);
  useEffect(() => {
    const mo = new MutationObserver(() => setOn(get()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);
  return on;
}
const fmtTime = (sec: number) => {
  const d = new Date(sec * 1000);
  if (Date.now() / 1000 - sec < 60) return "Только что";
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
};

const NAV: { id: View; label: string; icon: JSX.Element }[] = [
  { id: "chat", label: "Чаты", icon: <Ic.Chat /> },
  { id: "history", label: "История", icon: <Ic.Clock /> },
  { id: "models", label: "Модели", icon: <Ic.Cube /> },
  { id: "pc", label: "Кастомизация ПК", icon: <Ic.Palette /> },
  { id: "prompts", label: "Шаблоны", icon: <Ic.Book /> },
  { id: "agent", label: "Агент", icon: <Ic.Bot /> },
  { id: "router", label: "Роутер", icon: <Ic.Route /> },
  { id: "multi", label: "Multi-AI", icon: <Ic.Multi /> },
  { id: "stats", label: "Статистика", icon: <Ic.Chart /> },
  { id: "settings", label: "Настройки", icon: <Ic.Gear /> },
  { id: "info", label: "Информация", icon: <Ic.Info /> },
];

const CHIPS = [
  { label: "Напиши текст", prefix: "Напиши текст: ", icon: <Ic.Pen /> },
  { label: "Помоги с кодом", prefix: "Помоги с кодом: ", icon: <Ic.Code /> },
  { label: "Краткий пересказ", prefix: "Сделай краткий пересказ: ", icon: <Ic.Doc /> },
];

function ConvItem({ c, active, onOpen, onDelete, cosmos }: { c: Conversation; active: boolean; onOpen: () => void; onDelete: () => void; cosmos?: boolean }) {
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(false);
    const t = setTimeout(() => window.addEventListener("click", close), 0);
    return () => { clearTimeout(t); window.removeEventListener("click", close); };
  }, [menu]);
  return (
    <div className={`ci${active ? " active" : ""}`}>
      <button className="ci-main" onClick={onOpen}>
        <span className="ci-ico"><Ic.Spark /></span>
        <span className="ci-text">
          <span className="ci-title">{c.title || "Без названия"}</span>
          {cosmos ? <span className="ci-prev">{fmtAgo(c.updated_at)}</span> : <span className="ci-prev">{plain(c.preview) || "…"}</span>}
        </span>
        {!cosmos && <span className="ci-time">{fmtTime(c.updated_at)}</span>}
      </button>
      {cosmos ? (
        <>
          <button className="ci-more" aria-label="Действия с диалогом" aria-expanded={menu} title="Действия" onClick={() => setMenu((v) => !v)}><Ic.Dots /></button>
          {menu && <div className="ci-menu" role="menu"><button role="menuitem" onClick={onDelete}><Ic.Trash />Удалить диалог</button></div>}
        </>
      ) : (
        <button className="ci-del" aria-label="Удалить диалог" title="Удалить диалог" onClick={onDelete}><Ic.Trash /></button>
      )}
    </div>
  );
}

export default function Chat() {
  const [view, setView] = useState<View>("chat");
  const cosmos = useCosmos();
  const [cid, setCid] = useState<number | null>(null);
  const [msgs, setMsgs] = useState<UiMsg[]>([]);
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [query, setQuery] = useState("");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [planetOk, setPlanetOk] = useState(true); // false — нет WebGL: показываем CSS-планету
  const [stream, setStream] = useState<string | null>(null); // null — нет генерации, "" — ждём первый фрагмент
  const [status, setStatus] = useState("");
  const [oll, setOll] = useState<OllamaStatus | null>(null);
  const [model, setModel] = useState("");
  const [provs, setProvs] = useState<ProviderInfo[]>([]);
  const [route, setRoute] = useState<RouterInfo | null>(null);
  const [showSetup, setShowSetup] = useState(false);

  // Мастер первого запуска: показываем один раз; тем, кто уже настроил модель, не мешаем.
  useEffect(() => {
    (async () => {
      try {
        if (await api.setupDone()) return;
        const cur = await api.settings();
        if (cur.model.trim()) { await api.setupSet(true); return; }
        setShowSetup(true);
      } catch { /* мастер не критичен */ }
    })();
    const open = () => setShowSetup(true);
    window.addEventListener("prism-setup", open);
    return () => window.removeEventListener("prism-setup", open);
  }, []);
  const [webMode, setWebMode] = useState<WebMode>("auto");
  const webOn = webMode === "on";
  const [confirmClear, setConfirmClear] = useState(false);
  const [copied, setCopied] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [appVer, setAppVer] = useState("");
  useEffect(() => { getVersion().then(setAppVer).catch(() => {}); }, []);
  const [build, setBuild] = useState<{ buildId: string; commit: string; exe: string } | null>(null);
  useEffect(() => { invoke<{ buildId: string; commit: string; exe: string }>("build_info").then(setBuild).catch(() => {}); }, []);
  const pics = useImages();
  const gate = useVisionGate();
  const voice = useVoice((text, auto) => { if (auto) void send(text); else { setInput((cur) => (cur ? `${cur} ${text}` : text)); inputRef.current?.focus(); } });
  const cidRef = useRef<number | null>(null);
  const busyRef = useRef(false);
  const extBusyRef = useRef(false);

  const ready = isRemote(model) || (oll?.state === "running" && oll.models.some((m) => m.name === model));
  const stateText = ready ? "Готова"
    : oll?.state === "not_installed" ? "Ollama не установлен"
    : oll?.state === "not_running" ? "Ollama не запущен"
    : oll ? "Модель не выбрана" : "Проверка…";

  const addError = (e: unknown, toSettings = false) =>
    setMsgs((m) => [...m, { key: `e${Date.now()}`, role: "error", content: String(e), toSettings }]);

  const refresh = useCallback(async () => {
    try {
      const l = await api.conversations();
      setConvs(l);
      return l;
    } catch (e) {
      addError(e);
      return [];
    }
  }, []);

  const [truncated, setTruncated] = useState(false);
  const [upd, setUpd] = useState<UpdateInfo | null>(null);
  useEffect(() => {
    const u = listen<UpdateInfo>("update-available", (e) => setUpd(e.payload));
    return () => { void u.then((f) => f()); };
  }, []);

  const open = useCallback(async (id: number, limit?: number) => {
    try {
      const [m, att] = await Promise.all([api.messages(id, limit), api.attachmentsFor(id).catch(() => [] as AttachmentMeta[])]);
      cidRef.current = id;
      setCid(id);
      setMsgs(m.map((x) => toUi(x, attImgs(att, x.id))));
      setTruncated(!limit && m.length >= 400);
      setView("chat");
    } catch (e) {
      addError(e);
    }
  }, []);

  const checkStatus = useCallback(async () => {
    try {
      const [s, st, pv] = await Promise.all([api.settings(), api.status(), api.providersList().catch(() => [] as ProviderInfo[])]);
      setModel(s.model);
      setOll(st);
      setProvs(pv);
    } catch {
      /* статус обновится при следующей проверке */
    }
  }, []);

  useEffect(() => {
    (async () => {
      const l = await refresh();
      if (l.length) await open(l[0].id);
      // Раздел, который просили открыть из компактной панели.
      const v = await invoke<string | null>("take_full_view").catch(() => null);
      if (v === "settings" || v === "history" || v === "info" || v === "stats") setView(v);
      else setTimeout(() => inputRef.current?.focus(), 150);
    })();
    api.webMode().then(setWebMode).catch(() => {});
    void checkStatus();
    // Статус обновляем реже и только когда окно видно (меньше нагрузки и обращений к Ollama).
    const t = setInterval(() => { if (document.visibilityState === "visible") void checkStatus(); }, 15000);
    const onProv = () => void checkStatus();
    const unRoute = listen<RouterInfo>("router-info", (e) => setRoute(e.payload));
    window.addEventListener("prism-providers", onProv);
    return () => { clearInterval(t); window.removeEventListener("prism-providers", onProv); void unRoute.then((f) => f()); };
  }, [refresh, open, checkStatus]);

  // Компактный чат в сфере написал сообщение: обновляем список и, если открыт тот же диалог (или пустой экран), подтягиваем его.
  useEffect(() => {
    const un = listen<{ conversation_id: number }>("history-changed", (e) => {
      void refresh();
      if (busyRef.current) return;
      const id = e.payload.conversation_id;
      if (cidRef.current === id || cidRef.current === null) void open(id);
    });
    // Пока ответ генерируется в сфере, второй запрос из этого окна не отправляем (один AI Engine, без дублей).
    const st = listen<string>("sphere-state", (e) => { extBusyRef.current = !busyRef.current && (e.payload === "thinking" || e.payload === "speaking"); });
    return () => { un.then((f) => f()); st.then((f) => f()); };
  }, [open, refresh]);

  // Планировщик закончил задачу: показываем результат в чате.
  useEffect(() => {
    const un = listen<{ conversation_id: number }>("task-done", (e) => {
      if (!busyRef.current && e.payload.conversation_id === cidRef.current) void open(e.payload.conversation_id);
      void refresh();
    });
    return () => { un.then((f) => f()); };
  }, [open, refresh]);

  useEffect(() => {
    // Быстрый вызов (Ctrl+Alt+Space, трей): курсор сразу в поле ввода.
    const unFocus = listen("focus-input", () => {
      setView("chat");
      setTimeout(() => inputRef.current?.focus(), 80);
    });
    const un = listen<string>("full-view", (e) => {
      const v = e.payload;
      if (v === "settings" || v === "history" || v === "chat" || v === "info") {
        setView(v);
        if (v === "history") void refresh();
      }
    });
    return () => {
      un.then((f) => f());
      unFocus.then((f) => f());
    };
  }, [refresh]);

  useEffect(() => {
    const st = listen<{ conversation_id: number; text: string }>("ai-status", (e) => {
      if (busyRef.current && e.payload.conversation_id === cidRef.current) setStatus(e.payload.text);
    });
    const un = listen<{ conversation_id: number; delta: string }>("ai-chunk", (e) => {
      if (busyRef.current && e.payload.conversation_id === cidRef.current) {
        setStatus("");
        setStream((s) => (s ?? "") + e.payload.delta);
      }
    });
    const focus = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (payload) inputRef.current?.focus();
    });
    return () => {
      un.then((f) => f());
      st.then((f) => f());
      focus.then((f) => f());
    };
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [msgs, stream, view]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [input, view]);

  const send = async (override?: unknown) => {
    const typed = (typeof override === "string" ? override : input).trim();
    const sending = pics.images;
    if ((!typed && !sending.length) || busy || extBusyRef.current) return;
    // «/агент <задача>» — запуск Desktop Agent (отдельный экран с планом, подтверждениями и историей)
    const m = /^\/(?:агент|agent)\s+([\s\S]{3,})$/i.exec(typed);
    if (m && !sending.length) {
      setInput("");
      try { await api.agentStart(m[1]); setView("agent"); } catch (e) { addError(e); }
      return;
    }
    const text = typed || (sending.length ? "Опиши это изображение и перепиши весь текст на нём." : "");
    // Vision: куда уйдёт изображение, решаем ДО отправки; облако — только с явным согласием.
    let imageMode: "ocr" | undefined; let consent: boolean | undefined;
    if (sending.length) {
      try {
        const plan = await api.visionPlan();
        if (plan.target !== "local") {
          const ch = await gate.ask(plan);
          if (ch === "cancel") return;
          if (ch === "models") { setView("models"); return; }
          if (ch === "ocr") imageMode = "ocr"; else consent = true;
        }
      } catch (e) { addError(e); return; }
    }
    stopSpeaking();
    busyRef.current = true;
    setBusy(true);
    setInput("");
    setStream("");
    const shown: ShownImage[] = sending.map((p) => ({ name: p.name, url: p.url, full: p.full }));
    const tmp: UiMsg = { key: `t${Date.now()}`, role: "user", content: text, imgs: shown.length ? shown : undefined };
    pics.clear();
    setMsgs((m) => [...m, tmp]);
    try {
      let id = cid;
      if (id === null) {
        id = (await api.create()).id;
        setCid(id);
      }
      cidRef.current = id;
      const out = await api.send(id, text, sending.length ? sending.map(toImageIn) : undefined, imageMode, consent);
      const att = sending.length ? await api.attachmentsFor(id).catch(() => [] as AttachmentMeta[]) : [];
      setMsgs((m) => [
        ...m.filter((x) => x.key !== tmp.key),
        toUi(out.user, sending.length ? (attImgs(att, out.user.id).length ? attImgs(att, out.user.id) : shown) : undefined),
        ...(out.assistant ? [toUi(out.assistant)] : []),
        ...(out.error
          ? [{ key: `e${Date.now()}`, role: "error" as const, content: out.error,
               toSettings: out.error_kind !== null && SETTINGS_KINDS.includes(out.error_kind) }]
          : []),
      ]);
      void refresh();
      if (out.assistant) void voice.onAnswer(out.assistant.content);
    } catch (e) {
      addError(e);
    } finally {
      busyRef.current = false;
      setStatus("");
      setStream(null);
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  const stop = () => api.stop().catch(() => {});

  const newDialog = () => {
    if (busy) return;
    cidRef.current = null;
    setCid(null);
    setMsgs([]);
    setView("chat");
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const removeConv = async (id: number) => {
    try {
      await api.remove(id);
      if (id === cid) {
        cidRef.current = null;
        setCid(null);
        setMsgs([]);
      }
      await refresh();
    } catch (e) {
      addError(e);
    }
  };

  const clearAll = async () => {
    if (!confirmClear) return setConfirmClear(true);
    try {
      await api.clear();
      setConfirmClear(false);
      cidRef.current = null;
      setCid(null);
      setMsgs([]);
      await refresh();
    } catch (e) {
      addError(e);
    }
  };

  const toggleWeb = async () => {
    try {
      setWebMode(await api.setWebMode(WEB_NEXT[webMode]));
    } catch (e) {
      addError(e);
    }
  };

  const switchModel = async (name: string) => {
    try {
      const cur = await api.settings();
      await api.saveSettings({ ...cur, model: name });
      setModel(name);
      api.warmup().catch(() => {});
      void checkStatus();
    } catch (e) {
      addError(e, true);
    }
  };

  const copyChat = async () => {
    const md = msgs
      .filter((m) => m.role !== "error")
      .map((m) => `**${m.role === "user" ? "Вы" : "PRISM"}:**\n${m.content}`)
      .join("\n\n");
    if (!md) return;
    try { await navigator.clipboard.writeText(md); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { /* буфер недоступен */ }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey) return;
      if (e.key.toLowerCase() === "n") { e.preventDefault(); newDialog(); }
      else if (e.key.toLowerCase() === "k") { e.preventDefault(); setView("chat"); document.querySelector<HTMLInputElement>(".search input")?.focus(); }
      else if (e.key === ",") { e.preventDefault(); setView("settings"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const wc = (action: string) => invoke("window_control", { action }).catch(() => {});
  const onSettingsSaved = useCallback(() => {
    void checkStatus();
  }, [checkStatus]);

  const q = query.trim().toLowerCase();
  const shownConvs = convs.filter((c) => !q || `${c.title} ${c.preview}`.toLowerCase().includes(q));
  const showHero = view === "chat" && msgs.length === 0 && stream === null;

  const clearBtn = convs.length > 0 && (
    <button className={`clear2${confirmClear ? " danger" : ""}`} onClick={clearAll}>
      <Ic.Trash />
      {confirmClear ? "Нажмите ещё раз: удалить всё" : "Очистить историю"}
    </button>
  );

  return (
    <div className="app">
      {showSetup && <Setup onClose={() => { setShowSetup(false); void checkStatus(); }} />}
      <aside className="side">
        <div className="side-top" data-tauri-drag-region>
          <img className="logo" src={cosmos ? "/cosmos-logo.png" : "/logo.png"} alt="" draggable={false} />
          <div className="brand">PRISM</div>
          <div className="brand-sub">AI • Локально</div>
        </div>
        <nav className="nav">
          {NAV.map((n) => (
            <button
              key={n.id}
              className={view === n.id ? "on" : ""}
              onClick={() => {
                setView(n.id);
                setConfirmClear(false);
                if (n.id === "history") void refresh();
              }}
            >
              {n.icon}
              {n.label}
            </button>
          ))}
        </nav>
        <div className="side-bottom">
          <div className="mcard">
            <div className="mcard-title"><Ic.Bolt /> Локальная модель</div>
            <div className={`mcard-state ${ready ? "ok" : "bad"}`}><i />{stateText}</div>
            <div className="mcard-model">{model || "модель не выбрана"}</div>
          </div>
          <div className="ver">PRISM v1.0</div>
        </div>
      </aside>

      {view === "chat" && (
        <section className="list">
          <label className="search">
            <Ic.Search />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Поиск по чатам…" />
          </label>
          <button className="newchat" onClick={newDialog}><Ic.Plus />Новый чат</button>
          <div className="ci-list">
            {shownConvs.length === 0 && <p className="muted">{convs.length === 0 ? "Диалогов пока нет." : "Ничего не найдено."}</p>}
            {shownConvs.map((c) => (
              <ConvItem key={c.id} c={c} active={c.id === cid} onOpen={() => open(c.id)} onDelete={() => removeConv(c.id)} cosmos={cosmos} />
            ))}
          </div>
          {clearBtn}
        </section>
      )}

      <main className={`main${showHero ? " is-hero" : ""}${view === "chat" ? " is-chat" : ""}`}>
        <header className="topbar" data-tauri-drag-region>
          <div className="titleblock" data-tauri-drag-region>
            <h1 data-tauri-drag-region>PRISM</h1>
            <div className="substatus" data-tauri-drag-region>
              <i className={ready ? "ok" : "bad"} />{cosmos ? <span className="sub-txt" title={stateText}>Локальная модель <em>▾</em></span> : <>Локальная модель • <span className={ready ? "ok" : "bad"}>{stateText}</span></>}
            </div>
          </div>
          <div className="tb-tools">
            {(() => {
              const pc = provs.find((p) => model.startsWith(`${REMOTE_PREFIX}${p.id}::`));
              const cloud = route ? route.cloud : !!pc && pc.base_url.startsWith("https://");
              return <span className={`pill ${cloud ? "cloud" : "local"}`} title={route?.reason ?? (cloud ? "Запросы уходят облачному провайдеру" : "Ответ считается на этом компьютере")}>{cloud ? "CLOUD" : "LOCAL"}</span>;
            })()}
            {((oll?.state === "running" && oll.models.length > 0) || provs.some((p) => p.enabled.length > 0)) && (
              <select className="model-quick" value={model} title="Быстрая смена модели" onChange={(e) => void switchModel(e.target.value)} disabled={busy}>
                {!(oll?.models.some((m) => m.name === model) || provs.some((p) => p.enabled.some((m) => `${REMOTE_PREFIX}${p.id}::${m}` === model))) && <option value={model}>{model ? model.replace(REMOTE_PREFIX, "").replace("::", " · ") : "модель не выбрана"}</option>}
                {oll?.state === "running" && oll.models.length > 0 && (
                  <optgroup label="Локально (Ollama)">
                    {oll.models.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
                  </optgroup>
                )}
                {provs.filter((p) => p.enabled.length > 0).map((p) => (
                  <optgroup key={p.id} label={`☁ ${p.name}`}>
                    {p.enabled.map((m) => <option key={m} value={`${REMOTE_PREFIX}${p.id}::${m}`}>{m}</option>)}
                  </optgroup>
                ))}
              </select>
            )}
            <button className="txt-btn" onClick={() => wc("close")} title="Закрыть окно: PRISM продолжит работать в виде сферы">В сферу</button>
            <button className="txt-btn" onClick={() => void copyChat()} disabled={msgs.length === 0} title="Скопировать диалог в Markdown">{copied ? "Скопировано" : "Копировать чат"}</button>
          </div>
          <div className="wc">
            <button onClick={() => wc("minimize")} aria-label="Свернуть"><Ic.Min /></button>
            <button onClick={() => wc("maximize")} aria-label="Развернуть"><Ic.Max /></button>
            <button className="close" onClick={() => wc("close")} aria-label="Закрыть"><Ic.Close /></button>
          </div>
        </header>

        <div className="content">
          {view === "stats" && <Suspense fallback={null}><Dashboard /></Suspense>}
          {view === "models" && <Suspense fallback={null}><Models /></Suspense>}
          {view === "pc" && <Suspense fallback={null}><PcPage /></Suspense>}
          {view === "router" && <Suspense fallback={null}><RouterPage /></Suspense>}
          {view === "multi" && <Suspense fallback={null}><MultiAI /></Suspense>}
          {view === "prompts" && <Suspense fallback={null}><Prompts onUse={(t) => { setView("chat"); setInput(t); setTimeout(() => inputRef.current?.focus(), 60); }} /></Suspense>}
          {view === "agent" && <Suspense fallback={null}><AgentPage /></Suspense>}
          {view === "settings" && <Suspense fallback={null}><Settings onBack={() => setView("chat")} onSaved={onSettingsSaved} /></Suspense>}

          {view === "info" && (
            <div className="info">
              <h2>PRISM {appVer ? `v${appVer}` : ""}</h2>
              <p>ИИ-ассистент для Windows. Локальные модели (Ollama, llama.cpp) работают на вашем компьютере без интернета. Облачные провайдеры необязательны: подключаются по вашим ключам и по умолчанию отключены (страница «Роутер»).</p>
              <ul>
                <li><b>Версия PRISM:</b> {appVer || "…"}</li>
                <li><b>Сборка:</b> {build?.buildId ?? "…"}{build && build.buildId !== __BUILD_INFO__.buildId ? ` — интерфейс из другой сборки: ${__BUILD_INFO__.buildId}` : ""}</li>
                <li><b>Коммит:</b> {build?.commit ?? "…"}</li>
                <li><b>Программа:</b> {build?.exe ?? "…"}</li>
                <li><b>Ollama:</b> {oll ? (oll.state === "running" ? `работает${oll.version ? `, версия ${oll.version}` : ""}` : oll.state === "not_running" ? "установлен, не запущен" : "не установлен") : "проверка…"}</li>
                <li><b>Модель:</b> {model || "не выбрана"}</li>
                <li><b>Данные:</b> история и настройки хранятся только на этом компьютере (SQLite).</li>
                <li><b>Поиск в интернете:</b> {webMode === "on" ? "включён (текст вопроса уходит в DuckDuckGo)" : webMode === "auto" ? "авто (только когда нужен свежий факт)" : "выключен"}</li>
                <li><b>Журнал:</b> %APPDATA%\app.prism.desktop\prism.log</li>
              </ul>
            </div>
          )}

          {view === "history" && (
            <div className="hist">
              <h2>История</h2>
              <div className="ci-list">
                {convs.length === 0 && <p className="muted">История пуста.</p>}
                {convs.map((c) => (
                  <ConvItem key={c.id} c={c} active={c.id === cid} onOpen={() => open(c.id)} onDelete={() => removeConv(c.id)} cosmos={cosmos} />
                ))}
              </div>
              {clearBtn}
            </div>
          )}

          {upd && (
            <div className="banner">
              Вышла новая версия PRISM {upd.latest}.
              <button className="txt-btn on" onClick={() => void openUrl(upd.asset ?? upd.url)}>Скачать</button>
              <button className="txt-btn" onClick={() => setUpd(null)}>Позже</button>
            </div>
          )}
          {view === "chat" && (
            <>
              {truncated && (
                <div className="banner">
                  Показаны последние 400 сообщений диалога (так он открывается быстро).
                  <button className="txt-btn" onClick={() => cidRef.current !== null && void open(cidRef.current, 20000)}>Показать всё</button>
                </div>
              )}
              {!ready && oll && (
                <div className="banner">
                  Локальная модель не готова: {stateText.toLowerCase()}.
                  <button className="txt-btn" onClick={() => setView("settings")}>Открыть настройки</button>
                </div>
              )}
              {showHero ? (
                <div className="hero">
                  {cosmos ? (
                    <div className="cosmo-spacer" aria-hidden="true" />
                  ) : planetOk ? (
                    <Planet3D busy={busy} onFail={() => setPlanetOk(false)} w={420} h={420} radius={0.245} ring={false} interactive={false} fps={24} />
                  ) : (
                    <div className="planet" aria-hidden="true">
                      <div className="ringwrap"><div className="ring back" /></div>
                      <div className="sph" />
                      <div className="ringwrap"><div className="ring front" /></div>
                    </div>
                  )}
                  <h2>Чем займёмся?</h2>
                  <p>PRISM готов помочь</p>
                  <div className="chips">
                    {CHIPS.map((c) => (
                      <button key={c.label} className="chip" onClick={() => { setInput(c.prefix); inputRef.current?.focus(); }}>
                        {c.icon}{c.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="msgs">
                  {msgs.map((m) => (
                    <div key={m.key} className={`msg ${m.role}`}>
                      {m.imgs && <MsgImages imgs={m.imgs} />}
                      {m.role === "assistant" ? <Markdown text={m.content} /> : <div className="plain">{m.content}</div>}
                      {m.toSettings && <div><button className="txt-btn" onClick={() => setView("settings")}>Открыть настройки</button></div>}
                    </div>
                  ))}
                  {stream === "" && <div className="msg assistant typing">{status || "PRISM думает…"}</div>}
                  {stream !== null && stream !== "" && <div className="msg assistant"><Markdown text={stream} /></div>}
                  <div ref={endRef} />
                </div>
              )}

              {cosmos && (
                <button className="cosmo-orb" onClick={() => wc("close")} title="Свернуть в сферу" aria-label="Свернуть в сферу">
                  <img src="/cosmos-sphere.png" alt="" draggable={false} />
                </button>
              )}
              <div className="dock">
                <div className="composer2">
                  <button
                    className={`attach${webMode === "on" ? " on" : ""}${webMode === "auto" ? " auto" : ""}`}
                    onClick={toggleWeb}
                    aria-pressed={webMode === "on"}
                    aria-label="Поиск в интернете"
                    title={`Поиск в интернете — ${WEB_LABEL[webMode]}`}
                  >
                    <Ic.Globe />
                  </button>
                  <AttachImageButton onFiles={pics.addFiles} />
                  <MicButton v={voice} />
                  <VoiceToggles v={voice} />
                  <div className="c2-field">
                  <textarea
                    ref={inputRef}
                    rows={1}
                    value={input}
                    placeholder="Написать сообщение…"
                    onChange={(e) => setInput(e.target.value)}
                    onPaste={(e) => { pics.onPaste(e); }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void send();
                      }
                    }}
                  />
                  {busy ? (
                    <button className="send2 stop" onClick={stop} aria-label="Остановить" title="Остановить"><Ic.Stop /></button>
                  ) : (
                    <button className="send2" onClick={() => void send()} disabled={!input.trim() && !pics.images.length} aria-label="Отправить" title="Отправить"><Ic.Send /></button>
                  )}
                  </div>
                </div>
                <ImageTray images={pics.images} error={pics.error} onRemove={pics.remove} onDismissError={() => pics.setError(null)}
                  onText={(t) => { setInput((cur) => (cur ? `${cur}\n${t}` : t)); inputRef.current?.focus(); }} />
                <VoiceStatus v={voice} />
                <TaskStrip />
                {gate.element}
                {webOn && <div className="webhint">Поиск в интернете включён: текст вопроса отправляется в DuckDuckGo, история чата — нет.</div>}
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
