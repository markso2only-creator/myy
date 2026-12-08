import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, PhysicalPosition, PhysicalSize } from "@tauri-apps/api/window";
import { collapsedRect, expandedRect, Rect } from "./sphereLayout";

// Чат в сфере грузится только при первом раскрытии: в покое сфера остаётся лёгкой.
const SpherePanel = lazy(() => import("./SpherePanel"));

export type SphereState = "idle" | "listening" | "thinking" | "speaking" | "error";

const log = (m: string) => invoke("log_line", { msg: m }).catch(() => {});

/** Через сколько без взаимодействия анимации замирают (экономия CPU/GPU). */
const CALM_MS = 180_000;

export default function Sphere() {
  const [state, setState] = useState<SphereState>("idle");
  const [ping, setPing] = useState(false);
  const [calm, setCalm] = useState(false);
  const [grab, setGrab] = useState(false);
  const [open, setOpen] = useState(false);   // окно развёрнуто
  const [shown, setShown] = useState(false);  // панель показана (после изменения размера окна)
  const openRef = useRef(false);
  const busyResize = useRef(false);
  const [hidden, setHidden] = useState(typeof document !== "undefined" && document.hidden);
  const idleTimer = useRef<number | undefined>(undefined);
  const orbRef = useRef<HTMLDivElement>(null);
  const raf = useRef<number | undefined>(undefined);

  const wake = () => {
    setCalm(false);
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setCalm(true), CALM_MS);
  };
  const rectOf = async (): Promise<{ r: Rect; sf: number }> => {
    const w = getCurrentWindow();
    const [p, z, sf] = await Promise.all([w.outerPosition(), w.outerSize(), w.scaleFactor()]);
    return { r: { x: p.x, y: p.y, w: z.width, h: z.height }, sf };
  };
  const apply = async (r: Rect) => {
    const w = getCurrentWindow();
    await w.setSize(new PhysicalSize(r.w, r.h));
    await w.setPosition(new PhysicalPosition(r.x, r.y));
  };
  const expand = useCallback(async () => {
    if (busyResize.current || openRef.current) return;
    busyResize.current = true;
    try {
      const { r, sf } = await rectOf();
      await apply(expandedRect(r, sf));
      await invoke("sphere_drag_finished").catch(() => {}); // вернёт окно в рабочую область монитора
      openRef.current = true; setOpen(true); setShown(true);
    } catch (e) { log(`expand: ${e}`); } finally { busyResize.current = false; }
  }, []);
  const collapse = useCallback(async () => {
    if (busyResize.current || !openRef.current) return;
    busyResize.current = true;
    try {
      setShown(false);
      const { r, sf } = await rectOf();
      await apply(collapsedRect(r, sf));
      openRef.current = false; setOpen(false);
      await invoke("sphere_drag_finished").catch(() => {});
    } catch (e) { log(`collapse: ${e}`); } finally { busyResize.current = false; }
  }, []);
  const toggle = useCallback(() => { void (openRef.current ? collapse() : expand()); }, [expand, collapse]);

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
      toggle();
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
  const plain = <div className="sq-row"><div className="sq-orb">{orb}</div></div>;
  return (
    <div className={`sq${open ? " open" : ""}`}>
      {open && shown ? (
        <Suspense fallback={plain}><SpherePanel orb={orb} onClose={() => void collapse()} /></Suspense>
      ) : plain}
    </div>
  );
}
