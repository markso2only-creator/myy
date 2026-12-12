import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import Sphere from "./ui/Sphere";
import { initTheme } from "./ui/theme";
import "./ui/styles.css";
import Widget from "./ui/Widget";
import { readPrefs, WIDGET_KEY, rippleGeometry, RIPPLE_SELECTOR } from "./ui/lib";

// Окну сферы код чата не нужен: он грузится только в полном окне.
const Chat = React.lazy(() => import("./ui/Chat"));
const QuickChat = React.lazy(() => import("./ui/QuickChat"));


const report = (m: string) => invoke("log_line", { msg: m }).catch(() => {});
window.addEventListener("error", (e) => report(`window error: ${e.message}`));
window.addEventListener("unhandledrejection", (e) => report(`unhandled: ${String(e.reason)}`));

// Вместо пустого окна показываем текст ошибки (и пишем её в лог).
class Boundary extends React.Component<{ children: React.ReactNode }, { err: string | null }> {
  state = { err: null as string | null };
  static getDerivedStateFromError(e: unknown) {
    const text = e instanceof Error ? `${e.name}: ${e.message}\n${(e.stack ?? "").split("\n").slice(0, 8).join("\n")}` : String(e);
    return { err: text };
  }
  componentDidCatch(e: unknown) {
    report(`render error: ${e instanceof Error ? e.stack : e}`);
  }
  render() {
    return this.state.err ? <pre className="fatal">{"Ошибка интерфейса:\n" + this.state.err}</pre> : this.props.children;
  }
}

const label = getCurrentWindow().label;
document.body.dataset.window = label;
initTheme();
// Волна от нажатия на кнопках: одно делегированное событие, без опроса; не в лёгком режиме и не при «уменьшении движения».
if (label !== "sphere") {
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  document.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || reduced?.matches || document.documentElement.classList.contains("lite")) return;
    const el = (e.target as Element | null)?.closest?.(RIPPLE_SELECTOR) as HTMLElement | null;
    if (!el || (el as HTMLButtonElement).disabled) return;
    const g = rippleGeometry(el.getBoundingClientRect(), e.clientX, e.clientY);
    const dot = document.createElement("span");
    dot.className = "rip";
    dot.style.cssText = `width:${g.size}px;height:${g.size}px;left:${g.left}px;top:${g.top}px`;
    el.appendChild(dot);
    dot.addEventListener("animationend", () => dot.remove(), { once: true });
  }, { passive: true });
}
// Виджет восстанавливается при запуске вместе со сферой.
if (label === "sphere" && readPrefs(localStorage.getItem(WIDGET_KEY)).on) void invoke("widget_show", { on: true });

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <Boundary><React.Suspense fallback={null}>{label === "full" ? <Chat /> : label === "widget" ? <Widget /> : label === "quick" ? <QuickChat /> : <Sphere />}</React.Suspense></Boundary>
  </React.StrictMode>
);

// Сведения о сборке подставляет vite.config.ts (define). Раньше это объявление лежало в src/build-env.d.ts.
declare global {
  const __BUILD_INFO__: { version: string; commit: string; run: string; buildId: string };
}
