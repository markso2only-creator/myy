import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, PhysicalPosition } from "@tauri-apps/api/window";
import { readPrefs, WIDGET_KEY, WIDGET_POS } from "./widgetPrefs";

export default function Widget() {
  const [prefs, setPrefs] = useState(() => readPrefs(localStorage.getItem(WIDGET_KEY)));
  const [now, setNow] = useState(new Date());
  const [stats, setStats] = useState<[number, number] | null>(null);

  useEffect(() => {
    const win = getCurrentWindow();
    try {
      const p = JSON.parse(localStorage.getItem(WIDGET_POS) ?? "null");
      if (p) void win.setPosition(new PhysicalPosition(p.x, p.y));
    } catch { /* положение по умолчанию */ }
    const moved = win.onMoved((e) => localStorage.setItem(WIDGET_POS, JSON.stringify(e.payload)));
    const onStore = () => setPrefs(readPrefs(localStorage.getItem(WIDGET_KEY)));
    window.addEventListener("storage", onStore);
    return () => { void moved.then((f) => f()); window.removeEventListener("storage", onStore); };
  }, []);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      setNow(new Date());
      if (!prefs.compact) invoke<[number, number]>("widget_stats").then(setStats).catch(() => {});
    };
    tick();
    const t = setInterval(tick, prefs.compact ? 5000 : 3000);
    return () => clearInterval(t);
  }, [prefs.compact]);

  return (
    <div className="widget" style={{ opacity: prefs.opacity / 100 }} onPointerDown={() => void getCurrentWindow().startDragging()}>
      <div className="widget-time">{now.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</div>
      <div className="widget-date">{now.toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" })}</div>
      {!prefs.compact && stats && ["ЦП", "ОЗУ"].map((n, i) => (
        <div className="widget-row" key={n}><span>{n}</span><progress max={100} value={stats[i]} /><span>{stats[i]}%</span></div>
      ))}
    </div>
  );
}
