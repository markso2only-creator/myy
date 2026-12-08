import test from "node:test";
import assert from "node:assert/strict";
import { expandedRect, collapsedRect, BASE, PANEL_W, PANEL_H, lastMessages } from "../src/ui/sphereLayout";

test("разворачивание держит правый нижний угол сферы на месте", () => {
  const cur = { x: 1700, y: 900, w: 120, h: 120 };
  const e = expandedRect(cur, 1);
  assert.equal(e.x + e.w, cur.x + cur.w);
  assert.equal(e.y + e.h, cur.y + cur.h);
  assert.deepEqual([e.w, e.h], [PANEL_W, BASE + PANEL_H]);
});
test("сворачивание возвращает исходное место при любом масштабе", () => {
  for (const sf of [1, 1.25, 1.5, 2]) {
    const s = Math.round(BASE * sf);
    const cur = { x: 1500, y: 800, w: s, h: s };
    const back = collapsedRect(expandedRect(cur, sf), sf);
    assert.deepEqual(back, cur);
  }
});
test("после сдвига в развёрнутом виде сфера остаётся в углу окна", () => {
  const cur = { x: 100, y: 100, w: 120, h: 120 };
  const e = expandedRect(cur, 1);
  const moved = { ...e, x: e.x + 50, y: e.y - 20 };
  const c = collapsedRect(moved, 1);
  assert.deepEqual(c, { x: cur.x + 50, y: cur.y - 20, w: 120, h: 120 });
});
test("lastMessages", () => {
  assert.deepEqual(lastMessages([1, 2, 3, 4, 5], 3), [3, 4, 5]);
  assert.deepEqual(lastMessages([1], 3), [1]);
});
