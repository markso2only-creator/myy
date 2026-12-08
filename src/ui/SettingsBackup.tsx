import { useState } from "react";
import { canUndo, deleteProfile, exportSettings, importSettings, profiles, saveProfile, undoImport } from "./settingsIO";
import { applyTheme } from "./theme";

export default function SettingsBackup({ onChanged }: { onChanged: () => void }) {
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
