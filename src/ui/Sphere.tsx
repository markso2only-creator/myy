import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type SphereState = "idle" | "listening" | "thinking" | "speaking" | "error";

const log = (m: string) => invoke("log_line", { msg: m }).catch(() => {});

/** Через сколько без взаимодействия анимации замирают (экономия CPU/GPU). */
const CALM_MS = 180_000;

export default function Sphere() {
  const [state, setState] = useState<SphereState>("idle");
  const [ping, setPing] = useState(false);
  const [calm, setCalm] = useState(false);
  const [grab, setGrab] = useState(false);
  const [hidden, setHidden] = useState(typeof document !== "undefined" && document.hidden);
  const idleTimer = useRef<number | undefined>(undefined);
  const orbRef = useRef<HTMLDivElement>(null);
  const raf = useRef<number | undefined>(undefined);

  const wake = () => {
    setCalm(false);
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setCalm(true), CALM_MS);
  };
  useEffect(() => { wake(); return () => window.clearTimeout(idleTimer.current); }, []);
  useEffect(() => { wake(); }, [state]);

  // Окно скрыто или свёрнуто — анимации не нужны вообще.
  useEffect(() => {
    const onVis = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  useEffect(() => {
    const a = listen<SphereState>("sphere-state", (e) => setState(e.payload));
    const b = listen("sphere-click", () => {
      setPing(true);
      wake();
      setTimeout(() => setPing(false), 750);
    });
    // Rust сообщает об отпускании кнопки: во время системного перетаскивания pointerup в окно не приходит.
    const c = listen("sphere-release", () => setGrab(false));
    return () => {
      a.then((f) => f());
      b.then((f) => f());
      c.then((f) => f());
      if (raf.current !== undefined) cancelAnimationFrame(raf.current);
    };
  }, []);

  // Блик и свечение следят за курсором. Значения пишутся прямо в CSS-переменные (без перерисовки React),
  // не чаще одного раза за кадр, и только пока курсор над сферой.
  const setLook = (x: number, y: number) => {
    const el = orbRef.current;
    if (!el) return;
    el.style.setProperty("--px", x.toFixed(3));
    el.style.setProperty("--py", y.toFixed(3));
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width - 0.5) * 2));
    const y = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height - 0.5) * 2));
    if (raf.current !== undefined) cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => setLook(x, y));
  };
  const onLeave = () => {
    if (raf.current !== undefined) cancelAnimationFrame(raf.current);
    setLook(0, 0);
  };

  // Всё остальное (клик или перетаскивание) решает Rust: см. sphere_press.
  return (
    <div
      className="stage"
      onPointerEnter={wake}
      onPointerMove={onMove}
      onPointerLeave={onLeave}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        setGrab(true);
        wake();
        invoke("sphere_press").catch((err) => { setGrab(false); log(`sphere_press: ${err}`); });
      }}
    >
      <div
        ref={orbRef}
        className={`orb${ping ? " ping" : ""}`}
        data-state={state}
        data-grab={grab ? "1" : "0"}
        data-calm={(calm || hidden) && state === "idle" ? "1" : "0"}
        data-hidden={hidden ? "1" : "0"}
      >
        <div className="orb-floor" />
        <div className="orb-halo" />
        <div className="orb-ring" />
        <div className="orb-ring r2" />
        <div className="orb-body">
          <div className="orb-inner">
            <i className="wave w1" />
            <i className="wave w2" />
            <i className="wave w3" />
          </div>
          <div className="orb-edge" />
          <div className="orb-spec" />
          <div className="orb-spec2" />
        </div>
      </div>
    </div>
  );
}
