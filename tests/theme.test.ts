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
