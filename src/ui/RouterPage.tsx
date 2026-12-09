import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, ModelCaps, OllamaStatus, ProviderInfo, RouterCfg, RouterInfo, RoutePreview, REMOTE_PREFIX, isRemote } from "./api";
import { capLabels, slotWarning } from "./routerCheck";

const MODES: { id: RouterCfg["mode"]; name: string; text: string }[] = [
  { id: "manual", name: "Manual", text: "Всегда отвечает выбранная вами модель." },
  { id: "auto", name: "Auto", text: "Модель подбирается под запрос: короткий, про код или сложный." },
  { id: "offline", name: "Offline", text: "Только этот компьютер: облако, веб-поиск, загрузки и проверка обновлений отключены." },
  { id: "online", name: "Online", text: "Запросы идут облачной моделью (нужно разрешение ниже)." },
];

const EMPTY: RouterCfg = { mode: "manual", fast: "", code: "", smart: "", online: "", fallback: "", cloud_allowed: false, cloud_memory: false };

export default function RouterPage() {
  const [cfg, setCfg] = useState<RouterCfg>(EMPTY);
  const [oll, setOll] = useState<OllamaStatus | null>(null);
  const [provs, setProvs] = useState<ProviderInfo[]>([]);
  const [model, setModel] = useState("");
  const [last, setLast] = useState<RouterInfo | null>(null);
  const [err, setErr] = useState("");
  const [caps, setCaps] = useState<Record<string, ModelCaps>>({});
  const [probe, setProbe] = useState("");
  const [prev, setPrev] = useState<RoutePreview | null>(null);

  const load = useCallback(async () => {
    const [a, b, c, d, e] = await Promise.allSettled([api.routerGet(), api.status(), api.providersList(), api.settings(), api.routerLast()]);
    if (a.status === "fulfilled") setCfg(a.value);
    if (b.status === "fulfilled") setOll(b.value);
    if (c.status === "fulfilled") setProvs(c.value);
    if (d.status === "fulfilled") setModel(d.value.model);
    if (e.status === "fulfilled") setLast(e.value);
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const u = listen<RouterInfo>("router-info", (e) => setLast(e.payload));
    return () => { void u.then((f) => f()); };
  }, []);

  const isCloudModel = (m: string) => {
    if (!isRemote(m)) return false;
    const id = m.slice(REMOTE_PREFIX.length).split("::")[0];
    const p = provs.find((x) => x.id === id);
    return !!p && p.base_url.startsWith("https://");
  };
  const options = [
    ...(oll?.models ?? []).map((m) => ({ id: m.name, label: `LOCAL · ${m.name}` })),
    ...provs.flatMap((p) => p.enabled.map((m) => {
      const id = `${REMOTE_PREFIX}${p.id}::${m}`;
      return { id, label: `${isCloudModel(id) ? "CLOUD" : "LOCAL"} · ${m} (${p.name})` };
    })),
  ];

  // Возможности выбранных в слотах моделей (Ollama сообщает точно, иначе оценка по названию).
  useEffect(() => {
    for (const m of [cfg.fast, cfg.code, cfg.smart, cfg.online, cfg.fallback]) {
      if (m && !caps[m]) api.modelCaps(m).then((c) => setCaps((o) => ({ ...o, [m]: c }))).catch(() => {});
    }
  }, [cfg.fast, cfg.code, cfg.smart, cfg.online, cfg.fallback, caps]);

  const check = async () => {
    setErr("");
    try { setPrev(await api.routerPreview(probe, false, false)); } catch (e) { setErr(String(e)); }
  };

  const update = async (patch: Partial<RouterCfg>) => {
    const next = { ...cfg, ...patch };
    setCfg(next); setErr("");
    try { await api.routerSave(next); } catch (e) { setErr(String(e)); }
  };

  const Select = ({ label, field, hint }: { label: string; field: "fast" | "code" | "smart" | "online" | "fallback"; hint?: string }) => (
    <label>{label}
      <select value={cfg[field]} onChange={(e) => void update({ [field]: e.target.value } as Partial<RouterCfg>)}>
        <option value="">{field === "fallback" ? "— без резервной —" : "— как выбрана основная —"}</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
      {hint && <span className="hint">{hint}</span>}
      {cfg[field] && caps[cfg[field]] && (
        <span className="hint">
          {capLabels(caps[cfg[field]]).join(" · ")}{caps[cfg[field]].source === "name" ? " (по названию)" : ""}
        </span>
      )}
      {cfg[field] && (() => {
        const w = slotWarning(cfg[field], { installed: new Set((oll?.models ?? []).map((m) => m.name)), isCloud: isCloudModel(cfg[field]), mode: cfg.mode, chat: caps[cfg[field]]?.chat });
        return w ? <span className="hint warn">⚠ {w}</span> : null;
      })()}
    </label>
  );

  const curCloud = last ? last.cloud : isCloudModel(model);
  const curModel = last ? last.model : model ? model.replace(REMOTE_PREFIX, "").replace("::", " · ") : "не выбрана";

  return (
    <div className="mm settings">
      <div className="dash-head"><h2>Роутер моделей</h2></div>
      {err && <p className="hint">{err}</p>}

      <div className="dash-panel">
        <div className="dash-k">Сейчас отвечает</div>
        <div className="row">
          <span className={`pill ${curCloud ? "cloud" : "local"}`}>{curCloud ? "CLOUD" : "LOCAL"}</span>
          <b>{curModel}</b>
        </div>
        <p className="hint">{last?.reason ?? "Причина смены модели появится здесь, когда роутер переключит её автоматически."}</p>
      </div>

      <div className="dash-panel">
        <div className="dash-k">Режим</div>
        <div className="mode-grid">
          {MODES.map((m) => (
            <button key={m.id} className={`mode-btn${cfg.mode === m.id ? " on" : ""}`} onClick={() => void update({ mode: m.id })}>
              <b>{m.name}</b><span>{m.text}</span>
            </button>
          ))}
        </div>
      </div>

      {(cfg.mode === "auto" || cfg.mode === "offline") && (
        <div className="dash-panel">
          <div className="dash-k">Модели по типу запроса</div>
          <Select label="Быстрая (приветствия и короткие вопросы)" field="fast" />
          <Select label="Для кода" field="code" />
          <Select label="Сильная (длинные и сложные задачи, исследования)" field="smart" hint={cfg.mode === "offline" ? "В режиме Offline облачные модели в слотах игнорируются." : undefined} />
        </div>
      )}
      {cfg.mode === "online" && (
        <div className="dash-panel">
          <div className="dash-k">Онлайн-модель</div>
          <Select label="Облачная модель для всех запросов" field="online" hint="Облачные провайдеры добавляются в Настройки → Облачные провайдеры." />
        </div>
      )}

      <div className="dash-panel">
        <div className="dash-k">Резервная модель</div>
        <Select label="Если основная недоступна, ответит эта модель" field="fallback" hint="Включается, только если основная не дала ни слова ответа (Ollama не запущен, ошибка ключа, нет сети)." />
      </div>

      <div className="dash-panel">
        <div className="dash-k">Проверить маршрут</div>
        <label>Пример запроса
          <input value={probe} onChange={(e) => setProbe(e.target.value)} placeholder="Например: напиши функцию на Python" />
        </label>
        <button className="btn" onClick={() => void check()} disabled={!probe.trim()}>Проверить</button>
        {prev && (
          <p className="hint">
            {prev.error ? `Ошибка: ${prev.error}` : `Тип: ${prev.kind} → ${prev.model} (${prev.cloud ? "облако" : "локально"})${prev.reason ? ` — ${prev.reason}` : ""}${prev.fallback ? `; резерв: ${prev.fallback}` : ""}`}
          </p>
        )}
        <p className="hint">Запрос никуда не отправляется: показывается только выбор модели по текущим настройкам.</p>
      </div>

      <div className="dash-panel">
        <div className="dash-k">Приватность</div>
        <label className="check">
          <input type="checkbox" checked={cfg.cloud_allowed} onChange={(e) => void update({ cloud_allowed: e.target.checked })} />
          Разрешить облачные запросы (текст сообщений уходит выбранному провайдеру)
        </label>
        <label className="check">
          <input type="checkbox" checked={cfg.cloud_memory} disabled={!cfg.cloud_allowed} onChange={(e) => void update({ cloud_memory: e.target.checked })} />
          Отправлять облаку воспоминания PRISM и фрагменты старых чатов
        </label>
        <p className="hint">Выключено по умолчанию: без разрешения облачные модели не вызываются, а локальные работают без интернета. Серверы llama.cpp и LM Studio на этом компьютере считаются локальными. Веб-поиск, если включён, всегда обращается в интернет.</p>
      </div>
    </div>
  );
}
