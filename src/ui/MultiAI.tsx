import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, OllamaStatus, ProviderInfo, REMOTE_PREFIX } from "./api";

interface Card { model: string; text: string; done: boolean; ms: number; chars: number; error: string | null; cancelled: boolean }

export default function MultiAI() {
  const [oll, setOll] = useState<OllamaStatus | null>(null);
  const [provs, setProvs] = useState<ProviderInfo[]>([]);
  const [prompt, setPrompt] = useState("");
  const [sel, setSel] = useState<string[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState("");
  const runRef = useRef(0);

  const load = useCallback(async () => {
    const [a, b] = await Promise.allSettled([api.status(), api.providersList()]);
    if (a.status === "fulfilled") setOll(a.value);
    if (b.status === "fulfilled") setProvs(b.value);
  }, []);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const u1 = listen<{ run: number; model: string; delta: string }>("multi-chunk", (e) => {
      if (e.payload.run !== runRef.current) return;
      setCards((cs) => cs.map((c) => (c.model === e.payload.model ? { ...c, text: c.text + e.payload.delta } : c)));
    });
    const u2 = listen<{ run: number; model: string; ms: number; chars: number; error: string | null; cancelled: boolean }>("multi-done", (e) => {
      if (e.payload.run !== runRef.current) return;
      const p = e.payload;
      setCards((cs) => {
        const has = cs.some((c) => c.model === p.model);
        const patch = { done: true, ms: p.ms, chars: p.chars, error: p.error, cancelled: p.cancelled };
        return has ? cs.map((c) => (c.model === p.model ? { ...c, ...patch } : c)) : [...cs, { model: p.model, text: "", ...patch }];
      });
    });
    return () => { void u1.then((f) => f()); void u2.then((f) => f()); };
  }, []);

  // Идентификатор → отображаемое имя (совпадает с тем, что присылает backend).
  const shown = (id: string) => {
    if (!id.startsWith(REMOTE_PREFIX)) return id;
    const [pid, ...m] = id.slice(REMOTE_PREFIX.length).split("::");
    return `${m.join("::")} (${pid})`;
  };
  const options = [
    ...(oll?.models ?? []).map((m) => ({ id: m.name, label: `LOCAL · ${m.name}` })),
    ...provs.flatMap((p) => p.enabled.map((m) => ({ id: `${REMOTE_PREFIX}${p.id}::${m}`, label: `${p.base_url.startsWith("https://") ? "CLOUD" : "LOCAL"} · ${m} (${p.name})` }))),
  ];

  const toggle = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : s.length >= 4 ? s : [...s, id]));

  const start = async () => {
    if (!prompt.trim() || sel.length === 0 || running) return;
    const run = Date.now();
    runRef.current = run;
    setErr(""); setRunning(true);
    setCards(sel.map((id) => ({ model: shown(id), text: "", done: false, ms: 0, chars: 0, error: null, cancelled: false })));
    try { await api.multiAsk(prompt, sel, run); } catch (e) { setErr(String(e)); }
    finally { setRunning(false); }
  };

  return (
    <div className="mm">
      <div className="dash-head"><h2>Multi-AI</h2></div>
      <p className="hint">Один запрос — до четырёх моделей. Локальные модели отвечают по очереди (чтобы не перегружать видеопамять), облачные одновременно. Диалог в историю не сохраняется.</p>
      {err && <p className="hint">{err}</p>}
      <div className="dash-panel">
        <textarea rows={3} placeholder="Ваш вопрос ко всем выбранным моделям" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        <div className="dash-k">Модели ({sel.length}/4)</div>
        <div className="prov-list">
          {options.length === 0 && <p className="hint">Нет доступных моделей: запустите Ollama или добавьте провайдера.</p>}
          {options.map((o) => (
            <label className="check" key={o.id}>
              <input type="checkbox" checked={sel.includes(o.id)} onChange={() => toggle(o.id)} />{o.label}
            </label>
          ))}
        </div>
        <div className="row">
          <button className="txt-btn on" disabled={running || !prompt.trim() || sel.length === 0} onClick={() => void start()}>Спросить</button>
          {running && <button className="txt-btn" onClick={() => void api.multiStop()}>Остановить</button>}
        </div>
      </div>
      <div className="multi-grid">
        {cards.map((c) => (
          <div className="dash-panel multi-card" key={c.model}>
            <div className="row"><b>{c.model}</b>
              {!c.done && <span className="badge">отвечает…</span>}
              {c.done && !c.error && <span className="badge">{(c.ms / 1000).toFixed(1)} с · {c.ms > 0 ? Math.round((c.chars / c.ms) * 1000) : 0} симв/с{c.cancelled ? " · остановлено" : ""}</span>}
            </div>
            {c.error ? <p className="hint">Ошибка: {c.error}</p> : <div className="multi-text">{c.text || "…"}</div>}
            {c.text && <button className="txt-btn" onClick={() => void navigator.clipboard?.writeText(c.text)}>Копировать</button>}
          </div>
        ))}
      </div>
    </div>
  );
}
