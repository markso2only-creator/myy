import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { readPrefs, WidgetPrefs, WIDGET_KEY, WIDGET_POS } from "./widgetPrefs";

export default function WidgetSettings() {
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
