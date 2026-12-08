import { useEffect, useRef } from "react";
import { FRAG, VERT } from "./planetShader";
import { parseColor, shouldAnimate, stepEnergy, Rgb } from "./planetUtil";
import { getLite } from "./theme";

const W = 360, H = 280;       // размер в CSS-пикселях
const FPS = 30;               // 30 кадров/с достаточно для медленного вращения и вдвое дешевле 60

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { gl.deleteShader(s); return null; }
  return s;
}

function readColors(): { c1: Rgb; c2: Rgb; hi: Rgb; light: number } {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n);
  return {
    c1: parseColor(v("--g1"), [0.18, 0.42, 1.0]),
    c2: parseColor(v("--g2"), [0.40, 0.72, 1.0]),
    hi: parseColor(v("--hi"), [0.56, 0.83, 1.0]),
    light: document.documentElement.classList.contains("light") ? 1 : 0,
  };
}

/**
 * Реалистичная 3D-планета на WebGL. Рендерит только пока окно видно и в фокусе (иначе кадр замирает),
 * в лёгком режиме и при «уменьшении движения» рисует один статичный кадр. Нет WebGL — вызывает onFail,
 * и родитель показывает прежнюю CSS-планету.
 */
export default function Planet3D({ busy = false, onFail }: { busy?: boolean; onFail?: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const pulse = useRef(0);
  const failRef = useRef(onFail);
  failRef.current = onFail;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, getLite() ? 1 : 2);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "low-power", preserveDrawingBuffer: false }) as WebGLRenderingContext | null;
    const fail = () => failRef.current?.();
    if (!gl) { fail(); return; }
    const vs = compile(gl, gl.VERTEX_SHADER, VERT), fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    const prog = gl.createProgram();
    if (!vs || !fs || !prog) { fail(); return; }
    gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { fail(); return; }
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); // один большой треугольник
    const loc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const U = (n: string) => gl.getUniformLocation(prog, n);
    const u = { res: U("uRes"), time: U("uTime"), c1: U("uC1"), c2: U("uC2"), hi: U("uHi"), energy: U("uEnergy"), tilt: U("uTilt"), light: U("uLight") };
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);

    let colors = readColors();
    let t = 3.0, energy = 0, last = 0, raf = 0, running = false, lost = false;
    const tilt = { x: 0, y: 0, tx: 0, ty: 0 };
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");

    const draw = () => {
      if (lost) return;
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(u.res, canvas.width, canvas.height);
      gl.uniform1f(u.time, t);
      gl.uniform3f(u.c1, ...colors.c1); gl.uniform3f(u.c2, ...colors.c2); gl.uniform3f(u.hi, ...colors.hi);
      gl.uniform1f(u.energy, energy);
      gl.uniform2f(u.tilt, tilt.x, tilt.y);
      gl.uniform1f(u.light, colors.light);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const frame = (now: number) => {
      raf = 0;
      if (!running) return;
      if (now - last >= 1000 / FPS - 2) {
        const dt = Math.min(0.1, last ? (now - last) / 1000 : 0.033);
        last = now;
        const target = Math.max(busyRef.current ? 0.55 : 0, pulse.current);
        pulse.current = Math.max(0, pulse.current - dt * 0.9);
        energy = stepEnergy(energy, target, dt);
        t += dt * (1 + 2.5 * energy);
        tilt.x += (tilt.tx - tilt.x) * Math.min(1, dt * 4);
        tilt.y += (tilt.ty - tilt.y) * Math.min(1, dt * 4);
        draw();
      }
      raf = requestAnimationFrame(frame);
    };

    const sync = () => {
      const want = shouldAnimate({ lite: getLite(), reduced: !!mq?.matches, visible: document.visibilityState === "visible", focused: document.hasFocus() });
      if (want && !running) { running = true; last = 0; raf = requestAnimationFrame(frame); }
      else if (!want) { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; draw(); } // один статичный кадр
    };

    const onMove = (e: PointerEvent) => {
      if (!running) return;
      tilt.tx = (e.clientX / window.innerWidth - 0.5) * 0.9;
      tilt.ty = (e.clientY / window.innerHeight - 0.5) * 0.9;
    };
    const onClick = () => { pulse.current = 1; if (!running) { energy = 0.8; draw(); } };
    const onLost = (e: Event) => { e.preventDefault(); lost = true; if (raf) cancelAnimationFrame(raf); raf = 0; };
    const onRestored = () => { location.reload(); }; // самый надёжный способ восстановить GL-контекст

    // смена темы меняет CSS-переменные на <html>: перечитываем цвета (редкое событие, не опрос)
    const mo = new MutationObserver(() => { colors = readColors(); if (!running) draw(); sync(); });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });

    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("storage", sync);
    canvas.addEventListener("click", onClick);
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    sync();

    return () => {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      mo.disconnect();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("storage", sync);
      canvas.removeEventListener("click", onClick);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      gl.deleteProgram(prog); gl.deleteShader(vs); gl.deleteShader(fs); gl.deleteBuffer(buf);
      if (!canvas.isConnected) gl.getExtension("WEBGL_lose_context")?.loseContext(); // окно снято с экрана: освобождаем видеопамять сразу
    };
  }, []);

  return <canvas ref={ref} className="planet3d" width={W} height={H} style={{ width: W, height: H }} aria-hidden="true" />;
}
