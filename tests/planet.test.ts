import test from "node:test";
import assert from "node:assert/strict";
import { parseColor, stepEnergy, shouldAnimate } from "../src/ui/planetUtil";
import { FRAG } from "../src/ui/planetShader";

test("parseColor: hex6, hex3, rgb-тройка, запасной цвет", () => {
  assert.deepEqual(parseColor("#ff0000", [0, 0, 0]), [1, 0, 0]);
  assert.deepEqual(parseColor(" #0f0 ", [0, 0, 0]), [0, 1, 0]);
  assert.deepEqual(parseColor("0, 0, 255", [0, 0, 0]), [0, 0, 1]);
  assert.deepEqual(parseColor("мусор", [0.1, 0.2, 0.3]), [0.1, 0.2, 0.3]);
  assert.deepEqual(parseColor("300,0,0", [9, 9, 9]), [9, 9, 9]);
});
test("stepEnergy: растёт быстрее, чем остывает, и достигает цели", () => {
  const up = stepEnergy(0, 1, 0.1), down = 1 - stepEnergy(1, 0, 0.1);
  assert.ok(up > down);
  let e = 0.9; for (let i = 0; i < 200; i++) e = stepEnergy(e, 0, 0.033);
  assert.equal(e, 0);
});
test("shouldAnimate: лёгкий режим, reduced-motion, скрытое или неактивное окно — статичный кадр", () => {
  const on = { lite: false, reduced: false, visible: true, focused: true };
  assert.equal(shouldAnimate(on), true);
  for (const k of ["lite", "reduced"] as const) assert.equal(shouldAnimate({ ...on, [k]: true }), false);
  for (const k of ["visible", "focused"] as const) assert.equal(shouldAnimate({ ...on, [k]: false }), false);
});
test("шейдер содержит нужные uniform и main", () => {
  for (const u of ["uRes", "uTime", "uC1", "uC2", "uHi", "uEnergy", "uTilt", "uLight", "uRot", "uRing", "uR", "void main"]) assert.ok(FRAG.includes(u), u);
});
