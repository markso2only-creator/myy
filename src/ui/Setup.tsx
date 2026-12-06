import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, OllamaStatus, SystemInfo } from "./api";

const GB = 1e9;
const fmt = (b: number) => (b >= GB ? `${(b / GB).toFixed(1)} ГБ` : `${Math.round(b / 1e6)} МБ`);

// Подбор по объёму оперативной памяти; размеры приблизительные (ГБ). Видеокарта не определяется автоматически.
const TIERS: { max: number; label: string; models: { name: string; gb: number; why: string }[] }[] = [
  { max: 6, label: "компактный ПК", models: [
    { name: "qwen3:0.6b", gb: 0.5, why: "самая быстрая, русский приемлемый" },
    { name: "qwen2.5:0.5b", gb: 0.4, why: "минимальные требования" },
    { name: "gemma3:270m", gb: 0.3, why: "сверхлёгкая, простые ответы" } ] },
  { max: 12, label: "обычный ПК", models: [
    { name: "qwen2.5:1.5b", gb: 1, why: "быстрая, хорошо понимает русский" },
    { name: "qwen3:1.7b", gb: 1.4, why: "лучше рассуждает" },
    { name: "gemma3:1b", gb: 0.82, why: "лёгкая модель Google, много языков" } ] },
  { max: 24, label: "мощный ПК", models: [
    { name: "qwen2.5:3b", gb: 1.9, why: "умнее, остаётся быстрой" },
    { name: "qwen3:4b", gb: 2.5, why: "сильные рассуждения" },
    { name: "gemma3:4b", gb: 3.3, why: "качественный русский" } ] },
  { max: Infinity, label: "очень мощный ПК", models: [
    { name: "qwen2.5:7b", gb: 4.7, why: "заметно умнее малых моделей" },
    { name: "llama3.1:8b", gb: 4.9, why: "сильная универсальная" },
    { name: "qwen3:4b", gb: 2.5, why: "быстрее, если важна скорость" } ] },
];

interface Prog { file: string; phase: string; total: number; completed: number; speed: number }

export default function Setup({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(0);
  const [sys, setSys] = useState<SystemInfo | null>(null);
  const [oll, setOll] = useState<OllamaStatus | null>(null);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState("");
  const [prog, setProg] = useState<Prog | null>(null);
  const [msg, setMsg] = useState("");
  const [done, setDone] = useState("");

  const refresh = useCallback(async () => {
    const [a, b] = await Promise.allSettled([api.systemInfo(), api.status()]);
    if (a.status === "fulfilled") setSys(a.value);
    if (b.status === "fulfilled") setOll(b.value);
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    const u1 = listen<Prog & { speed_bps?: number }>("gguf-progress", (e) => setProg({ ...e.payload, speed: e.payload.speed_bps ?? 0 }));
    const u2 = listen<{ name: string; status: string; total: number; completed: number }>("pull-progress", (e) =>
      setProg({ file: e.payload.name, phase: "download", total: e.payload.total, completed: e.payload.completed, speed: 0 }));
    return () => { void u1.then((f) => f()); void u2.then((f) => f()); };
  }, []);

  const ramGb = sys ? sys.ram_total / GB : 0;
  const tier = TIERS.find((t) => ramGb < t.max) ?? TIERS[1];
  const free = sys?.models_dir_free ?? null;
  const fits = (gb: number) => free === null || free >= gb * GB * 1.2;
  useEffect(() => {
    if (!pick && sys) { const m = tier.models.find((x) => fits(x.gb)); if (m) setPick(m.name); }
  }, [sys]); // eslint-disable-line react-hooks/exhaustive-deps

  const finish = async (skipped: boolean) => {
    await api.setupSet(true).catch(() => {});
    if (skipped) setMsg("");
    onClose();
  };

  const run = async (label: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(label); setMsg("");
    try { await fn(); if (ok) setMsg(ok); }
    catch (e) { setMsg(String(e)); }
    finally { setBusy(""); setProg(null); await refresh(); }
  };

  const download = () => run("pull", async () => {
    await api.pull(pick);
    const cur = await api.settings();
    await api.saveSettings({ ...cur, model: pick });
    api.warmup().catch(() => {});
    setDone(pick);
    setStep(3);
  });

  const pct = prog && prog.total > 0 ? Math.min(100, Math.round((prog.completed / prog.total) * 100)) : 0;
  const bar = prog && (
    <div className="mm-prog"><div className="mm-bar"><div style={{ width: `${pct}%` }} /></div>
      <span>{prog.phase === "install" ? "идёт установка Ollama, следуйте окну установщика…" : `${pct}% · ${fmt(prog.completed)} из ${fmt(prog.total)}${prog.speed ? ` · ${(prog.speed / 1e6).toFixed(1)} МБ/с` : ""}`}</span></div>
  );

  const installed = oll?.models ?? [];

  return (
    <div className="setup-back">
      <div className="setup-card" role="dialog" aria-label="Первоначальная настройка">
        <div className="setup-dots">{[0, 1, 2, 3].map((i) => <i key={i} className={i === step ? "on" : i < step ? "past" : ""} />)}</div>

        {step === 0 && (
          <>
            <h2>Добро пожаловать в PRISM</h2>
            <p>Мастер проверит компьютер, поможет подключить локальную нейросеть и подберёт модель по мощности ПК. Это займёт пару минут.</p>
            <p className="hint">Ничего не скачивается и не устанавливается без вашего нажатия на соответствующую кнопку. Настройку можно пропустить и открыть позже: Настройки → «Мастер первого запуска».</p>
            <div className="row"><button className="txt-btn on" onClick={() => setStep(1)}>Начать</button><button className="txt-btn" onClick={() => void finish(true)}>Пропустить</button></div>
          </>
        )}

        {step === 1 && (
          <>
            <h2>Ваш компьютер</h2>
            {sys ? (
              <ul className="setup-list">
                <li><b>Оперативная память:</b> {ramGb.toFixed(1)} ГБ</li>
                <li><b>Процессор:</b> {sys.cpu || "не определён"} ({sys.cores} потоков)</li>
                <li><b>Свободно на диске моделей:</b> {free !== null ? fmt(free) : "неизвестно"}</li>
              </ul>
            ) : <p className="hint">Проверяю…</p>}
            <h3>Локальный движок Ollama</h3>
            {oll?.state === "running" && <p>✓ Ollama запущена{oll.version ? ` (версия ${oll.version})` : ""}.</p>}
            {oll?.state === "not_running" && <><p>Ollama установлена, но не запущена.</p><button className="txt-btn on" disabled={!!busy} onClick={() => void run("start", () => api.startOllama(), "Ollama запускается — через несколько секунд нажмите «Проверить снова».")}>Запустить Ollama</button></>}
            {oll?.state === "not_installed" && (
              <>
                <p>Ollama не найдена. Она нужна для локальных моделей без интернета.</p>
                <p className="hint">Кнопка скачает официальный установщик с ollama.com (около 1 ГБ) и запустит его в обычном окне Windows; права администратора не требуются, нужно около 4 ГБ свободного места.</p>
                <div className="row">
                  <button className="txt-btn on" disabled={!!busy} onClick={() => void run("inst", () => api.installOllama(), "Установка завершена.")}>Установить Ollama</button>
                  {busy === "inst" && <button className="txt-btn" onClick={() => void api.ggufCancel()}>Отмена</button>}
                  <button className="txt-btn" onClick={() => void openUrl("https://ollama.com/download")}>Открыть страницу загрузки</button>
                </div>
              </>
            )}
            {busy === "inst" && bar}
            {msg && <p className="hint">{msg}</p>}
            <div className="row">
              <button className="txt-btn" onClick={() => void refresh()}>Проверить снова</button>
              <button className="txt-btn on" onClick={() => setStep(2)}>Далее</button>
              <button className="txt-btn" onClick={() => void finish(true)}>Пропустить мастер</button>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <h2>Модель для вашего ПК</h2>
            {installed.length > 0 && <p className="hint">Уже установлено моделей: {installed.length}. Можно оставить текущую и нажать «Далее».</p>}
            <p>Для {tier.label} ({ramGb.toFixed(0)} ГБ ОЗУ) подойдут:</p>
            <div className="setup-models">
              {tier.models.map((m, i) => (
                <label key={m.name} className={`setup-model${pick === m.name ? " on" : ""}${fits(m.gb) ? "" : " off"}`}>
                  <input type="radio" name="m" checked={pick === m.name} disabled={!fits(m.gb)} onChange={() => setPick(m.name)} />
                  <span><b>{m.name}</b>{i === 0 && <em> рекомендуем</em>} · ~{m.gb} ГБ<br /><small>{m.why}{fits(m.gb) ? "" : " · не хватает места на диске"}</small></span>
                </label>
              ))}
            </div>
            <p className="hint">Видеокарта не определяется автоматически: если ответы окажутся медленными, выберите модель поменьше в разделе «Модели». Модель скачивается по вашей кнопке.</p>
            {busy === "pull" && bar}
            {msg && <p className="hint">{msg}</p>}
            <div className="row">
              <button className="txt-btn on" disabled={!pick || !!busy || oll?.state !== "running"} onClick={() => void download()}>Скачать выбранную</button>
              {busy === "pull" && <button className="txt-btn" onClick={() => void api.cancelPull()}>Отмена</button>}
              <button className="txt-btn" disabled={!!busy} onClick={() => setStep(3)}>Далее</button>
              <button className="txt-btn" onClick={() => void finish(true)}>Пропустить мастер</button>
            </div>
            {oll?.state !== "running" && <p className="hint">Для скачивания нужна запущенная Ollama (предыдущий шаг).</p>}
          </>
        )}

        {step === 3 && (
          <>
            <h2>Готово</h2>
            <p>{done ? `Модель ${done} скачана и выбрана основной.` : "Настройка завершена."} Вы всегда можете сменить модель в разделе «Модели», а мастер открыть заново в настройках.</p>
            <div className="row"><button className="txt-btn on" onClick={() => void finish(false)}>Начать работу</button></div>
          </>
        )}
      </div>
    </div>
  );
}
