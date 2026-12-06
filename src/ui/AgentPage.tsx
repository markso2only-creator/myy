import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, AgentRun, AgentRunRec, AgentSettings, AgentLogItem } from "./api";

const EXAMPLES = [
  "Покажи, какие файлы лежат на рабочем столе, и сохрани список в файл список.txt",
  "Найди в Загрузках файлы со словом «счёт» и перечисли их",
  "Создай папку «Отчёты» в Документах и заметку заметка.md с планом на неделю",
  "Открой блокнот и калькулятор",
];
const STATUS: Record<string, string> = { idle: "Готов", planning: "Составляю план…", running: "Выполняю", waiting: "Жду вашего решения", done: "Завершено", stopped: "Остановлено", error: "Ошибка" };
const RISK: Record<string, string> = { safe: "чтение", modify: "изменение", danger: "ОПАСНО" };
const EMPTY: AgentRun = { run_id: 0, goal: "", status: "idle", model: "", plan: [], log: [], pending: null, summary: "", queue: [] };
const fmt = (sec: number) => new Date(sec * 1000).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

function LogRow({ it }: { it: AgentLogItem }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`ag-row ag-${it.status}`}>
      <div className="ag-line" onClick={() => it.result && setOpen(!open)} style={{ cursor: it.result ? "pointer" : "default" }}>
        <span className="ag-n">{it.n}</span>
        <span className={`ag-risk ag-risk-${it.risk}`}>{RISK[it.risk] ?? it.risk}</span>
        <span className="ag-sum">{it.summary}</span>
        <span className="ag-st">{it.status}</span>
      </div>
      {open && <pre className="ag-res">{it.result}</pre>}
    </div>
  );
}

export default function AgentPage() {
  const [run, setRun] = useState<AgentRun>(EMPTY);
  const [goal, setGoal] = useState("");
  const [err, setErr] = useState("");
  const [hist, setHist] = useState<AgentRunRec[] | null>(null);
  const [cfg, setCfg] = useState<AgentSettings | null>(null);
  const [extra, setExtra] = useState("");
  const [msg, setMsg] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    void api.agentState().then(setRun).catch(() => {});
    const u = listen<AgentRun>("agent-update", (e) => setRun(e.payload));
    return () => { void u.then((f) => f()); };
  }, []);
  const loadCfg = useCallback(async () => { try { const c = await api.agentSettingsGet(); setCfg(c); setExtra(c.extra.join("\n")); } catch (e) { setErr(String(e)); } }, []);
  useEffect(() => { void loadCfg(); }, [loadCfg]);
  const loadHist = useCallback(async () => { try { setHist(await api.agentHistory(30)); } catch (e) { setErr(String(e)); } }, []);

  const active = ["planning", "running", "waiting"].includes(run.status);
  const start = async () => {
    setErr("");
    try { await api.agentStart(goal); setGoal(""); } catch (e) { setErr(String(e)); }
  };
  const decide = async (approve: boolean) => { if (run.pending) { try { await api.agentConfirm(run.pending.id, approve); } catch (e) { setErr(String(e)); } } };
  const saveCfg = async (auto: boolean) => {
    try { await api.agentSettingsSet(extra.split("\n").map((x) => x.trim()).filter(Boolean), auto); setMsg("Сохранено."); await loadCfg(); } catch (e) { setMsg(String(e)); }
  };

  return (
    <div className="agent-page">
      <h2>Агент рабочего стола</h2>
      <p className="hint">Опишите задачу — агент сам составит план и по шагам выполнит её на этом компьютере. Каждое действие видно ниже. Изменения подтверждаются вами; удаление (в Корзину), перезапись, команды и закрытие окон — подтверждаются всегда. Работает только в разрешённых папках.</p>

      <div className="dash-panel">
        <textarea rows={3} value={goal} placeholder="Например: найди на рабочем столе все файлы .pdf и сохрани их список в pdf.txt" onChange={(e) => setGoal(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void start(); } }} />
        <div className="row">
          <button className="send" disabled={goal.trim().length < 3} onClick={() => void start()}>{active ? "Добавить в очередь" : "Запустить"}</button>
          {(active || run.queue.length > 0) && <button className="txt-btn ag-stop" onClick={() => void api.agentStop()}>■ Остановить агента</button>}
          <span className="hint">Ctrl+Enter — запуск</span>
        </div>
        {!active && !run.goal && <div className="row">{EXAMPLES.map((x) => <button key={x} className="txt-btn" onClick={() => setGoal(x)}>{x}</button>)}</div>}
        {err && <p className="err">{err}</p>}
      </div>

      {run.goal && (
        <div className="dash-panel">
          <div className="dash-k">Задача · {STATUS[run.status] ?? run.status}{run.model ? ` · модель ${run.model}` : ""}</div>
          <p><b>{run.goal}</b></p>
          {run.plan.length > 0 && (
            <ol className="ag-plan">
              {run.plan.map((p, i) => <li key={i} className={`ag-p-${p.status}`}><span className="ag-mark">{p.status === "done" ? "✓" : p.status === "active" ? "●" : "○"}</span> {p.text}</li>)}
            </ol>
          )}
          {run.pending && (
            <div className={`ag-confirm ag-risk-box-${run.pending.risk}`} role="alertdialog" aria-label="Подтверждение действия">
              <b>{run.pending.risk === "danger" ? "⚠ Требуется подтверждение (опасное действие)" : "Требуется подтверждение"}</b>
              <p>{run.pending.summary}</p>
              {run.pending.details && <pre className="ag-res">{run.pending.details}</pre>}
              <div className="row">
                <button className="send" onClick={() => void decide(true)}>Разрешить</button>
                <button className="txt-btn" onClick={() => void decide(false)}>Отклонить</button>
                <button className="txt-btn ag-stop" onClick={() => void api.agentStop()}>■ Остановить</button>
              </div>
            </div>
          )}
          {run.log.length > 0 && <div className="ag-log">{run.log.map((it) => <LogRow key={it.n} it={it} />)}</div>}
          {run.summary && <div className={`ag-summary ag-s-${run.status}`}><b>{run.status === "done" ? "Итог" : STATUS[run.status]}:</b> {run.summary}</div>}
          {run.queue.length > 0 && <div className="hint">В очереди ({run.queue.length}): {run.queue.map((q) => `«${q.slice(0, 50)}»`).join(", ")}</div>}
        </div>
      )}

      <details onToggle={(e) => { if ((e.target as HTMLDetailsElement).open) void loadHist(); }}>
        <summary className="hint">История действий агента</summary>
        {hist === null ? <p className="hint">Загрузка…</p> : hist.length === 0 ? <p className="hint">Пока пусто.</p> : (
          <div>
            {hist.map((r) => (
              <details key={r.id} className="ag-hrun">
                <summary>{fmt(r.started_at)} · {STATUS[r.status] ?? r.status} · {r.goal.slice(0, 80)}</summary>
                {r.summary && <p className="hint">{r.summary}</p>}
                {r.actions.map((a, i) => <LogRow key={i} it={{ n: a.n, tool: a.tool, summary: a.summary, risk: a.risk as AgentLogItem["risk"], status: a.status, result: a.result }} />)}
              </details>
            ))}
            <div className="row">
              {confirmClear
                ? <><button className="txt-btn" onClick={() => { setConfirmClear(false); void api.agentClearHistory().then(loadHist); }}>Точно очистить</button><button className="txt-btn" onClick={() => setConfirmClear(false)}>Нет</button></>
                : <button className="txt-btn" onClick={() => setConfirmClear(true)}>Очистить историю</button>}
            </div>
          </div>
        )}
      </details>

      <details>
        <summary className="hint">Разрешённые папки и автоматизация</summary>
        {cfg && (
          <div className="settings-block">
            <p className="hint">Агент видит и меняет файлы только здесь: {cfg.defaults.join("; ")}. Рабочая папка для относительных путей: {cfg.workspace}. Системные папки Windows недоступны.</p>
            <label>Дополнительные папки (по одной на строке, полный путь)
              <textarea rows={3} value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="D:\Проекты" />
            </label>
            <label className="check"><input type="checkbox" checked={cfg.auto_modify} onChange={(e) => void saveCfg(e.target.checked)} />Выполнять безопасные изменения (создание файлов и папок, запуск встроенных приложений) без вопросов. Удаление, перезапись, команды и закрытие окон — всегда с подтверждением.</label>
            <div className="row"><button className="txt-btn on" onClick={() => void saveCfg(cfg.auto_modify)}>Сохранить папки</button></div>
            {msg && <p className="hint">{msg}</p>}
          </div>
        )}
      </details>
    </div>
  );
}
