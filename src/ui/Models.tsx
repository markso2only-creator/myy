import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, GgufFile, ModelStorageInfo, LlamaCfg, OllamaStatus, ProviderInfo, SystemInfo, REMOTE_PREFIX, isRemote } from "./api";
import { suggestPath, sameDisk, needsOllamaRestart } from "./lib";
import { MODELS, ModelInfo, Category, CATEGORY_LABEL, RU_LABEL, PURPOSE_LABEL, Purpose, checkCompat, compareModels, licenseKind, ramNeeded, recommend, findModel, Hw } from "./catalog";

const GB = 1e9;
const fmtSize = (b: number) => (b >= GB ? `${(b / GB).toFixed(1)} ГБ` : `${Math.round(b / 1e6)} МБ`);
const fmtSpeed = (bps: number) => (bps > 0 ? `${(bps / 1e6).toFixed(1)} МБ/с` : "");
const fmtEta = (left: number, bps: number) => {
  if (bps <= 0 || left <= 0) return "";
  const s = Math.round(left / bps);
  return s >= 60 ? `~${Math.floor(s / 60)} мин ${s % 60} с` : `~${s} с`;
};

// Официальные GGUF-репозитории Qwen на Hugging Face; расширенный каталог — в версии v16.
const GGUF_PRESETS = [
  { label: "Qwen2.5 0.5B Instruct (Q4_K_M)", file: "qwen2.5-0.5b-instruct-q4_k_m.gguf", url: "https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf" },
  { label: "Qwen2.5 1.5B Instruct (Q4_K_M)", file: "qwen2.5-1.5b-instruct-q4_k_m.gguf", url: "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf" },
  { label: "Qwen2.5 3B Instruct (Q4_K_M)", file: "qwen2.5-3b-instruct-q4_k_m.gguf", url: "https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/qwen2.5-3b-instruct-q4_k_m.gguf" },
  { label: "Свой файл с huggingface.co", file: "", url: "" },
];

interface Prog { key: string; phase: string; total: number; completed: number; speed: number }

const loadFav = (): string[] => { try { return JSON.parse(localStorage.getItem("prism.fav") || "[]"); } catch { return []; } };

export default function Models() {
  const [sys, setSys] = useState<SystemInfo | null>(null);
  const [oll, setOll] = useState<OllamaStatus | null>(null);
  const [model, setModel] = useState("");
  const [provs, setProvs] = useState<ProviderInfo[]>([]);
  const [ggufs, setGgufs] = useState<GgufFile[]>([]);
  const [llama, setLlama] = useState<LlamaCfg | null>(null);
  const [fav, setFav] = useState<string[]>(loadFav);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState("all");
  const [cat, setCat] = useState<"all" | Category>("all");
  const [ruF, setRuF] = useState("all");
  const [engF, setEngF] = useState("all");
  const [sortBy, setSortBy] = useState("purpose");
  const [licF, setLicF] = useState("all");
  const [cmp, setCmp] = useState<string[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [vram, setVram] = useState<string>(() => { try { return localStorage.getItem("prism.vram") || ""; } catch { return ""; } });
  const [purpose, setPurpose] = useState<Purpose>("chat");
  const [msg, setMsg] = useState("");
  const [prog, setProg] = useState<Prog | null>(null);
  const [delName, setDelName] = useState<string | null>(null);
  const [preset, setPreset] = useState(1);
  const [gUrl, setGUrl] = useState(GGUF_PRESETS[1].url);
  const [gFile, setGFile] = useState(GGUF_PRESETS[1].file);
  const [gSha, setGSha] = useState("");
  const [exe, setExe] = useState("");
  const [port, setPort] = useState(8081);
  const [args, setArgs] = useState("");
  const [custom, setCustom] = useState("");
  const [working, setWorking] = useState("");
  const [store, setStore] = useState<ModelStorageInfo | null>(null);
  const [storePath, setStorePath] = useState("");
  const [storeBusy, setStoreBusy] = useState(false);
  const last = useRef<{ t: number; c: number; key: string }>({ t: 0, c: 0, key: "" });
  const freeRef = useRef<number | null>(null);

  const loadStore = useCallback(() => {
    api.modelStorageGet().then((v) => { setStore(v); setStorePath(v.path); }).catch(() => {});
  }, []);
  useEffect(() => { loadStore(); }, [loadStore]);
  const pickFolder = async () => {
    try { setStorePath(await api.modelStoragePick()); } catch (e) { setMsg(String(e)); }
  };
  const applyFolder = async () => {
    setStoreBusy(true); setMsg("");
    try {
      const v = await api.modelStorageSet(storePath);
      setStore(v); setStorePath(v.path); setMsg(`Новые загрузки пойдут в ${v.path}`);
      const sysNew = await api.systemInfo(); setSys(sysNew); freeRef.current = sysNew.models_dir_free;
    } catch (e) { setMsg(String(e)); }
    finally { setStoreBusy(false); }
  };

  const refresh = useCallback(async () => {
    const [a, b, c, d, e, f] = await Promise.allSettled([api.systemInfo(), api.status(), api.settings(), api.providersList(), api.ggufList(), api.llamacppGet()]);
    if (a.status === "fulfilled") { setSys(a.value); freeRef.current = a.value.models_dir_free; }
    if (b.status === "fulfilled") setOll(b.value);
    if (c.status === "fulfilled") setModel(c.value.model);
    if (d.status === "fulfilled") setProvs(d.value);
    if (e.status === "fulfilled") setGgufs(e.value);
    if (f.status === "fulfilled") { setLlama(f.value); setExe(f.value.exe); setPort(f.value.port); setArgs(f.value.args); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  // Прогресс загрузок: Ollama и GGUF. Скорость Ollama считаем по приросту между событиями.
  useEffect(() => {
    const u1 = listen<{ name: string; status: string; total: number; completed: number }>("pull-progress", (e) => {
      const p = e.payload, now = Date.now();
      let speed = 0;
      if (last.current.key === p.name && now > last.current.t && p.completed >= last.current.c) {
        speed = ((p.completed - last.current.c) / (now - last.current.t)) * 1000;
      }
      if (now - last.current.t > 700 || last.current.key !== p.name) last.current = { t: now, c: p.completed, key: p.name };
      const free = freeRef.current;
      if (p.total > 0 && free !== null && p.total > free) {
        void api.cancelPull();
        setMsg(`Недостаточно места: модели нужно ${fmtSize(p.total)}, свободно ${fmtSize(free)}.`);
      }
      setProg((old) => ({ key: p.name, phase: p.status, total: p.total, completed: p.completed, speed: speed || (old?.key === p.name ? old.speed : 0) }));
    });
    const u2 = listen<{ file: string; phase: string; total: number; completed: number; speed_bps: number }>("gguf-progress", (e) => {
      const p = e.payload;
      setProg(p.phase === "done" ? null : { key: p.file, phase: p.phase, total: p.total, completed: p.completed, speed: p.speed_bps });
    });
    return () => { void u1.then((f) => f()); void u2.then((f) => f()); };
  }, []);

  const toggleFav = (id: string) => {
    const n = fav.includes(id) ? fav.filter((x) => x !== id) : [...fav, id];
    setFav(n);
    try { localStorage.setItem("prism.fav", JSON.stringify(n)); } catch { /* ignore */ }
  };

  const run = async (label: string, fn: () => Promise<unknown>, ok?: string) => {
    setWorking(label); setMsg("");
    try { await fn(); if (ok) setMsg(ok); await refresh(); window.dispatchEvent(new Event("prism-providers")); }
    catch (e) { setMsg(String(e)); await refresh(); }
    finally { setWorking(""); setProg(null); }
  };

  const useModel = (m: string) => run("use", async () => {
    const cur = await api.settings();
    await api.saveSettings({ ...cur, model: m });
    if (!isRemote(m)) api.warmup().catch(() => {});
  }, "Основная модель изменена.");

  const engine = isRemote(model) ? (model.startsWith(`${REMOTE_PREFIX}llamacpp::`) ? "llama.cpp" : "Облако") : "Ollama";
  const installed = oll?.models ?? [];
  const installedNames = new Set(installed.map((m) => m.name));
  const free = sys?.models_dir_free ?? null;

  const hw: Hw = {
    ramGb: sys ? sys.ram_total / GB : 8,
    diskFreeGb: free !== null ? free / GB : null,
    vramGb: vram.trim() && Number(vram) > 0 ? Number(vram) : null,
  };
  const setVramSaved = (v: string) => { setVram(v); try { localStorage.setItem("prism.vram", v); } catch { /* ignore */ } };

  // Единый список: каталог (v16), установленные вне каталога, облачные.
  interface Row { id: string; name: string; kind: "local" | "cloud" | "gguf"; installed: boolean; size?: number; note: string; group: string; info?: ModelInfo }
  const isInstalled = (id: string) => installedNames.has(id) || installedNames.has(`${id}:latest`);
  const rows: Row[] = [
    ...MODELS.map((x) => {
      const inst = installed.find((m) => m.name === x.id || m.name === `${x.id}:latest`);
      return { id: x.id, name: x.name, kind: "local" as const, installed: !!inst, size: inst?.size, note: `${x.developer} · ${x.params} · ${x.purpose}`, group: CATEGORY_LABEL[x.category], info: x };
    }),
    ...installed.filter((m) => !findModel(m.name)).map((m) => ({ id: m.name, name: m.name, kind: "local" as const, installed: true, size: m.size, note: "установлена в Ollama (вне каталога)", group: "Установленные" })),
    ...provs.flatMap((p) => p.enabled.map((m) => ({ id: `${REMOTE_PREFIX}${p.id}::${m}`, name: m, kind: "cloud" as const, installed: true, note: `облако · ${p.name}`, group: `☁ ${p.name}` }))),
  ];
  const catOrder = Object.keys(CATEGORY_LABEL);
  const shown = rows.filter((r) => {
    const x = r.info;
    if (q && !`${r.name} ${r.id} ${r.note} ${x?.developer ?? ""} ${x?.family ?? ""}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (cat !== "all" && x?.category !== cat) return false;
    if (ruF !== "all" && (!x || (ruF === "good" ? x.ru !== "good" : x.ru === "weak" || x.ru === "n/a"))) return false;
    if (licF !== "all" && (!x || licenseKind(x.license) !== licF)) return false;
    if (engF !== "all" && (!x || !x.engines.includes(engF as "Ollama" | "llama.cpp"))) return false;
    switch (filter) {
      case "installed": return r.installed && r.kind === "local";
      case "fav": return fav.includes(r.id);
      case "cloud": return r.kind === "cloud";
      case "fit": return !!x && checkCompat(x, hw).verdict === "ok";
      case "avail": return !r.installed;
      default: return true;
    }
  }).sort((a, b) => {
    const sa = a.info?.sizeGb ?? 999, sb = b.info?.sizeGb ?? 999;
    if (sortBy === "size") return sa - sb;
    if (sortBy === "size_desc") return sb - sa;
    if (sortBy === "name") return a.name.localeCompare(b.name);
    return (a.info ? catOrder.indexOf(a.info.category) : 99) - (b.info ? catOrder.indexOf(b.info.category) : 99) || sa - sb;
  });
  const recs = recommend(hw, purpose, 3);

  const pull = (name: string) => run("pull", async () => {
    if (oll?.state === "not_installed") throw new Error("Ollama не установлена. Установите её в мастере первого запуска (Настройки → Мастер) или с ollama.com/download.");
    if (oll?.state === "not_running") { await api.startOllama(); await new Promise((r) => setTimeout(r, 2500)); }
    const info = findModel(name);
    if (info && free !== null && free < info.sizeGb * 1.1 * GB) throw new Error(`Недостаточно места: нужно ≈${(info.sizeGb * 1.1).toFixed(1)} ГБ, свободно ${fmtSize(free)}.`);
    await api.pull(name);
    const st = await api.status();
    if (!st.models.some((m) => m.name === name || m.name === `${name}:latest` || (!name.includes(":") && m.name.startsWith(`${name}:`)))) throw new Error(`Скачивание завершилось, но модель ${name} не найдена в Ollama. Нажмите «Обновить».`);
  }, `Модель ${name} скачана и установлена.`);
  const pct = prog && prog.total > 0 ? Math.min(100, Math.round((prog.completed / prog.total) * 100)) : 0;
  const phaseText = (p: Prog) => (p.phase === "verify" ? "проверка файла…" : p.phase === "import" ? "импорт в Ollama…" : p.phase === "download" || p.total > 0 ? `${pct}% · ${fmtSize(p.completed)} из ${fmtSize(p.total)} ${fmtSpeed(p.speed)} ${fmtEta(p.total - p.completed, p.speed)}` : p.phase);

  const ProgressBar = ({ k }: { k: string }) => prog && prog.key === k ? (
    <div className="mm-prog"><div className="mm-bar"><div style={{ width: `${pct}%` }} /></div><span>{phaseText(prog)}</span></div>
  ) : null;

  const ggufModelName = (f: string) => f.replace(/\.gguf$/i, "").toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 60);

  return (
    <div className="mm">
      <div className="dash-head"><h2>Модели</h2><button className="txt-btn" onClick={() => void refresh()}>Обновить</button></div>
      {msg && (
        <div className="mm-toast" role="status">
          <span>{msg}</span>
          {needsOllamaRestart(msg) && (
            <button type="button" className="send" disabled={!!working} onClick={() => void run("restart", () => api.restartOllama(), "Ollama перезапущена в выбранной папке. Нажмите «Скачать» ещё раз.")}>Перезапустить Ollama в этой папке</button>
          )}
          <button type="button" className="txt-btn" onClick={() => setMsg("")} aria-label="Закрыть сообщение">✕</button>
        </div>
      )}

      <div className="dash-panel store-panel">
        <div className="dash-k">Куда скачивать модели</div>
        <p className="hint">Сейчас: <b>{store?.path ?? sys?.models_dir ?? "…"}</b>{store?.free != null ? ` · свободно ${fmtSize(store.free)}` : ""}. Выберите диск или любую папку — GGUF и Whisper будут сохраняться туда.</p>
        <div className="disk-chips">
          {(sys?.disks ?? []).map((d) => (
            <button key={d.mount} type="button" className={`disk-chip${sameDisk(storePath, d.mount) ? " on" : ""}`} onClick={() => setStorePath(suggestPath(d.mount))} disabled={storeBusy || !!working}>
              <b>{d.mount}</b><span>{fmtSize(d.free)} свободно из {fmtSize(d.total)}</span>
              <i className="disk-bar"><u style={{ width: `${Math.min(100, Math.max(2, 100 - (d.free / Math.max(d.total, 1)) * 100))}%` }} /></i>
            </button>
          ))}
        </div>
        <div className="row">
          <input value={storePath} onChange={(e) => setStorePath(e.target.value)} placeholder="D:\\PRISM\\Models" aria-label="Папка загрузки моделей" />
          <button type="button" className="txt-btn" onClick={() => void pickFolder()} disabled={storeBusy}>Обзор…</button>
        </div>
        <div className="row">
          <button type="button" className="send" onClick={() => void applyFolder()} disabled={storeBusy || !!working || !storePath.trim() || storePath === store?.path}>{storeBusy ? "Применяю…" : "Использовать эту папку"}</button>
          <button type="button" className="txt-btn" onClick={() => api.modelStorageOpen().catch((e) => setMsg(String(e)))}>Открыть папку</button>
        </div>
        <p className="hint">Уже скачанные GGUF и Whisper переносятся в новую папку без перезаписи. Модели Ollama хранит сама Ollama (папка: {store?.ollama_path ?? "…"}).</p>
      </div>

      <div className="dash-cards">
        <div className="dash-card"><div className="dash-k">Активный движок</div><div className="dash-v">{engine}</div><div className="dash-sub">{isRemote(model) ? "облачные запросы разрешены" : "локально, без интернета"}</div></div>
        <div className="dash-card"><div className="dash-k">Основная модель</div><div className="dash-v mm-small">{model ? (isRemote(model) ? model.replace(REMOTE_PREFIX, "").replace("::", " · ") : model) : "не выбрана"}</div><div className="dash-sub">используется в чате</div></div>
        <div className="dash-card"><div className="dash-k">Ollama</div><div className="dash-v mm-small">{oll?.state === "running" ? `запущена ${oll.version ?? ""}` : oll?.state === "not_running" ? "не запущена" : oll ? "не установлена" : "…"}</div>
          <div className="dash-sub">{oll?.state === "not_running" && <button className="txt-btn" onClick={() => void run("start", () => api.startOllama(), "Ollama запускается…")}>Запустить</button>}{installed.length} моделей</div></div>
        <div className="dash-card"><div className="dash-k">Система</div><div className="dash-v mm-small">{sys ? `${(sys.ram_total / GB).toFixed(0)} ГБ ОЗУ` : "…"}</div><div className="dash-sub">{sys ? `${sys.cpu || "процессор"} · ${sys.cores} потоков · свободно ${free !== null ? fmtSize(free) : "?"}` : ""}</div></div>
      </div>

      <div className="dash-panel">
        <div className="dash-k">Рекомендации под ваш ПК</div>
        <p className="hint">{sys ? `ОЗУ ${(sys.ram_total / GB).toFixed(0)} ГБ, свободно на диске ${free !== null ? fmtSize(free) : "?"}.` : "Определяю характеристики…"} Видеокарта автоматически не определяется — укажите объём видеопамяти, если она есть.</p>
        <div className="row">
          <select value={purpose} onChange={(e) => setPurpose(e.target.value as Purpose)}>
            {(Object.keys(PURPOSE_LABEL) as Purpose[]).map((p) => <option key={p} value={p}>{PURPOSE_LABEL[p]}</option>)}
          </select>
          <input type="number" min={0} step={1} placeholder="Видеопамять, ГБ (необязательно)" value={vram} onChange={(e) => setVramSaved(e.target.value)} style={{ maxWidth: 240 }} />
        </div>
        {recs.length === 0 && <p className="hint">Под выбранную цель для вашего ПК подходящих моделей в каталоге нет.</p>}
        {recs.map((x) => (
          <div className="mm-row" key={x.id}>
            <div className="mm-info"><b>{x.name}</b><span>≈{x.sizeGb} ГБ · русский: {RU_LABEL[x.ru]} · {checkCompat(x, hw).text}</span></div>
            <div className="mm-act">
              {isInstalled(x.id) ? <span className="badge">установлена</span> : <button className="txt-btn on" disabled={!!working} onClick={() => void pull(x.id)}>Скачать</button>}
              <button className="txt-btn" onClick={() => { setOpenId(x.id); setQ(x.id); }}>Подробнее</button>
            </div>
          </div>
        ))}
      </div>

      <div className="dash-panel">
        <div className="dash-k">Каталог моделей ({MODELS.length}) и облако</div>
        <input placeholder="Поиск: название, разработчик, семейство" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="row">
          {[["all", "Все"], ["installed", "Установленные"], ["fav", "Избранные"], ["cloud", "Облако"], ["fit", "Подходят моему ПК"], ["avail", "Можно скачать"]].map(([id, label]) => (
            <button key={id} className={`txt-btn${filter === id ? " on" : ""}`} onClick={() => setFilter(id)}>{label}</button>
          ))}
        </div>
        <div className="row">
          <select value={cat} onChange={(e) => setCat(e.target.value as "all" | Category)} title="Категория">
            <option value="all">Все категории</option>
            {(Object.keys(CATEGORY_LABEL) as Category[]).map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
          </select>
          <select value={ruF} onChange={(e) => setRuF(e.target.value)} title="Русский язык">
            <option value="all">Русский: любой</option><option value="good">Русский: хороший</option><option value="ok">Русский: средний и выше</option>
          </select>
          <select value={licF} onChange={(e) => setLicF(e.target.value)} title="Лицензия">
            <option value="all">Любая лицензия</option><option value="free">Свободная (Apache/MIT)</option><option value="terms">Собственные условия</option><option value="research">Только исследования</option>
          </select>
          <select value={engF} onChange={(e) => setEngF(e.target.value)} title="Движок">
            <option value="all">Любой движок</option><option value="Ollama">Ollama</option><option value="llama.cpp">llama.cpp</option>
          </select>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value)} title="Сортировка">
            <option value="purpose">Сортировка: по назначению</option><option value="size">По размеру ↑</option><option value="size_desc">По размеру ↓</option><option value="name">По названию</option>
          </select>
        </div>
        {cmp.length > 0 && (
          <div className="mm-compare">
            <div className="row"><b>Сравнение ({cmp.length}/3)</b><button className="txt-btn" onClick={() => setCmp([])}>Очистить</button></div>
            {cmp.length < 2 ? <p className="hint">Отметьте ещё хотя бы одну модель галочкой слева.</p> : (
              <table className="mm-tbl"><tbody>
                {compareModels(cmp, hw).map((r) => <tr key={r.label}><td>{r.label}</td>{r.values.map((v, i) => <td key={i}>{v}</td>)}</tr>)}
              </tbody></table>
            )}
          </div>
        )}
        <div className="mm-list">
          {shown.length === 0 && <p className="hint">Ничего не найдено.</p>}
          {shown.slice(0, 120).map((r) => {
            const x = r.info; const cp = x ? checkCompat(x, hw) : null; const open = openId === r.id;
            return (
            <div className="mm-row mm-col" key={r.id}>
              <div className="mm-line">
                <label className="mm-cmp" title="Сравнить (до 3 моделей)"><input type="checkbox" disabled={!x || (!cmp.includes(r.id) && cmp.length >= 3)} checked={cmp.includes(r.id)} onChange={() => setCmp((c) => (c.includes(r.id) ? c.filter((i) => i !== r.id) : [...c, r.id]))} /></label>
                <button className={`mm-star${fav.includes(r.id) ? " on" : ""}`} onClick={() => toggleFav(r.id)} title="В избранное">★</button>
                <div className="mm-info" onClick={() => x && setOpenId(open ? null : r.id)} style={{ cursor: x ? "pointer" : "default" }}>
                  <b>{r.name}</b>
                  <span>{r.kind === "cloud" ? "CLOUD" : "LOCAL"}{x ? ` · ${x.developer} · ≈${x.sizeGb} ГБ · ОЗУ ≈${ramNeeded(x)} ГБ · рус: ${RU_LABEL[x.ru]}` : r.size ? ` · ${fmtSize(r.size)}` : ""}{cp ? ` · ${cp.verdict === "ok" ? "✓ подходит" : cp.verdict === "tight" ? "⚠ впритык" : "✗ не потянет"}` : ""}</span>
                  <ProgressBar k={r.id} />
                </div>
                <div className="mm-act">
                  {r.id === model && <span className="badge">основная</span>}
                  {r.installed && r.id !== model && <button className="txt-btn" onClick={() => void useModel(r.id)}>Сделать основной</button>}
                  {!r.installed && prog?.key !== r.id && <button className="txt-btn on" disabled={!!working} onClick={() => void pull(r.id)}>Скачать</button>}
                  {prog?.key === r.id && <button className="txt-btn" onClick={() => void api.cancelPull()}>Отмена</button>}
                  {r.installed && r.kind === "local" && (delName === r.id
                    ? <><button className="txt-btn" onClick={() => { setDelName(null); void run("del", () => api.ollamaDelete(r.id), `Модель ${r.id} удалена.`); }}>Удалить?</button><button className="txt-btn" onClick={() => setDelName(null)}>Нет</button></>
                    : <button className="txt-btn" onClick={() => setDelName(r.id)}>Удалить</button>)}
                </div>
              </div>
              {open && x && cp && (
                <div className="mm-detail">
                  <p>{x.purpose}</p>
                  <table className="mm-tbl"><tbody>
                    <tr><td>Тег Ollama</td><td><code>{x.id}</code></td></tr>
                    <tr><td>Разработчик / семейство</td><td>{x.developer} · {x.family}</td></tr>
                    <tr><td>Параметры</td><td>{x.params}</td></tr>
                    <tr><td>Категория</td><td>{CATEGORY_LABEL[x.category]}</td></tr>
                    <tr><td>Возможности</td><td>{x.caps.join(", ")}</td></tr>
                    <tr><td>Размер загрузки</td><td>≈{x.sizeGb} ГБ</td></tr>
                    <tr><td>Оперативная память</td><td>≈{ramNeeded(x)} ГБ (оценка)</td></tr>
                    <tr><td>Движки</td><td>{x.engines.join(", ")}</td></tr>
                    <tr><td>Лицензия</td><td>{x.license}</td></tr>
                    <tr><td>Русский язык</td><td>{RU_LABEL[x.ru]}</td></tr>
                    <tr><td>Локальный запуск</td><td>да, без интернета после загрузки</td></tr>
                    <tr><td>Совместимость с вашим ПК</td><td className={`mm-v-${cp.verdict}`}>{cp.text}</td></tr>
                  </tbody></table>
                  <div className="row">
                    <button className="txt-btn" onClick={() => void openUrl(x.source)}>Страница модели</button>
                    {x.gguf && <button className="txt-btn" disabled={!!working} title="Официальный GGUF для llama.cpp" onClick={() => void run("gguf", () => api.ggufDownload(x.gguf!.url, x.gguf!.file, null), "Файл GGUF скачан и проверен.")}>Скачать GGUF (llama.cpp)</button>}
                  </div>
                </div>
              )}
            </div>);
          })}
        </div>
        <div className="row">
          <input placeholder="Другая модель из библиотеки Ollama, например qwen2.5:1.5b" value={custom} onChange={(e) => setCustom(e.target.value)} />
          <button className="txt-btn on" disabled={!custom.trim() || !!working} onClick={() => void pull(custom.trim())}>Скачать</button>
        </div>
        {prog && !rows.some((r) => r.id === prog.key) && !ggufs.some((g) => g.name === prog.key) && <ProgressBar k={prog.key} />}
      </div>

      <div className="dash-panel">
        <div className="dash-k">GGUF-файлы (загрузка с Hugging Face, проверка, импорт в Ollama, запуск в llama.cpp)</div>
        <div className="mm-gform">
          <select value={preset} onChange={(e) => { const i = Number(e.target.value); setPreset(i); setGUrl(GGUF_PRESETS[i].url); setGFile(GGUF_PRESETS[i].file); }}>
            {GGUF_PRESETS.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}
          </select>
          <input placeholder="Ссылка https://huggingface.co/…/resolve/main/файл.gguf" value={gUrl} onChange={(e) => setGUrl(e.target.value)} />
          <input placeholder="Имя файла (.gguf)" value={gFile} onChange={(e) => setGFile(e.target.value)} />
          <input placeholder="SHA-256 для проверки (необязательно)" value={gSha} onChange={(e) => setGSha(e.target.value)} />
          <div className="row">
            <button className="txt-btn on" disabled={!!working || !gUrl || !gFile} onClick={() => void run("gguf", () => api.ggufDownload(gUrl, gFile, gSha.trim() || null), "Файл скачан и проверен.")}>Скачать GGUF</button>
            {prog && ggufs.every((g) => g.name !== prog.key) && working === "gguf" && <button className="txt-btn" onClick={() => void api.ggufCancel()}>Отмена</button>}
          </div>
          {working === "gguf" && prog && <ProgressBar k={prog.key} />}
          <p className="hint">Свободно на диске: {free !== null ? fmtSize(free) : "неизвестно"}. Перед загрузкой проверяется, хватит ли места. Папка: {sys?.models_dir}</p>
        </div>
        {ggufs.length === 0 && <p className="hint">Скачанных GGUF-файлов пока нет.</p>}
        {ggufs.map((g) => (
          <div className="mm-row" key={g.name}>
            <div className="mm-info">
              <b>{g.name}</b>
              <span>{fmtSize(g.size)}{g.sha256 ? ` · SHA-256 ${g.sha256.slice(0, 12)}…` : ""}</span>
              <ProgressBar k={g.name} />
            </div>
            <div className="mm-act">
              <button className="txt-btn" disabled={!!working} onClick={() => void run("v", async () => setMsg(await api.ggufVerify(g.name)))}>Проверить</button>
              <button className="txt-btn" disabled={!!working || oll?.state !== "running"} title="Создать модель в Ollama из этого файла" onClick={() => void run("imp", () => api.ggufImport(g.name, ggufModelName(g.name)), `Импортировано в Ollama как ${ggufModelName(g.name)}.`)}>В Ollama</button>
              <button className="txt-btn" disabled={!!working || !llama?.exe} title={llama?.exe ? "Запустить локальный сервер llama.cpp" : "Сначала укажите llama-server.exe ниже"} onClick={() => void run("llama", async () => { const m = await api.llamacppStart(g.name); const cur = await api.settings(); await api.saveSettings({ ...cur, model: m }); }, "llama.cpp запущен и выбран основной моделью.")}>В llama.cpp</button>
              <button className="txt-btn" disabled={!!working} onClick={() => void run("gdel", () => api.ggufDelete(g.name), "Файл удалён.")}>Удалить</button>
            </div>
          </div>
        ))}
      </div>

      <div className="dash-panel">
        <div className="dash-k">Движок llama.cpp</div>
        <p className="hint">Скачайте сборку llama.cpp для Windows (в архиве есть llama-server.exe) с github.com/ggml-org/llama.cpp/releases и укажите путь. PRISM сам запускает и останавливает сервер на 127.0.0.1.</p>
        <input placeholder="Путь к llama-server.exe" value={exe} onChange={(e) => setExe(e.target.value)} />
        <div className="row">
          <input type="number" min={1024} max={65535} value={port} onChange={(e) => setPort(Number(e.target.value))} style={{ maxWidth: 110 }} />
          <input placeholder="Доп. аргументы, например -ngl 99" value={args} onChange={(e) => setArgs(e.target.value)} />
        </div>
        <div className="row">
          <button className="txt-btn on" onClick={() => void run("lset", () => api.llamacppSet(exe, port, args), "Настройки llama.cpp сохранены.")}>Сохранить</button>
          {llama?.running && <><span className="badge">работает: {llama.model}</span><button className="txt-btn" onClick={() => void run("lstop", () => api.llamacppStop(), "llama.cpp остановлен.")}>Остановить</button></>}
        </div>
      </div>
    </div>
  );
}
