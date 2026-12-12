import { useEffect, useRef } from "react";
import { FRAG, GLASS_FRAG, VERT, glassHue, parseColor, shouldAnimate, stepEnergy, Rgb } from "./lib";
import { getLite } from "./theme";

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { gl.deleteShader(s); return null; }
  return s;
}

export interface Palette { c1: Rgb; c2: Rgb; hi: Rgb }

function readColors(): Palette & { light: number } {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(n);
  return {
    c1: parseColor(v("--g1"), [0.18, 0.42, 1.0]),
    c2: parseColor(v("--g2"), [0.40, 0.72, 1.0]),
    hi: parseColor(v("--hi"), [0.56, 0.83, 1.0]),
    light: document.documentElement.classList.contains("light") ? 1 : 0,
  };
}

interface Props {
  busy?: boolean;
  onFail?: () => void;
  w?: number; h?: number;          // размер в CSS-пикселях
  radius?: number;                 // радиус сферы в долях высоты холста
  ring?: boolean;                  // кольцо
  interactive?: boolean;           // вращение мышью и клик-импульс
  energy?: number;                 // внешняя «энергия» (состояние сферы); перекрывает busy
  palette?: Palette | null;        // свои цвета вместо темы (например, красный для ошибки)
  active?: boolean;                // внешнее разрешение анимации (для окна сферы, которое никогда не в фокусе)
  fps?: number;
  look?: "planet" | "glass";       // вид: планета с кольцом или стеклянный шар
  className?: string;
}

/**
 * Реалистичная 3D-планета на WebGL: рельеф, облака с тенью, кольцо, блик, стеклянная кромка, атмосфера.
 * Тянется мышью (вращение с инерцией). Рендерит только пока окно видно и активно, в лёгком режиме и при
 * «уменьшении движения» рисует один статичный кадр. Нет WebGL — вызывает onFail (родитель покажет запасной вариант).
 */
export default function Planet3D({ busy = false, onFail, w = 360, h = 360, radius = 0.265, ring = true, interactive = false, energy, palette = null, active, fps = 30, look = "planet", className = "planet3d" }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ busy, energy, palette, active });
  live.current = { busy, energy, palette, active };
  const pulse = useRef(0);
  const failRef = useRef(onFail);
  failRef.current = onFail;
  const poke = useRef<() => void>(() => {});

  useEffect(() => { poke.current(); }, [busy, energy, palette, active]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, getLite() ? 1 : 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: "low-power", preserveDrawingBuffer: false }) as WebGLRenderingContext | null;
    const fail = () => failRef.current?.();
    if (!gl) { fail(); return; }
    const vs = compile(gl, gl.VERTEX_SHADER, VERT), fs = compile(gl, gl.FRAGMENT_SHADER, look === "glass" ? GLASS_FRAG : FRAG);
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
    const u = { res: U("uRes"), time: U("uTime"), spin: U("uSpin"), c1: U("uC1"), c2: U("uC2"), hi: U("uHi"), energy: U("uEnergy"), tilt: U("uTilt"), light: U("uLight"), rot: U("uRot"), ring: U("uRing"), r: U("uR"), tex: U("uTex"), hue: U("uHue") };
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);

    // Стеклянный шар: кадр-образец как текстура (загружается один раз; до загрузки рисуется прозрачный кадр).
    let texReady = false;
    const tex = look === "glass" ? gl.createTexture() : null;
    let img: HTMLImageElement | null = null;
    if (tex) {
      img = new Image();
      img.onload = () => {
        if (lost || !img) return;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.uniform1i(u.tex, 0);
        texReady = true;
        draw();
      };
      img.onerror = () => fail();
      img.src = "/glass-orb.png";
    }

    let colors = readColors();
    let t = 3.0, spin = 0, energyNow = 0, last = 0, raf = 0, running = false, lost = false;
    const tilt = { x: 0, y: 0, tx: 0, ty: 0 };
    const rot = { x: 0, y: 0, vx: 0 };                 // поворот мышью (рыскание поверхности, наклон оси) и инерция
    const drag = { on: false, moved: 0, lx: 0, ly: 0, lt: 0 };
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");

    const draw = () => {
      if (lost) return;
      const pal = live.current.palette ?? colors;
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (look === "glass" && !texReady) return;
      gl.uniform2f(u.res, canvas.width, canvas.height);
      gl.uniform1f(u.time, t);
      gl.uniform1f(u.spin, spin);
      gl.uniform3f(u.c1, ...pal.c1); gl.uniform3f(u.c2, ...pal.c2); gl.uniform3f(u.hi, ...pal.hi);
      gl.uniform1f(u.energy, energyNow);
      gl.uniform2f(u.tilt, tilt.x, tilt.y);
      gl.uniform1f(u.light, colors.light);
      gl.uniform2f(u.rot, rot.x, rot.y);
      gl.uniform1f(u.ring, ring ? 1 : 0);
      gl.uniform1f(u.r, radius);
      if (look === "glass") gl.uniform1f(u.hue, glassHue(pal.c1));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const targetEnergy = () => {
      const e = live.current.energy;
      return Math.max(e !== undefined ? e : live.current.busy ? 0.55 : 0, pulse.current);
    };

    const frame = (now: number) => {
      raf = 0;
      if (!running) return;
      if (now - last >= 1000 / fps - 2) {
        const dt = Math.min(0.1, last ? (now - last) / 1000 : 1 / fps);
        last = now;
        pulse.current = Math.max(0, pulse.current - dt * 0.9);
        energyNow = stepEnergy(energyNow, targetEnergy(), dt);
        t += dt * (1 + 2.5 * energyNow);
        spin += dt * 0.010; // очень медленное независимое вращение всей планеты
        tilt.x += (tilt.tx - tilt.x) * Math.min(1, dt * 4);
        tilt.y += (tilt.ty - tilt.y) * Math.min(1, dt * 4);
        if (!drag.on) {                                  // инерция после броска и мягкий возврат наклона
          rot.x += rot.vx * dt; rot.vx *= Math.exp(-dt * 2.2); if (Math.abs(rot.vx) < 0.01) rot.vx = 0;
          rot.y += (0 - rot.y) * Math.min(1, dt * 0.6);
        }
        draw();
      }
      raf = requestAnimationFrame(frame);
    };

    const sync = () => {
      const a = live.current.active;
      const want = shouldAnimate({ lite: getLite(), reduced: !!mq?.matches, visible: document.visibilityState === "visible", focused: a !== undefined ? a : document.hasFocus() });
      if (want && !running) { running = true; last = 0; raf = requestAnimationFrame(frame); }
      else if (!want) { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; energyNow = targetEnergy(); draw(); } // один статичный кадр
    };
    poke.current = sync;

    const onMove = (e: PointerEvent) => {
      if (!interactive || !running || drag.on) return;
      tilt.tx = (e.clientX / window.innerWidth - 0.5) * 0.9;
      tilt.ty = (e.clientY / window.innerHeight - 0.5) * 0.9;
    };
    const onDown = (e: PointerEvent) => {
      if (!interactive || e.button !== 0) return;
      drag.on = true; drag.moved = 0; drag.lx = e.clientX; drag.ly = e.clientY; drag.lt = performance.now(); rot.vx = 0;
      canvas.setPointerCapture(e.pointerId);
    };
    const onDrag = (e: PointerEvent) => {
      if (!drag.on) return;
      const dx = e.clientX - drag.lx, dy = e.clientY - drag.ly, now = performance.now();
      drag.moved += Math.abs(dx) + Math.abs(dy);
      rot.x += dx * 0.012;
      rot.y = Math.max(-0.7, Math.min(0.7, rot.y + dy * 0.008));
      rot.vx = dx * 0.012 / Math.max(0.008, (now - drag.lt) / 1000);       // рад/с для инерции
      rot.vx = Math.max(-6, Math.min(6, rot.vx));
      drag.lx = e.clientX; drag.ly = e.clientY; drag.lt = now;
      if (!running) draw();
    };
    const onUp = (e: PointerEvent) => {
      if (!drag.on) return;
      drag.on = false;
      try { canvas.releasePointerCapture(e.pointerId); } catch { /* уже отпущен */ }
      if (drag.moved < 5) { pulse.current = 1; rot.vx = 0; if (!running) { energyNow = 0.8; draw(); } } // это клик, а не бросок
      else if (performance.now() - drag.lt > 120) rot.vx = 0;                                                  // долго держали после движения
      if (!running && rot.vx !== 0) { running = true; last = 0; raf = requestAnimationFrame(frame); setTimeout(sync, 1800); }
    };
    const onLost = (ev: Event) => { ev.preventDefault(); lost = true; if (raf) cancelAnimationFrame(raf); raf = 0; };
    const onRestored = () => { location.reload(); }; // самый надёжный способ восстановить GL-контекст

    // смена темы меняет CSS-переменные на <html>: перечитываем цвета (редкое событие, не опрос)
    const mo = new MutationObserver(() => { colors = readColors(); if (!running) draw(); sync(); });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });

    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("storage", sync);
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointermove", onDrag);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("pointercancel", onUp);
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    sync();

    return () => {
      running = false; poke.current = () => {};
      if (raf) cancelAnimationFrame(raf);
      mo.disconnect();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("storage", sync);
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointermove", onDrag);
      canvas.removeEventListener("pointerup", onUp);
      canvas.removeEventListener("pointercancel", onUp);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      gl.deleteProgram(prog); gl.deleteShader(vs); gl.deleteShader(fs); gl.deleteBuffer(buf); if (tex) gl.deleteTexture(tex); if (img) { img.onload = null; img.onerror = null; }
      if (!canvas.isConnected) gl.getExtension("WEBGL_lose_context")?.loseContext(); // окно снято с экрана: освобождаем видеопамять сразу
    };
  }, [w, h, radius, ring, interactive, fps, look]);

  return <canvas ref={ref} className={className} width={w} height={h} style={{ width: w, height: h }} aria-hidden="true" />;
}
