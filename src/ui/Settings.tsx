import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, AiSettings, OllamaStatus, WebMode, isRemote, ModelStorageInfo } from "./api";
import { THEMES, getThemeId, getHue, setTheme, getScale, setScale, getLite, setLite, getFontAnton, setFontAnton, getAppleLook, setAppleLook } from "./theme";
import SettingsBackup from "./SettingsBackup";
import ThemeGenerator from "./ThemeGenerator";
import WidgetSettings from "./WidgetSettings";
import Memory from "./Memory";
import Providers from "./Providers";
import { VoiceSettingsPanel } from "./VoiceUi";
import { VisionSettingsPanel } from "./VisionUi";
import { UpdatePanel } from "./UpdateUi";
import { RECOMMENDED } from "./catalog";

// Небольшие квантованные модели: подходят для 4 ГБ видеопамяти и 8 ГБ ОЗУ.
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
  const [anton, setAnton] = useState(getFontAnton());
  const [appleLook, setAppleLookS] = useState(getAppleLook());
  const [custom, setCustom] = useState("");
  const [pull, setPull] = useState<Pull | null>(null);
  const [auto, setAuto] = useState(false);
  const [sphereOn, setSphereOn] = useState(true);
  const [web, setWeb] = useState<WebMode>("auto");
  const [storage, setStorage] = useState<ModelStorageInfo | null>(null);
  const [storagePath, setStoragePath] = useState("");
  const [storageBusy, setStorageBusy] = useState(false);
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
    api.modelStorageGet().then((v) => { setStorage(v); setStoragePath(v.path); }).catch((e) => setMsg({ ok: false, text: String(e) }));
    api.autostart().then(setAuto).catch(() => {});
    api.sphereVisible().then(setSphereOn).catch(() => {});
    api.webMode().then(setWeb).catch(() => {});
    void refresh();
    // Статус Ollama обновляем раз в 6 секунд и только пока окно видно.
    const t = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 6000);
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
    if (isRemote(cur.model)) return; // облачную модель не подменяем локальной
    if (!st.models.some((m) => m.name === cur.model)) {
      const next = { ...cur, model: st.models[0].name };
      setS(next);
      api.saveSettings(next).catch(() => {});
    }
  }, [st]);

  useEffect(() => {
    if (st && s) onSaved(isRemote(s.model) || (st.state === "running" && st.models.some((m) => m.name === s.model)));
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

  const chooseStorage = async () => {
    try { const p = await api.modelStoragePick(); setStoragePath(p); }
    catch (e) { if (!String(e).toLowerCase().includes("отмен")) setMsg({ ok: false, text: String(e) }); }
  };

  const saveStorage = async () => {
    setStorageBusy(true);
    try {
      const next = await api.modelStorageSet(storagePath);
      setStorage(next); setStoragePath(next.path);
      setMsg({ ok: true, text: "Папка хранения изменена. GGUF и Whisper используют её сразу. Для Ollama закройте её в системном трее и запустите через PRISM." });
    } catch (e) { setMsg({ ok: false, text: String(e) }); }
    finally { setStorageBusy(false); }
  };

  const toggleSphere = async (on: boolean) => {
    setSphereOn(on);
    try {
      await api.setSphereVisible(on);
    } catch (e) {
      setSphereOn(!on);
      setMsg({ ok: false, text: String(e) });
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
          <div className="row"><button type="button" className="txt-btn" onClick={refresh}>Обновить статус Ollama</button></div>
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
          <p className="hint">Чем меньше модель, тем быстрее ответы, но проще их качество. Для слабых ПК берите модели до 2–4 млрд параметров (например, qwen3:0.6b или qwen2.5:1.5b). Полный каталог с лицензиями и требованиями к ОЗУ — на экране «Модели». Ничего не скачивается без вашей команды.</p>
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

      <section className="settings-block model-storage">
        <label>Хранилище моделей</label>
        <p className="hint">Выберите диск для локальных моделей. Загрузки GGUF и Whisper, а также новые загрузки Ollama (если она запущена через PRISM) будут использовать эту папку.</p>
        <div className="storage-path-row">
          <input value={storagePath} onChange={(e) => setStoragePath(e.target.value)} placeholder="D:\\PRISM\\Models" aria-label="Папка хранения моделей" />
          <button type="button" className="txt-btn" onClick={() => void chooseStorage()} disabled={storageBusy}>Обзор…</button>
        </div>
        <div className="row">
          <button type="button" className="send" onClick={() => void saveStorage()} disabled={storageBusy || !storagePath.trim()}> {storageBusy ? "Применяю…" : "Применить папку"} </button>
          <button type="button" className="txt-btn" onClick={() => api.modelStorageOpen().catch((e) => setMsg({ ok: false, text: String(e) }))}>Открыть папку</button>
        </div>
        {storage && <p className="hint">Свободно: {storage.free !== null ? fmtSize(storage.free) : "неизвестно"}{storage.total !== null ? ` из ${fmtSize(storage.total)}` : ""}. Папка Ollama: {storage.ollama_path}</p>}
        <p className="hint">Важно: если Ollama уже работает в фоне, она продолжит использовать прежнее хранилище. Полностью закройте её через значок в трее и запускайте кнопкой PRISM, чтобы применить новый путь. Существующие файлы GGUF/Whisper переносятся при смене папки; уже скачанные данные Ollama автоматически не перемещаются.</p>
      </section>

      <WidgetSettings />

      <ThemeGenerator onChanged={() => setThemeId(getThemeId())} />

      <SettingsBackup onChanged={() => { setThemeId(getThemeId()); setHue(getHue()); setScaleS(getScale()); }} />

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
        <label className="check">
          <input type="checkbox" checked={appleLook} onChange={(e) => { setAppleLookS(e.target.checked); setAppleLook(e.target.checked); }} />
          Стиль Apple для всех тем: системный шрифт, стеклянные панели, переключатели и кнопки как в macOS/iOS (цвет темы остаётся акцентом)
        </label>
        <label className="check">
          <input type="checkbox" checked={anton} onChange={(e) => { setAnton(e.target.checked); setFontAnton(e.target.checked); }} />
          Шрифт Anton во всём интерфейсе (в нём нет кириллицы: русский текст рисуется плотным запасным шрифтом Impact). Выключите для обычного шрифта Windows.
        </label>
        <p className="hint">Тема и режим применяются сразу ко всем окнам: сфере и полному окну.</p>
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
        <input type="checkbox" checked={sphereOn} onChange={(e) => void toggleSphere(e.target.checked)} />
        Показывать плавающую сферу поверх окон (если скрыть — PRISM открывается из трея или по Ctrl+Alt+Space)
      </label>

      <label className="check">
        <input type="checkbox" checked={auto} onChange={(e) => toggleAuto(e.target.checked)} />
        Запускать вместе с Windows
      </label>

      <details>
        <summary className="hint">Память PRISM: что он помнит о вас</summary>
        <Memory />
      </details>

      <div className="settings-block">
        <label>Мастер первого запуска</label>
        <div className="row"><button type="button" className="txt-btn" onClick={() => window.dispatchEvent(new Event("prism-setup"))}>Открыть мастер настройки</button></div>
        <p className="hint">Проверит компьютер, поможет установить Ollama и подобрать модель.</p>
      </div>

      <details>
        <summary className="hint">Голос: распознавание речи и озвучивание</summary>
        <VoiceSettingsPanel />
      </details>

      <details>
        <summary className="hint">Изображения (Vision) и конфиденциальность</summary>
        <VisionSettingsPanel />
      </details>

      <UpdatePanel />

      <Providers />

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
