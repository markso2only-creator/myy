import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import Planet3D, { Palette } from "./Planet3D";
import { getLite } from "./theme";

export type SphereState = "idle" | "listening" | "thinking" | "speaking" | "error";

const log = (m: string) => invoke("log_line", { msg: m }).catch(() => {});

/** Через сколько без взаимодействия анимации замирают (экономия CPU/GPU). */
const CALM_MS = 180_000;

// Энергия 3D-шара по состоянию и красная палитра для ошибки.
const ORB_ENERGY: Record<string, number> = { idle: 0, listening: 0.7, thinking: 0.55, speaking: 0.45, error: 0.9 };
const RED: Palette = { c1: [0.9, 0.16, 0.2], c2: [1, 0.46, 0.4], hi: [1, 0.72, 0.66] };

export default function Sphere() {
  const [state, setState] = useState<SphereState>("idle");
  const [ping, setPing] = useState(false);
  const [calm, setCalm] = useState(false);
  const [grab, setGrab] = useState(false);
  const [glOk, setGlOk] = useState(() => !getLite()); // false — лёгкий режим или нет WebGL: прежняя CSS-сфера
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
  const orb = (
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
        className={`orb${ping ? " ping" : ""}${glOk ? " orb-3d" : ""}`}
        data-state={state}
        data-grab={grab ? "1" : "0"}
        data-calm={(calm || hidden) && state === "idle" ? "1" : "0"}
        data-hidden={hidden ? "1" : "0"}
      >
        <div className="orb-floor" />
        <div className="orb-halo" />
        <div className="orb-ring" />
        <div className="orb-ring r2" />
        {glOk && (
          <Planet3D
            className="orb-gl" w={144} h={144} radius={0.43} ring={false} interactive={false} fps={24}
            energy={ORB_ENERGY[state]} palette={state === "error" ? RED : { c1: [0.20, 0.34, 0.43], c2: [0.38, 0.61, 0.68], hi: [0.70, 0.86, 0.88] }}
            active={!hidden && (state !== "idle" || !calm)} onFail={() => setGlOk(false)}
          />
        )}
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
  return orb;
}
