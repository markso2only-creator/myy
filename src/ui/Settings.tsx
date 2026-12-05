import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, AiSettings, OllamaStatus, WebMode } from "./api";
import { THEMES, getThemeId, getHue, setTheme, getScale, setScale, getLite, setLite } from "./theme";
import Memory from "./Memory";

// Небольшие квантованные модели: подходят для 4 ГБ видеопамяти и 8 ГБ ОЗУ.
const G_FAST = "⚡ Самые быстрые (слабые ПК, мгновенный отклик)";
const G_BAL = "⚖ Баланс скорости и ума (для GTX 1050 Ti)";
const G_CODE = "💻 Для кода";
const G_THINK = "🧠 Рассуждающие (медленнее: думают перед ответом)";
const G_HEAVY = "⚠ Тяжёлые (на 4 ГБ видеопамяти уйдут на процессор, будут медленными)";
const RECOMMENDED = [
  { g: G_FAST, name: "qwen2.5:1.5b", note: "~1 ГБ, понимает русский, надёжный выбор" },
  { g: G_FAST, name: "qwen3:0.6b", note: "НОВАЯ · молниеносная, ~0,5 ГБ, русский приемлемый" },
  { g: G_FAST, name: "qwen3.5:0.8b", note: "Qwen 3.5, очень быстрая, ~0,5 ГБ" },
  { g: G_FAST, name: "qwen2.5:0.5b", note: "~0,4 ГБ, для совсем слабых ПК, отвечает проще" },
  { g: G_FAST, name: "gemma3:270m", note: "НОВАЯ · сверхлёгкая от Google, ~0,3 ГБ, простые ответы" },
  { g: G_FAST, name: "gemma3:1b", note: "лёгкая от Google, ~0,8 ГБ, русский средний" },
  { g: G_FAST, name: "granite4:350m", note: "НОВАЯ · очень быстрая от IBM, ~0,7 ГБ, английский лучше" },
  { g: G_FAST, name: "granite4:1b", note: "НОВАЯ · быстрая от IBM, ~1,5 ГБ, чёткие ответы" },
  { g: G_FAST, name: "smollm2:135m", note: "НОВАЯ · крошечная, ~0,3 ГБ, только простые фразы, английский" },
  { g: G_FAST, name: "smollm2:360m", note: "НОВАЯ · крошечная, ~0,7 ГБ, в основном английский" },
  { g: G_FAST, name: "tinyllama", note: "НОВАЯ · классика 1,1B, ~0,6 ГБ, английский" },
  { g: G_FAST, name: "llama3.2:1b", note: "~1,3 ГБ, для слабых ПК" },
  { g: G_FAST, name: "falcon3:1b", note: "НОВАЯ · от TII, ~1,8 ГБ, быстрая, английский" },
  { g: G_FAST, name: "granite3.1-moe:1b", note: "НОВАЯ · MoE: быстрая за счёт малого числа активных параметров, ~1,4 ГБ" },
  { g: G_BAL, name: "qwen3:1.7b", note: "быстрая, лучше рассуждает, ~1,4 ГБ, русский хорошо" },
  { g: G_BAL, name: "qwen3.5:2b", note: "Qwen 3.5, быстрая и умнее 0.8b, ~1,2 ГБ" },
  { g: G_BAL, name: "qwen2.5:3b", note: "умнее, ~1,9 ГБ, помещается в 4 ГБ" },
  { g: G_BAL, name: "llama3.2:3b", note: "универсальная, ~2 ГБ, английский лучше русского" },
  { g: G_BAL, name: "gemma2:2b", note: "компактная от Google, ~1,6 ГБ" },
  { g: G_BAL, name: "granite3.3:2b", note: "от IBM, ~1,5 ГБ, аккуратные короткие ответы" },
  { g: G_BAL, name: "stablelm2:1.6b", note: "НОВАЯ · многоязычная (в т.ч. европейские языки), ~1 ГБ" },
  { g: G_BAL, name: "falcon3:3b", note: "НОВАЯ · от TII, ~2 ГБ, сильнее falcon3:1b" },
  { g: G_BAL, name: "hermes3:3b", note: "НОВАЯ · хорошо следует инструкциям, ~2 ГБ" },
  { g: G_BAL, name: "phi4-mini", note: "сильна в логике и коде, ~2,5 ГБ, русский слабее" },
  { g: G_BAL, name: "phi3:mini", note: "НОВАЯ · 3,8B от Microsoft, ~2,2 ГБ, логика, английский" },
  { g: G_BAL, name: "qwen3:4b", note: "умная, ~2,5 ГБ, впритык к 4 ГБ, медленнее" },
  { g: G_BAL, name: "qwen3.5:4b", note: "Qwen 3.5, ~3,4 ГБ: впритык, может уходить на процессор" },
  { g: G_BAL, name: "gemma3:4b", note: "качественный русский, ~3,3 ГБ, может уходить на процессор" },
  { g: G_BAL, name: "nemotron-mini", note: "НОВАЯ · 4B от NVIDIA, ~2,7 ГБ, диалоги и роли" },
  { g: G_CODE, name: "qwen2.5-coder:1.5b", note: "НОВАЯ · быстрая, ~1 ГБ" },
  { g: G_CODE, name: "qwen2.5-coder:3b", note: "НОВАЯ · точнее, ~1,9 ГБ" },
  { g: G_CODE, name: "deepseek-coder:1.3b", note: "НОВАЯ · лёгкая, ~0,8 ГБ, автодополнение и скрипты" },
  { g: G_CODE, name: "codegemma:2b", note: "НОВАЯ · от Google, ~1,6 ГБ, дополнение кода" },
  { g: G_THINK, name: "deepseek-r1:1.5b", note: "~1,1 ГБ, показывает ход рассуждений, медленнее" },
  { g: G_THINK, name: "smollm2:1.7b", note: "лёгкая, ~1,8 ГБ, в основном английский" },
  { g: G_HEAVY, name: "qwen2.5:7b", note: "НОВАЯ · намного умнее, ~4,7 ГБ, нужно 8+ ГБ ОЗУ" },
  { g: G_HEAVY, name: "llama3.1:8b", note: "НОВАЯ · ~4,9 ГБ, сильная, медленная на вашем ПК" },
  { g: G_HEAVY, name: "mistral:7b", note: "НОВАЯ · ~4,1 ГБ, классика, русский средний" },
  { g: G_HEAVY, name: "qwen2.5-coder:7b", note: "НОВАЯ · ~4,7 ГБ, продвинутая модель для программирования; нужна дополнительная ОЗУ" },
  { g: G_HEAVY, name: "deepseek-r1:7b", note: "НОВАЯ · ~4,7 ГБ, рассуждения и сложные задачи; будет медленной на GTX 1050 Ti" },
];

const ROLES = [
  { name: "Помощник", text: "Ты PRISM — дружелюбный ИИ-помощник на рабочем столе Windows." },
  { name: "Программист", text: "Ты PRISM — опытный программист. Отвечай по делу, давай рабочий код с краткими пояснениями, указывай на возможные ошибки." },
  { name: "Переводчик", text: "Ты PRISM — переводчик. Переводи текст пользователя между русским и английским (если не указан другой язык), сохраняя смысл и тон. Выводи только перевод." },
  { name: "Редактор", text: "Ты PRISM — редактор текстов. Исправляй ошибки, улучшай стиль и ясность, сохраняя смысл. Кратко поясняй существенные правки." },
  { name: "Репетитор", text: "Ты PRISM — терпеливый репетитор. Объясняй простыми словами по шагам, приводи примеры, в конце задавай один проверочный вопрос." },
  { name: "Краткий", text: "Ты PRISM. Отвечай максимально коротко: 1–2 предложения, без вступлений." },
];

const fmtSize = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} ГБ` : `${Math.round(b / 1e6)} МБ`);

interface Props { onBack: () => void; onSaved: (ready: boolean) => void }
interface Pull { name: string; status: string; pct: number | null }

export default function Settings({ onBack, onSaved }: Props) {
  const [s, setS] = useState<AiSettings | null>(null);
  const [st, setSt] = useState<OllamaStatus | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pick, setPick] = useState(RECOMMENDED[0].name);
  const [themeId, setThemeId] = useState(getThemeId());
  const [hue, setHue] = useState(getHue());
  const [scale, setScaleS] = useState(getScale());
  const [lite, setLiteS] = useState(getLite());
  const [custom, setCustom] = useState("");
  const [pull, setPull] = useState<Pull | null>(null);
  const [auto, setAuto] = useState(false);
  const [web, setWeb] = useState<WebMode>("auto");
  const sRef = useRef<AiSettings | null>(null);
  sRef.current = s;

  const refresh = useCallback(async () => {
    try {
      setSt(await api.status());
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    }
  }, []);

  useEffect(() => {
    api.settings().then(setS).catch((e) => setMsg({ ok: false, text: String(e) }));
    api.autostart().then(setAuto).catch(() => {});
    api.webMode().then(setWeb).catch(() => {});
    void refresh();
    const t = setInterval(refresh, 4000);
    const un = listen<{ name: string; status: string; total: number; completed: number }>("pull-progress", (e) => {
      const p = e.payload;
      setPull({ name: p.name, status: p.status, pct: p.total > 0 ? Math.round((p.completed * 100) / p.total) : null });
    });
    return () => {
      clearInterval(t);
      un.then((f) => f());
    };
  }, [refresh]);

  // Если выбранной модели нет среди установленных — берём первую установленную.
  useEffect(() => {
    const cur = sRef.current;
    if (!st || !cur || st.state !== "running" || st.models.length === 0) return;
    if (!st.models.some((m) => m.name === cur.model)) {
      const next = { ...cur, model: st.models[0].name };
      setS(next);
      api.saveSettings(next).catch(() => {});
    }
  }, [st]);

  useEffect(() => {
    if (st && s) onSaved(st.state === "running" && st.models.some((m) => m.name === s.model));
  }, [st, s, onSaved]);

  if (!s) return <main className="panel-body"><p className="empty">{msg?.text ?? "Загрузка…"}</p></main>;

  const saveAll = async (next: AiSettings, note = "Сохранено") => {
    try {
      await api.saveSettings(next);
      setS(next);
      setMsg({ ok: true, text: note });
      api.warmup().catch(() => {}); // прогрев выбранной модели в фоне
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    }
  };

  const start = async () => {
    setMsg({ ok: true, text: "Запускаю Ollama…" });
    try {
      await api.startOllama();
      setTimeout(refresh, 2000);
      setTimeout(refresh, 5000);
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    }
  };

  const startPull = async () => {
    const name = custom.trim() || pick;
    setMsg(null);
    setPull({ name, status: "Подключение…", pct: null });
    try {
      await api.pull(name);
      setMsg({ ok: true, text: `Модель ${name} скачана` });
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    } finally {
      setPull(null);
      void refresh();
    }
  };

  const toggleAuto = async (on: boolean) => {
    try {
      setAuto(await api.setAutostart(on));
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    }
  };

  const toggleWeb = async (mode: WebMode) => {
    try {
      setWeb(await api.setWebMode(mode));
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    }
  };

  const running = st?.state === "running";
  const statusText =
    st === null ? "Проверяю Ollama…"
    : st.state === "running" ? `Ollama работает${st.version ? ` (v${st.version})` : ""}`
    : st.state === "not_running" ? "Ollama установлен, но не запущен"
    : "Ollama не установлен";

  return (
    <main className="panel-body settings">
      <div className="status">
        <span className={`dot ${running ? "on" : "off"}`} />
        <span>{statusText}</span>
      </div>

      {st?.state === "not_installed" && (
        <>
          <p className="hint">Ollama — бесплатная программа для запуска ИИ на вашем компьютере. Аккаунт и ключи не нужны, переписка остаётся у вас.</p>
          <div className="row">
            <button className="send" onClick={() => openUrl("https://ollama.com/download").catch(() => {})}>Скачать Ollama</button>
            <button className="txt-btn" onClick={refresh}>Проверить снова</button>
          </div>
        </>
      )}

      {st?.state === "not_running" && (
        <div className="row">
          <button className="send" onClick={start}>Запустить Ollama</button>
          <button className="txt-btn" onClick={refresh}>Проверить снова</button>
        </div>
      )}

      {st?.error && <p className="err">{st.error}</p>}

      {running && (
        <>
          <label>Модель
            {st!.models.length > 0 ? (
              <select value={s.model} onChange={(e) => saveAll({ ...s, model: e.target.value }, "Модель выбрана")}>
                {st!.models.map((m) => <option key={m.name} value={m.name}>{m.name} · {fmtSize(m.size)}</option>)}
              </select>
            ) : (
              <span className="hint">Установленных моделей нет. Скачайте одну ниже.</span>
            )}
          </label>

          <label>Скачать модель
            <select value={pick} onChange={(e) => setPick(e.target.value)} disabled={!!pull}>
              {[...new Set(RECOMMENDED.map((m) => m.g))].map((g) => (
                <optgroup key={g} label={g}>
                  {RECOMMENDED.filter((m) => m.g === g).map((m) => <option key={m.name} value={m.name}>{m.name} — {m.note}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <input
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
            placeholder="или своё имя модели, например phi3:mini"
            disabled={!!pull}
          />
          <p className="hint">Рассчитано на GTX 1050 Ti (4 ГБ) и 8 ГБ ОЗУ: берите модели до ~3–4 млрд параметров. Для максимальной скорости ответов берите qwen3:0.6b, granite4:1b или qwen2.5:1.5b (чем меньше модель, тем быстрее, но проще ответы). Ничего не скачивается без вашей команды.</p>
          {pull ? (
            <>
              <div className="progress"><div style={{ width: `${pull.pct ?? 5}%` }} /></div>
              <p className="hint">{pull.name}: {pull.status}{pull.pct !== null ? ` · ${pull.pct}%` : ""}</p>
              <div className="row"><button className="txt-btn" onClick={() => api.cancelPull().catch(() => {})}>Отменить</button></div>
            </>
          ) : (
            <div className="row"><button className="send" onClick={startPull}>Скачать</button></div>
          )}
        </>
      )}

      <div className="settings-block">
        <label>Тема оформления</label>
        <div className="theme-grid">
          {THEMES.map((t) => (
            <button key={t.id} type="button" className={`theme-btn${themeId === t.id ? " on" : ""}`}
              onClick={() => { setThemeId(t.id); setTheme(t.id, hue); }}>
              <span className="theme-dot" style={{ background: t.swatch }} />{t.name}
            </button>
          ))}
        </div>
        {themeId === "custom" && (
          <div className="hue-row">
            <input className="hue" type="range" min={0} max={359} value={hue}
              onChange={(e) => { const h = Number(e.target.value); setHue(h); setTheme("custom", h); }} />
          </div>
        )}
        <label>Размер текста в полном окне: {scale}%
          <input type="range" min={85} max={130} step={5} value={scale} onChange={(e) => { const v = Number(e.target.value); setScaleS(v); setScale(v); }} />
        </label>
        <label className="check">
          <input type="checkbox" checked={lite} onChange={(e) => { setLiteS(e.target.checked); setLite(e.target.checked); }} />
          Лёгкий режим: без анимаций и размытия (меньше нагрузка на слабый ПК)
        </label>
        <p className="hint">Тема и режим применяются сразу ко всем окнам: сфере, панели и чату.</p>
      </div>

      <label className="check">
        Поиск в интернете:&nbsp;
        <select value={web} onChange={(e) => toggleWeb(e.target.value as WebMode)}>
          <option value="auto">Авто (только когда нужно)</option>
          <option value="on">Всегда включён</option>
          <option value="off">Выключен</option>
        </select>
      </label>
      <p className="hint">В режиме «Авто» PRISM сам ищет только свежие факты (новости, погода, курсы, версии); приветствия и обычные вопросы остаются без интернета и отвечают быстрее. Когда поиск идёт: текст вашего вопроса отправляется в поисковую систему DuckDuckGo (запасной вариант — Wikipedia), найденные страницы загружаются напрямую. История чата и ответы не отправляются. Ответ формирует локальная модель по найденным материалам и указывает источники.</p>

      <label className="check">
        <input type="checkbox" checked={auto} onChange={(e) => toggleAuto(e.target.checked)} />
        Запускать вместе с Windows
      </label>

      <details>
        <summary className="hint">Память PRISM: что он помнит о вас</summary>
        <Memory />
      </details>

      <div className="settings-block">
        <label>Роль PRISM (быстрая смена системного промпта)</label>
        <div className="row">
          {ROLES.map((r) => (
            <button key={r.name} type="button" className={`txt-btn${s.system_prompt === r.text ? " on" : ""}`}
              onClick={() => setS({ ...s, system_prompt: r.text })}>{r.name}</button>
          ))}
        </div>
        <p className="hint">После выбора роли нажмите «Сохранить». Текст можно править ниже.</p>
      </div>
      <label>Системный промпт
        <textarea rows={4} value={s.system_prompt} onChange={(e) => setS({ ...s, system_prompt: e.target.value })} />
      </label>
      <details>
        <summary className="hint">Дополнительно</summary>
        <label>Адрес Ollama (только localhost)
          <input value={s.host} onChange={(e) => setS({ ...s, host: e.target.value })} />
        </label>
      </details>

      {msg && <p className={msg.ok ? "ok" : "err"}>{msg.text}</p>}
      <div className="row">
        <button className="send" onClick={() => saveAll(s)}>Сохранить</button>
        <button className="txt-btn" onClick={onBack}>К чату</button>
      </div>
    </main>
  );
}
