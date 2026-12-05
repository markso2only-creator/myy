import { useCallback, useEffect, useState } from "react";
import { api, StatsSummary } from "./api";

const RANGES = [7, 30, 90];

const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} с` : `${ms} мс`);
const fmtNum = (n: number) => n.toLocaleString("ru-RU");
function fmtUptime(sec: number) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h} ч ${m} мин` : m > 0 ? `${m} мин` : `${sec} с`;
}
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Данные грузятся один раз при открытии и по кнопке «Обновить»: постоянного опроса нет.
export default function Dashboard() {
  const [days, setDays] = useState(7);
  const [data, setData] = useState<StatsSummary | null>(null);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState(false);

  const load = useCallback(async () => {
    try { setData(await api.statsSummary(days)); setErr(""); }
    catch (e) { setErr(String(e)); }
  }, [days]);
  useEffect(() => { void load(); }, [load]);

  // Заполняем пропущенные дни нулями, чтобы столбцы шли подряд.
  const series = (() => {
    if (!data) return [];
    const by = new Map(data.days.map((d) => [d.day, d.requests]));
    const n = Math.min(days, 30);
    const out: { day: string; label: string; v: number }[] = [];
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      out.push({ day: dayKey(d), label: `${d.getDate()}.${String(d.getMonth() + 1).padStart(2, "0")}`, v: by.get(dayKey(d)) ?? 0 });
    }
    return out;
  })();
  const max = Math.max(1, ...series.map((x) => x.v));

  const cards = data ? [
    { k: "Запросов", v: fmtNum(data.requests), sub: `за ${days} дн.` },
    { k: "Среднее время ответа", v: data.requests ? fmtMs(data.avg_ms) : "—", sub: "от запроса до конца" },
    { k: "Скорость генерации", v: data.avg_tps ? `${data.avg_tps.toFixed(1)} ток/с` : "—", sub: "по данным Ollama" },
    { k: "Токены", v: fmtNum(data.prompt_tokens + data.gen_tokens), sub: `${fmtNum(data.prompt_tokens)} вход · ${fmtNum(data.gen_tokens)} ответ` },
    { k: "Работает", v: fmtUptime(data.uptime_secs), sub: "с запуска PRISM" },
    { k: "Диалоги", v: fmtNum(data.conversations), sub: `${fmtNum(data.messages)} сообщений всего` },
  ] : [];

  return (
    <div className="dash">
      <div className="dash-head">
        <h2>Статистика</h2>
        <div className="dash-tools">
          {RANGES.map((r) => (
            <button key={r} className={`txt-btn${days === r ? " on" : ""}`} onClick={() => setDays(r)}>{r} дн.</button>
          ))}
          <button className="txt-btn" onClick={() => void load()}>Обновить</button>
        </div>
      </div>
      {err && <p className="hint">Не удалось загрузить: {err}</p>}
      {data && data.requests === 0 && <p className="hint">Пока нет данных: статистика копится с первого ответа модели после этого обновления.</p>}
      <div className="dash-cards">
        {cards.map((c) => (
          <div className="dash-card" key={c.k}>
            <div className="dash-k">{c.k}</div>
            <div className="dash-v">{c.v}</div>
            <div className="dash-sub">{c.sub}</div>
          </div>
        ))}
      </div>

      <div className="dash-panel">
        <div className="dash-k">Активность по дням</div>
        <div className="dash-bars">
          {series.map((x, i) => (
            <div className="dash-col" key={x.day} title={`${x.label}: ${x.v}`}>
              <div className="dash-bar" style={{ height: `${Math.max(3, (x.v / max) * 100)}%`, opacity: x.v ? 1 : 0.25, animationDelay: `${i * 12}ms` }} />
              {(series.length <= 10 || i % 5 === 0) && <span>{x.label}</span>}
            </div>
          ))}
        </div>
      </div>

      <div className="dash-panel">
        <div className="dash-k">Использованные модели</div>
        {data && data.models.length > 0 ? (
          <table className="dash-table">
            <thead><tr><th>Модель</th><th>Запросов</th><th>Среднее время</th><th>Токенов ответа</th></tr></thead>
            <tbody>
              {data.models.map((m) => (
                <tr key={m.model}><td>{m.model}</td><td>{fmtNum(m.requests)}</td><td>{fmtMs(m.avg_ms)}</td><td>{fmtNum(m.gen_tokens)}</td></tr>
              ))}
            </tbody>
          </table>
        ) : <p className="hint">Нет данных.</p>}
      </div>

      <div className="dash-foot">
        {confirm ? (
          <>
            <span className="hint">Удалить всю статистику? История чатов не пострадает.</span>
            <button className="txt-btn" onClick={async () => { await api.statsClear().catch(() => {}); setConfirm(false); void load(); }}>Да, удалить</button>
            <button className="txt-btn" onClick={() => setConfirm(false)}>Отмена</button>
          </>
        ) : <button className="txt-btn" onClick={() => setConfirm(true)}>Сбросить статистику</button>}
      </div>
    </div>
  );
}
