import { CSSProperties, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Gen, localTheme, parseGen } from "./themeGen";
import { applyGen, genTheme, getGen, getThemeId, setTheme, themeVars } from "./theme";

const SAVED = "prism.gen.saved";
const load = (): Gen[] => {
  try { return (JSON.parse(localStorage.getItem(SAVED) ?? "[]") as unknown[]).map((x) => parseGen(JSON.stringify(x))); } catch { return []; }
};

export default function ThemeGenerator({ onChanged }: { onChanged: () => void }) {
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
