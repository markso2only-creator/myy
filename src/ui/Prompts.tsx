import { useMemo, useState } from "react";
import { addPrompt, BUILTIN_PROMPTS, filterPrompts, parsePrompts, PromptItem, PROMPTS_KEY, removePrompt } from "./lib";

const load = (): PromptItem[] => { try { return parsePrompts(localStorage.getItem(PROMPTS_KEY)); } catch { return []; } };
const save = (l: PromptItem[]) => { try { localStorage.setItem(PROMPTS_KEY, JSON.stringify(l)); } catch { /* хранилище недоступно */ } };

/** Библиотека шаблонов запросов: готовые и свои. «Использовать» вставляет текст в поле ввода чата. */
export default function Prompts({ onUse }: { onUse: (text: string) => void }) {
  const [own, setOwn] = useState<PromptItem[]>(load);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("all");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const all = useMemo(() => [...own, ...BUILTIN_PROMPTS], [own]);
  const cats = useMemo(() => ["all", ...Array.from(new Set(all.map((p) => p.cat)))], [all]);
  const shown = filterPrompts(all, q, cat);
  const update = (l: PromptItem[]) => { setOwn(l); save(l); };

  return (
    <div className="mm settings">
      <div className="dash-head"><h2>Шаблоны</h2></div>
      <div className="dash-panel">
        <div className="dash-k">Готовые запросы</div>
        <div className="row"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск по шаблонам…" aria-label="Поиск по шаблонам" /></div>
        <div className="row prompt-cats">
          {cats.map((c) => <button key={c} type="button" className={`txt-btn${cat === c ? " on" : ""}`} onClick={() => setCat(c)}>{c === "all" ? "Все" : c}</button>)}
        </div>
        {shown.length === 0 && <p className="hint">Ничего не найдено.</p>}
        <div className="prompt-grid">
          {shown.map((p) => (
            <div className="prompt-card" key={p.id}>
              <b>{p.title}</b>
              <span className="prompt-cat">{p.cat}</span>
              <p>{p.text.trim().slice(0, 120)}{p.text.trim().length > 120 ? "…" : ""}</p>
              <div className="row">
                <button type="button" className="send" onClick={() => onUse(p.text)}>Использовать</button>
                {p.own && <button type="button" className="txt-btn" onClick={() => update(removePrompt(own, p.id))}>Удалить</button>}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="dash-panel">
        <div className="dash-k">Свой шаблон</div>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Название" aria-label="Название шаблона" maxLength={80} />
        <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Текст запроса" aria-label="Текст шаблона" rows={4} />
        <div className="row">
          <button type="button" className="send" disabled={!title.trim() || !text.trim()} onClick={() => { update(addPrompt(own, title, text)); setTitle(""); setText(""); }}>Сохранить</button>
        </div>
        <p className="hint">Свои шаблоны хранятся только на этом компьютере (в данных приложения).</p>
      </div>
    </div>
  );
}
