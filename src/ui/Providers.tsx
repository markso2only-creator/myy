import { useCallback, useEffect, useState } from "react";
import { api, ProviderInfo } from "./api";

// Адреса проверены по документации провайдеров; список моделей всегда берётся у самого провайдера.
const PRESETS = [
  { name: "OpenAI", url: "https://api.openai.com/v1" },
  { name: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { name: "Groq", url: "https://api.groq.com/openai/v1" },
  { name: "DeepSeek", url: "https://api.deepseek.com/v1" },
  { name: "Mistral", url: "https://api.mistral.ai/v1" },
  { name: "Qwen (Alibaba Cloud, Сингапур)", url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" },
  { name: "Qwen (Alibaba Cloud, США)", url: "https://dashscope-us.aliyuncs.com/compatible-mode/v1" },
  { name: "Qwen (Alibaba Cloud, Китай)", url: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
  { name: "Together AI", url: "https://api.together.xyz/v1" },
  { name: "Google Gemini", url: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { name: "LM Studio (локально)", url: "http://localhost:1234/v1" },
  { name: "Свой адрес", url: "" },
];

const notify = () => window.dispatchEvent(new Event("prism-providers"));

export default function Providers() {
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
  const [agree, setAgree] = useState(false);
  const [manual, setManual] = useState("");

  const load = useCallback(() => api.providersList().then(setList).catch((e) => setMsg(String(e))), []);
  useEffect(() => { void load(); }, [load]);

  const isLocalUrl = url.startsWith("http://");

  const add = async () => {
    setMsg("");
    try {
      await api.providerSave(null, name, url, key, isLocalUrl || agree);
      setKey(""); setAgree(false);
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

  const check = async (p: ProviderInfo) => {
    setMsg("Проверяю подключение…");
    try {
      const r = await api.providerTest(p.id);
      setMsg(`Подключение работает: ключ принят, моделей у провайдера — ${r.models}, ответ за ${r.ms} мс. Эта проверка не тратит деньги.`);
    } catch (e) { setMsg(String(e)); }
  };

  const toggleConsent = async (p: ProviderInfo) => {
    try { await api.providerSetConsent(p.id, !p.consent); await load(); notify(); }
    catch (e) { setMsg(String(e)); }
  };

  const addManual = () => {
    const m = manual.trim();
    if (!m) return;
    setChosen(new Set([...chosen, m])); setManual("");
    setModels((prev) => (prev.includes(m) ? prev : [m, ...prev]));
  };

  const remove = async (p: ProviderInfo) => {
    try { await api.providerDelete(p.id); setOpen(null); await load(); notify(); }
    catch (e) { setMsg(String(e)); }
  };

  const shown = models.filter((m) => m.toLowerCase().includes(q.toLowerCase())).slice(0, 200);

  return (
    <div className="settings-block">
      <label>Облачные провайдеры (свои API-ключи)</label>
      <p className="hint">Ключ хранится в Диспетчере учётных данных Windows, не в файлах. При выборе облачной модели текст ваших сообщений уходит этому провайдеру. Облачные запросы могут быть платными — условия и цены смотрите у провайдера; PRISM не берёт плату и не знает ваш тариф. Локальные модели работают без интернета.</p>

      {list.map((p) => (
        <div className="prov" key={p.id}>
          <div className="prov-head">
            <b>{p.name}</b>
            <span className="prov-url">{p.base_url}</span>
            <span className={`badge${p.has_key ? "" : " warn"}`}>{p.has_key ? "ключ сохранён" : "нет ключа"}</span>
            {!p.local && <span className={`badge${p.consent ? "" : " warn"}`}>{p.consent ? "отправка разрешена" : "отправка запрещена"}</span>}
          </div>
          <div className="row">
            <button type="button" className="txt-btn" onClick={() => void check(p)}>Проверить</button>
            {!p.local && <button type="button" className="txt-btn" onClick={() => void toggleConsent(p)}>{p.consent ? "Запретить отправку" : "Разрешить отправку"}</button>}
            <button type="button" className={`txt-btn${open === p.id ? " on" : ""}`} onClick={() => void showModels(p)}>Модели ({p.enabled.length})</button>
            <button type="button" className="txt-btn" onClick={() => void remove(p)}>Удалить</button>
          </div>
          {open === p.id && (
            <div className="prov-models">
              <div className="row">
                <input type="password" placeholder="Новый ключ (если нужно заменить)" value={newKey} onChange={(e) => setNewKey(e.target.value)} />
                <button type="button" className="txt-btn" disabled={!newKey.trim()} onClick={() => void updateKey(p)}>Сохранить ключ</button>
              </div>
              <div className="row">
                <input placeholder="Своё имя модели (если провайдер не отдаёт список), например qwen-plus" value={manual} onChange={(e) => setManual(e.target.value)} />
                <button type="button" className="txt-btn" disabled={!manual.trim()} onClick={addManual}>Добавить имя</button>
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
        {!isLocalUrl && (
          <label className="check">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            Разрешаю отправлять мои сообщения этому провайдеру и понимаю, что запросы могут быть платными
          </label>
        )}
        <button type="button" className="txt-btn on" onClick={() => void add()}>Добавить провайдера</button>
      </div>
      {msg && <p className="hint">{msg}</p>}
    </div>
  );
}
