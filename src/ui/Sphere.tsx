import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type SphereState = "idle" | "listening" | "thinking" | "speaking" | "error";

const log = (m: string) => invoke("log_line", { msg: m }).catch(() => {});

export default function Sphere() {
  const [state, setState] = useState<SphereState>("idle");
  const [ping, setPing] = useState(false);

  useEffect(() => {
    const a = listen<SphereState>("sphere-state", (e) => setState(e.payload));
    const b = listen("sphere-click", () => {
      setPing(true);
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
      onPointerDown={(e) => {
        if (e.button === 0) invoke("sphere_press").catch((err) => log(`sphere_press: ${err}`));
      }}
    >
      <div className={`orb${ping ? " ping" : ""}`} data-state={state}>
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
