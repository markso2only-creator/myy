import { useCallback, useEffect, useRef, useState, CSSProperties } from "react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, AiSettings, OllamaStatus, WebMode, isRemote, ModelStorageInfo, UpdateCfg, UpdateInfo, MemoryItem, ProviderInfo } from "./api";
import { THEMES, getThemeId, getHue, setTheme, getScale, setScale, getLite, setLite, getFontAnton, setFontAnton, getAppleLook, setAppleLook, applyTheme, applyGen, genTheme, getGen, themeVars } from "./theme";
import { VoiceSettingsPanel } from "./VoiceUi";
import { VisionSettingsPanel } from "./VisionUi";
import { RECOMMENDED } from "./catalog";
import { canUndo, deleteProfile, exportSettings, importSettings, profiles, saveProfile, undoImport } from "./settingsIO";
import { invoke } from "@tauri-apps/api/core";
import { readPrefs, WidgetPrefs, WIDGET_KEY, WIDGET_POS, Gen, localTheme, parseGen } from "./lib";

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

  const restartForStorage = async () => {
    setMsg({ ok: true, text: "Перезапускаю Ollama с выбранной папкой. Текущие запросы к Ollama будут прерваны…" });
    try {
      await api.restartOllama();
      setMsg({ ok: true, text: "Ollama перезапущена через PRISM. Теперь скачивание пойдёт в выбранную папку." });
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
      await refresh();
    }
  };

  const startPull = async () => {
    const name = (custom.trim() || pick).trim();
    if (!name) {
      setMsg({ ok: false, text: "Укажите имя модели." });
      return;
    }
    setMsg({ ok: true, text: `Подключаюсь к Ollama для скачивания ${name}…` });
    setPull({ name, status: "Подключение к Ollama…", pct: null });
    try {
      await api.pull(name);
      setMsg({ ok: true, text: `Модель ${name} скачана и установлена.` });
    } catch (e) {
      const detail = typeof e === "string" ? e : (e instanceof Error ? e.message : JSON.stringify(e));
      setMsg({ ok: false, text: detail || "Ollama не смогла начать скачивание. Проверьте её статус и журнал приложения." });
    } finally {
      setPull(null);
      await refresh();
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

      {running && storage?.is_custom && (
        <div className="settings-block">
          <p className="hint">Выбрана отдельная папка моделей. Чтобы Ollama действительно использовала её, она должна быть запущена самим PRISM.</p>
          <div className="row">
            <button className="txt-btn on" disabled={!!pull} onClick={() => void restartForStorage()}>Перезапустить Ollama через PRISM</button>
          </div>
          <p className="hint">Перезапуск остановит текущие запросы Ollama. После него повторите скачивание.</p>
        </div>
      )}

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
        <p className="hint">Выберите диск и папку, куда PRISM будет скачивать локальные модели GGUF, Whisper и Ollama.</p>
        <div className="row">
          <input value={storagePath} onChange={(e) => setStoragePath(e.target.value)} placeholder="D:\\PRISM\\Models" aria-label="Папка хранения моделей" />
          <button type="button" className="txt-btn" onClick={() => void chooseStorage()} disabled={storageBusy}>Обзор…</button>
        </div>
        <div className="row">
          <button type="button" className="send" onClick={() => void saveStorage()} disabled={storageBusy || !storagePath.trim()}>{storageBusy ? "Применяю…" : "Применить папку"}</button>
          <button type="button" className="txt-btn" onClick={() => api.modelStorageOpen().catch((e) => setMsg({ ok: false, text: String(e) }))}>Открыть папку</button>
        </div>
        {storage && <p className="hint">Свободно: {storage.free !== null ? fmtSize(storage.free) : "неизвестно"}{storage.total !== null ? ` из ${fmtSize(storage.total)}` : ""}. Папка Ollama: {storage.ollama_path}</p>}
        <p className="hint">При смене папки существующие файлы GGUF и Whisper переносятся. Уже скачанные модели Ollama автоматически не перемещаются. Чтобы новые загрузки Ollama шли в выбранную папку, полностью закройте Ollama через системный трей и запустите её кнопкой PRISM.</p>
      </section>

      <WidgetSettings />

      <ThemeGenerator onChanged={() => setThemeId(getThemeId())} />

      <SettingsBackup onChanged={() => { setThemeId(getThemeId()); setHue(getHue()); setScaleS(getScale()); }} />

      <div className="settings-block">
        <label>Темы из концептов PRISM</label>
        <div className="scene-theme-grid">
          {THEMES.filter((t) => !!t.scene).map((t) => (
            <button key={t.id} type="button" className={`scene-theme-card${themeId === t.id ? " on" : ""}`}
              style={{ backgroundImage: `linear-gradient(180deg, rgba(4,6,18,.02) 15%, rgba(4,6,18,.88) 100%), url("/themes/${t.scene}.jpg")` }}
              onClick={() => { setThemeId(t.id); setTheme(t.id, hue); }} aria-pressed={themeId === t.id}>
              <span className="scene-theme-name">{t.name}</span>
              <span className="scene-theme-check">{themeId === t.id ? "Выбрана" : "Выбрать"}</span>
            </button>
          ))}
        </div>
        <label>Остальные цветовые темы</label>
        <div className="theme-grid">
          {THEMES.filter((t) => !t.scene).map((t) => (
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

// ===================== SettingsBackup (раньше — SettingsBackup.tsx) =====================
function SettingsBackup({ onChanged }: { onChanged: () => void }) {
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [name, setName] = useState("");
  const run = (action: () => void, done: string) => {
    try { action(); applyTheme(); onChanged(); setNote(done); }
    catch (e) { setNote(e instanceof Error ? e.message : String(e)); }
  };
  const doExport = async () => {
    const json = exportSettings(localStorage);
    setText(json);
    try { await navigator.clipboard.writeText(json); setNote("Скопировано в буфер обмена."); }
    catch { setNote("Скопируйте текст из поля."); }
  };
  return (
    <div className="settings-block">
      <label>Перенос настроек оформления</label>
      <p className="hint">Тема, оттенок, масштаб, шрифт, лёгкий режим и стиль Apple. Настройки Windows и ключи API не входят.</p>
      <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder="Вставьте сюда сохранённые настройки" />
      <div>
        <button type="button" onClick={() => void doExport()}>Экспорт</button>{" "}
        <button type="button" disabled={!text.trim()} onClick={() => run(() => importSettings(localStorage, text), "Настройки применены.")}>Импорт</button>{" "}
        <button type="button" disabled={!canUndo(localStorage)} onClick={() => run(() => undoImport(localStorage), "Прежние настройки возвращены.")}>Отменить импорт</button>
      </div>
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Название конфигурации" />
      <button type="button" disabled={!name.trim()} onClick={() => run(() => { saveProfile(localStorage, name); setName(""); }, "Конфигурация сохранена.")}>Сохранить текущую</button>
      {Object.entries(profiles(localStorage)).map(([n, json]) => (
        <div key={n}>
          {n}{" "}
          <button type="button" onClick={() => run(() => importSettings(localStorage, json), `Применено: ${n}`)}>Применить</button>{" "}
          <button type="button" onClick={() => run(() => deleteProfile(localStorage, n), `Удалено: ${n}`)}>Удалить</button>
        </div>
      ))}
      {note && <p className="hint" role="status">{note}</p>}
    </div>
  );
}

// ===================== WidgetSettings (раньше — WidgetSettings.tsx) =====================
function WidgetSettings() {
  const [p, setP] = useState(() => readPrefs(localStorage.getItem(WIDGET_KEY)));
  const [error, setError] = useState("");
  const save = (patch: Partial<WidgetPrefs>) => {
    const next = { ...p, ...patch };
    setP(next);
    localStorage.setItem(WIDGET_KEY, JSON.stringify(next));
    if (patch.on !== undefined) invoke("widget_show", { on: next.on }).catch((e) => setError(String(e)));
  };
  const reset = async () => {
    await invoke("widget_show", { on: false });
    localStorage.removeItem(WIDGET_POS);
    await invoke("widget_show", { on: p.on });
  };
  return (
    <div className="settings-block">
      <label>Виджет рабочего стола</label>
      <p className="hint"><input type="checkbox" checked={p.on} onChange={(e) => save({ on: e.target.checked })} /> Показывать часы и нагрузку</p>
      <p className="hint"><input type="checkbox" checked={p.compact} onChange={(e) => save({ compact: e.target.checked })} /> Компактный режим</p>
      <p className="hint">Непрозрачность {p.opacity}% <input type="range" min={30} max={100} value={p.opacity} onChange={(e) => save({ opacity: Number(e.target.value) })} /></p>
      <button type="button" onClick={() => void reset().catch((e) => setError(String(e)))}>Сбросить положение</button>
      {error && <p className="hint" role="alert">{error}</p>}
    </div>
  );
}

// ===================== ThemeGenerator (раньше — ThemeGenerator.tsx) =====================
const SAVED = "prism.gen.saved";
const load = (): Gen[] => {
  try { return (JSON.parse(localStorage.getItem(SAVED) ?? "[]") as unknown[]).map((x) => parseGen(JSON.stringify(x))); } catch { return []; }
};

function ThemeGenerator({ onChanged }: { onChanged: () => void }) {
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<Gen | null>(null);
  const [saved, setSaved] = useState(load);
  const [undo, setUndo] = useState<{ id: string; gen: Gen | null } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const store = (list: Gen[]) => { localStorage.setItem(SAVED, JSON.stringify(list)); setSaved(list); };
  const local = () => {
    const r = localTheme(text);
    setDraft(r.theme);
    setNote(r.matched ? "Подобрано по словам описания." : "Знакомых цветов в описании нет: оттенок выбран по тексту.");
  };
  const ai = async () => {
    setBusy(true);
    setNote("Модель подбирает палитру…");
    try { setDraft(parseGen(await invoke<string>("theme_ai", { description: text }))); setNote("Палитру предложила ваша локальная модель."); }
    catch (e) { setNote(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  const apply = (g: Gen) => { setUndo({ id: getThemeId(), gen: getGen() }); applyGen(g); onChanged(); };
  const revert = () => {
    if (!undo) return;
    if (undo.gen) applyGen(undo.gen);
    setTheme(undo.id);
    setUndo(null);
    onChanged();
  };
  const importTheme = () => {
    try { setDraft(parseGen(text)); setNote("Тема загружена в предпросмотр."); }
    catch (e) { setNote(e instanceof Error ? e.message : String(e)); }
  };
  const v = draft && themeVars(genTheme(draft));

  return (
    <div className="settings-block">
      <label>Генератор тем</label>
      <textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Например: спокойный тёмный лес. Или вставьте JSON темы для импорта" />
      <div>
        <button type="button" disabled={!text.trim() || busy} onClick={local}>Создать (без ИИ)</button>{" "}
        <button type="button" disabled={!text.trim() || busy} onClick={() => void ai()}>Создать с ИИ (Ollama)</button>{" "}
        <button type="button" disabled={!text.trim() || busy} onClick={importTheme}>Импорт</button>{" "}
        <button type="button" disabled={!undo} onClick={revert}>Отменить применение</button>
      </div>
      {draft && v && (
        <div style={{ ...(v as CSSProperties), background: v["--bg0"], color: v["--fgh"] ?? "#fff", padding: 12, borderRadius: 12 }}>
          <b>{draft.name}</b>
          <p style={{ color: v["--fgm"] ?? "#aab" }}>Предпросмотр: так выглядят фон, текст и акцент.</p>
          <span style={{ background: v["--g1"], color: "#fff", padding: "4px 14px", borderRadius: 99 }}>Кнопка</span>
          <div>
            <button type="button" onClick={() => apply(draft)}>Применить</button>{" "}
            <button type="button" onClick={() => store([draft, ...saved.filter((x) => x.name !== draft.name)])}>Сохранить</button>{" "}
            <button type="button" onClick={() => { setText(JSON.stringify(draft)); setNote("JSON темы в поле выше: скопируйте его."); }}>Экспорт</button>
          </div>
        </div>
      )}
      {saved.map((g) => (
        <div key={g.name}>
          {g.name}{" "}
          <button type="button" onClick={() => setDraft(g)}>Предпросмотр</button>{" "}
          <button type="button" onClick={() => store(saved.filter((x) => x.name !== g.name))}>Удалить</button>
        </div>
      ))}
      {note && <p className="hint" role="status">{note}</p>}
    </div>
  );
}

// ===================== UpdateUi (раньше — UpdateUi.tsx) =====================
// Проверка обновлений через GitHub Releases. Ничего не устанавливается автоматически:
// PRISM открывает страницу загрузки, а установщик обновляет программу поверх, сохраняя данные.
export function UpdatePanel() {
  const [cfg, setCfg] = useState<UpdateCfg | null>(null);
  const [repo, setRepo] = useState("");
  const [auto, setAuto] = useState(false);
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.updateGet().then((c) => { setCfg(c); setRepo(c.repo); setAuto(c.auto); }).catch((e) => setMsg(String(e)));
  }, []);

  const save = async () => {
    try { await api.updateSet(repo.trim(), auto); setMsg("Сохранено."); } catch (e) { setMsg(String(e)); }
  };

  const check = async () => {
    setBusy(true); setMsg(""); setInfo(null);
    try {
      await api.updateSet(repo.trim(), auto);
      setInfo(await api.updateCheck());
    } catch (e) { setMsg(String(e)); }
    finally { setBusy(false); }
  };

  return (
    <div className="settings-block">
      <label>Обновления{cfg ? ` (установлена версия ${cfg.current})` : ""}</label>
      <input placeholder="Репозиторий GitHub с релизами, например владелец/prism" value={repo} onChange={(e) => setRepo(e.target.value)} />
      <label className="check">
        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
        Проверять при запуске (не чаще раза в сутки)
      </label>
      <div className="row">
        <button type="button" className="txt-btn" onClick={() => void save()}>Сохранить</button>
        <button type="button" className="txt-btn on" disabled={busy || !repo.trim()} onClick={() => void check()}>{busy ? "Проверяю…" : "Проверить обновления"}</button>
      </div>
      {info && (info.newer ? (
        <div className="row">
          <span className="badge">Доступна версия {info.latest}</span>
          <button type="button" className="txt-btn on" onClick={() => void openUrl(info.asset ?? info.url)}>Скачать установщик</button>
          <button type="button" className="txt-btn" onClick={() => void openUrl(info.url)}>Что нового</button>
        </div>
      ) : <p className="hint">У вас последняя версия ({info.current}).</p>)}
      {msg && <p className="hint">{msg}</p>}
      <p className="hint">Запустите скачанный установщик: он обновит PRISM поверх, настройки, история и память сохранятся. В режиме Offline проверка отключена.</p>
    </div>
  );
}

// ===================== Memory (раньше — Memory.tsx) =====================
const KIND: Record<MemoryItem["kind"], string> = {
  fact: "Факт",
  preference: "Предпочтение",
  project: "Проект",
  decision: "Решение",
};

/** Панель долговременной памяти: просмотр, правка, удаление, ручное добавление. */
function Memory() {
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [draft, setDraft] = useState("");
  const [editId, setEditId] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const load = () => api.memoryList().then(setItems).catch((e) => setErr(String(e)));
  useEffect(() => { void load(); }, []);

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      setErr(null);
      await load();
    } catch (e) {
      setErr(String(e));
    }
  };

  const add = () => {
    const t = draft.trim();
    if (!t) return;
    void run(async () => { await api.memoryAdd(t); setDraft(""); });
  };
  const saveEdit = () => {
    if (editId === null) return;
    void run(async () => { await api.memoryUpdate(editId, editText); setEditId(null); });
  };
  const clearAll = () => {
    if (window.confirm("Удалить всю память PRISM? Это нельзя отменить.")) void run(() => api.memoryClear());
  };

  return (
    <div className="mem">
      <p className="hint">
        PRISM запоминает только то, что вы попросите: напишите в чате «запомни …» или добавьте запись здесь.
        «Забудь про …» удаляет похожую запись. Память общая для всех чатов.
      </p>
      <div className="row">
        <input value={draft} placeholder="Новая запись, например: «Мой проект называется PRISM»"
          maxLength={500} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") add(); }} />
        <button className="send" onClick={add}>Добавить</button>
      </div>
      {err && <p className="err">{err}</p>}
      {items.length === 0 && <p className="hint">Память пока пуста.</p>}
      <ul className="mem-list">
        {items.map((m) => (
          <li key={m.id} className="mem-item">
            <span className="mem-kind">{KIND[m.kind] ?? "Факт"}</span>
            {editId === m.id ? (
              <>
                <input value={editText} maxLength={500} autoFocus onChange={(e) => setEditText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") saveEdit(); if (e.key === "Escape") setEditId(null); }} />
                <button className="txt-btn" onClick={saveEdit}>Сохранить</button>
                <button className="txt-btn" onClick={() => setEditId(null)}>Отмена</button>
              </>
            ) : (
              <>
                <span className="mem-text">{m.text}</span>
                <button className="txt-btn" onClick={() => { setEditId(m.id); setEditText(m.text); }}>Изменить</button>
                <button className="txt-btn" onClick={() => void run(() => api.memoryDelete(m.id))}>Удалить</button>
              </>
            )}
          </li>
        ))}
      </ul>
      {items.length > 0 && <button className="txt-btn" onClick={clearAll}>Очистить всю память</button>}
    </div>
  );
}

// ===================== Providers (раньше — Providers.tsx) =====================
// Адреса проверены по документации провайдеров; список моделей всегда берётся у самого провайдера.
const PRESETS = [
  { name: "OpenAI", url: "https://api.openai.com/v1" },
  { name: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { name: "Groq", url: "https://api.groq.com/openai/v1" },
  { name: "DeepSeek", url: "https://api.deepseek.com/v1" },
  { name: "Mistral", url: "https://api.mistral.ai/v1" },
  { name: "Together AI", url: "https://api.together.xyz/v1" },
  { name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { name: "LM Studio (локально)", url: "http://localhost:1234/v1" },
  { name: "Свой адрес", url: "" },
];

const notify = () => window.dispatchEvent(new Event("prism-providers"));

function Providers() {
  const [list, setList] = useState<ProviderInfo[]>([]);
  const [msg, setMsg] = useState("");
  const [preset, setPreset] = useState(0);
  const [name, setName] = useState(PRESETS[0].name);
  const [url, setUrl] = useState(PRESETS[0].url);
  const [key, setKey] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [newKey, setNewKey] = useState("");

  const load = useCallback(() => api.providersList().then(setList).catch((e) => setMsg(String(e))), []);
  useEffect(() => { void load(); }, [load]);

  const add = async () => {
    setMsg("");
    try {
      await api.providerSave(null, name, url, key);
      setKey("");
      await load(); notify();
      setMsg("Провайдер добавлен. Нажмите «Модели», чтобы выбрать модели.");
    } catch (e) { setMsg(String(e)); }
  };

  const showModels = async (p: ProviderInfo) => {
    if (open === p.id) { setOpen(null); return; }
    setOpen(p.id); setModels([]); setQ(""); setMsg(""); setLoading(true);
    setChosen(new Set(p.enabled));
    try { setModels(await api.providerModels(p.id)); }
    catch (e) { setMsg(String(e)); }
    finally { setLoading(false); }
  };

  const saveChosen = async (p: ProviderInfo) => {
    try { await api.providerSetEnabled(p.id, [...chosen]); await load(); notify(); setMsg(`Выбрано моделей: ${chosen.size}. Они появились в списке моделей над чатом.`); }
    catch (e) { setMsg(String(e)); }
  };

  const updateKey = async (p: ProviderInfo) => {
    try { await api.providerSave(p.id, p.name, p.base_url, newKey); setNewKey(""); await load(); setMsg("Ключ обновлён."); }
    catch (e) { setMsg(String(e)); }
  };

  const remove = async (p: ProviderInfo) => {
    try { await api.providerDelete(p.id); setOpen(null); await load(); notify(); }
    catch (e) { setMsg(String(e)); }
  };

  const shown = models.filter((m) => m.toLowerCase().includes(q.toLowerCase())).slice(0, 200);

  return (
    <div className="settings-block">
      <label>Облачные провайдеры (свои API-ключи)</label>
      <p className="hint">Ключ хранится в Диспетчере учётных данных Windows, не в файлах. При выборе облачной модели текст ваших сообщений уходит этому провайдеру; локальные модели по-прежнему работают без интернета.</p>

      {list.map((p) => (
        <div className="prov" key={p.id}>
          <div className="prov-head">
            <b>{p.name}</b>
            <span className="prov-url">{p.base_url}</span>
            <span className={`badge${p.has_key ? "" : " warn"}`}>{p.has_key ? "ключ сохранён" : "нет ключа"}</span>
          </div>
          <div className="row">
            <button type="button" className={`txt-btn${open === p.id ? " on" : ""}`} onClick={() => void showModels(p)}>Модели ({p.enabled.length})</button>
            <button type="button" className="txt-btn" onClick={() => void remove(p)}>Удалить</button>
          </div>
          {open === p.id && (
            <div className="prov-models">
              <div className="row">
                <input type="password" placeholder="Новый ключ (если нужно заменить)" value={newKey} onChange={(e) => setNewKey(e.target.value)} />
                <button type="button" className="txt-btn" disabled={!newKey.trim()} onClick={() => void updateKey(p)}>Сохранить ключ</button>
              </div>
              {loading && <p className="hint">Запрашиваю список моделей у провайдера…</p>}
              {!loading && models.length > 0 && (
                <>
                  <input placeholder={`Поиск среди ${models.length} моделей`} value={q} onChange={(e) => setQ(e.target.value)} />
                  <div className="prov-list">
                    {shown.map((m) => (
                      <label className="check" key={m}>
                        <input type="checkbox" checked={chosen.has(m)} onChange={(e) => {
                          const n = new Set(chosen); if (e.target.checked) n.add(m); else n.delete(m); setChosen(n);
                        }} />
                        {m}
                      </label>
                    ))}
                  </div>
                  <button type="button" className="txt-btn on" onClick={() => void saveChosen(p)}>Добавить выбранные в список ({chosen.size})</button>
                </>
              )}
            </div>
          )}
        </div>
      ))}

      <div className="prov add">
        <select value={preset} onChange={(e) => { const i = Number(e.target.value); setPreset(i); setName(PRESETS[i].name); setUrl(PRESETS[i].url); }}>
          {PRESETS.map((p, i) => <option key={p.name} value={i}>{p.name}</option>)}
        </select>
        <input placeholder="Название" value={name} onChange={(e) => setName(e.target.value)} />
        <input placeholder="Адрес API (https://…/v1)" value={url} onChange={(e) => setUrl(e.target.value)} />
        <input type="password" placeholder="API-ключ" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
        <button type="button" className="txt-btn on" onClick={() => void add()}>Добавить провайдера</button>
      </div>
      {msg && <p className="hint">{msg}</p>}
    </div>
  );
}
