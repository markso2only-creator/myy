import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/ui/styles.css", import.meta.url), "utf8");

test("размеры до 24px берутся из шкалы", () => {
  const raw = [...css.matchAll(/font-size:\s*([\d.]+)px/g)].map((m) => Number(m[1])).filter((v) => v <= 24);
  assert.deepEqual(raw, []);
});

test("все использованные токены объявлены, скобки парны", () => {
  for (const [, name] of css.matchAll(/var\((--fs-\w+)\)/g)) assert.ok(css.includes(`${name}:`), name);
  assert.equal(css.split("{").length, css.split("}").length);
});
