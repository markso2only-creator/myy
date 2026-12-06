import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type SphereState = "idle" | "listening" | "thinking" | "speaking" | "error";

const log = (m: string) => invoke("log_line", { msg: m }).catch(() => {});

export default function Sphere() {
  const [state, setState] = useState<SphereState>("idle");
  const [ping, setPing] = useState(false);
  const [calm, setCalm] = useState(false);
  const idleTimer = useRef<number | undefined>(undefined);

  // Когда пользователь не взаимодействует со сферой 3 минуты, анимации замирают (меньше нагрузка на CPU/GPU).
  const wake = () => {
    setCalm(false);
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setCalm(true), 180_000);
  };
  useEffect(() => { wake(); return () => window.clearTimeout(idleTimer.current); }, []);
  useEffect(() => { wake(); }, [state]);

  useEffect(() => {
    const a = listen<SphereState>("sphere-state", (e) => setState(e.payload));
    const b = listen("sphere-click", () => {
      setPing(true);
      wake();
      setTimeout(() => setPing(false), 750);
    });
    return () => {
      a.then((f) => f());
      b.then((f) => f());
    };
  }, []);

  // Всё остальное (клик или перетаскивание) решает Rust: см. sphere_press.
  return (
    <div
      className="stage"
      onPointerEnter={wake}
      onPointerDown={(e) => {
        if (e.button === 0) invoke("sphere_press").catch((err) => log(`sphere_press: ${err}`));
      }}
    >
      <div className={`orb${ping ? " ping" : ""}`} data-state={state} data-calm={calm && state === "idle" ? "1" : "0"}>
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
