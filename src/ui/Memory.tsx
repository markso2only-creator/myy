import { useEffect, useState } from "react";
import { api, MemoryItem } from "./api";

const KIND: Record<MemoryItem["kind"], string> = {
  fact: "Факт",
  preference: "Предпочтение",
  project: "Проект",
  decision: "Решение",
};

/** Панель долговременной памяти: просмотр, правка, удаление, ручное добавление. */
export default function Memory() {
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
