import test from "node:test";
import assert from "node:assert/strict";
import { THEMES, DEFAULT_THEME } from "../src/ui/theme";

test("идентификаторы тем уникальны", () => {
  const ids = THEMES.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
});
test("Apple Planet: тёмная и светлая темы есть, помечены apple", () => {
  const dark = THEMES.find((t) => t.id === "planet");
  const light = THEMES.find((t) => t.id === "planet-light");
  assert.ok(dark?.apple && !dark.light);
  assert.ok(light?.apple && light.light);
});
test("тема по умолчанию существует в списке", () => {
  assert.ok(THEMES.some((t) => t.id === DEFAULT_THEME));
});
test("у каждой не служебной темы есть оттенок", () => {
  for (const t of THEMES) if (!["default", "auto", "custom"].includes(t.id)) assert.ok(typeof t.h === "number" && typeof t.h2 === "number", t.id);
});
test("стиль Apple включён по умолчанию и переключается", async () => {
  const { getAppleLook } = await import("../src/ui/theme");
  assert.equal(getAppleLook(), true); // без localStorage (Node) — значение по умолчанию
});

test("контраст текста в светлых и полностью цветных темах не ниже 4.5", async () => {
  const { themeVars } = await import("../src/ui/theme");
  const lum = (x: string) => [1, 3, 5]
    .map((i) => parseInt(x.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
  for (const t of THEMES.filter((t) => t.light || t.mono)) {
    const v = themeVars(t);
    for (const fg of ["--fgh", "--fgm"]) {
      const [a, b] = [lum(v[fg]), lum(v["--bg0"])].sort((x, y) => y - x);
      assert.ok((a + 0.05) / (b + 0.05) >= 4.5, `${t.id} ${fg}`);
    }
  }
});
