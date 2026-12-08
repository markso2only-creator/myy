// Чистые функции для 3D-планеты (проверяются тестами без WebGL).

export type Rgb = [number, number, number];

/** "#rgb" / "#rrggbb" / "r,g,b" → [0..1]; при ошибке — запасной цвет. */
export function parseColor(s: string, fallback: Rgb): Rgb {
  const t = (s || "").trim();
  let m = /^#([0-9a-f]{6})$/i.exec(t);
  if (m) {
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  m = /^#([0-9a-f]{3})$/i.exec(t);
  if (m) {
    const [r, g, b] = m[1].split("").map((c) => parseInt(c + c, 16) / 255);
    return [r, g, b];
  }
  const parts = t.split(",").map((x) => Number(x.trim()));
  if (parts.length === 3 && parts.every((x) => Number.isFinite(x) && x >= 0 && x <= 255)) {
    return [parts[0] / 255, parts[1] / 255, parts[2] / 255];
  }
  return fallback;
}

/** Энергия планеты: плавно стремится к цели, затухает после «импульса». */
export function stepEnergy(cur: number, target: number, dt: number): number {
  const k = target > cur ? 5 : 1.6; // быстро разгоняется, медленно остывает
  const next = cur + (target - cur) * Math.min(1, k * dt);
  return Math.abs(next - target) < 0.001 ? target : next;
}

/** Нужен ли непрерывный рендер (иначе рисуем один кадр). */
export function shouldAnimate(o: { lite: boolean; reduced: boolean; visible: boolean; focused: boolean }): boolean {
  return !o.lite && !o.reduced && o.visible && o.focused;
}
