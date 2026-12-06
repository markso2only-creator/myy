import { test } from "node:test";
import assert from "node:assert/strict";
import { MODELS, checkCompat, recommend, ramNeeded, findModel } from "../src/ui/catalog.ts";

test("каталог содержит 40+ моделей с уникальными корректными тегами", () => {
  assert.ok(MODELS.length >= 40);
  const ids = new Set(MODELS.map((m) => m.id));
  assert.equal(ids.size, MODELS.length);
  for (const m of MODELS) {
    assert.match(m.id, /^[a-z0-9._-]+(:[a-z0-9._-]+)?$/);
    assert.ok(m.sizeGb > 0 && m.license && m.developer && m.purpose && m.source.startsWith("https://"));
    assert.ok(m.engines.includes("Ollama"));
    if (m.gguf) { assert.ok(m.engines.includes("llama.cpp")); assert.ok(m.gguf.url.startsWith("https://huggingface.co/")); assert.ok(m.gguf.file.endsWith(".gguf")); }
  }
});
test("совместимость: мало ОЗУ / мало диска / впритык / ок", () => {
  const big = findModel("qwen3:14b")!;
  assert.equal(checkCompat(big, { ramGb: 8, diskFreeGb: 100, vramGb: null }).verdict, "no");
  assert.equal(checkCompat(big, { ramGb: 32, diskFreeGb: 5, vramGb: null }).verdict, "no");
  assert.equal(checkCompat(big, { ramGb: ramNeeded(big) + 1, diskFreeGb: 100, vramGb: null }).verdict, "tight");
  assert.equal(checkCompat(big, { ramGb: 64, diskFreeGb: 100, vramGb: 24 }).verdict, "ok");
});
test("рекомендации учитывают ОЗУ и цель", () => {
  const weak = recommend({ ramGb: 4, diskFreeGb: 50, vramGb: null }, "chat");
  assert.ok(weak.length > 0 && weak.every((m) => ramNeeded(m) * 1.5 <= 4));
  const code = recommend({ ramGb: 32, diskFreeGb: 100, vramGb: null }, "code");
  assert.ok(code.length > 0 && code.every((m) => m.category === "code"));
  const vis = recommend({ ramGb: 32, diskFreeGb: 100, vramGb: null }, "vision");
  assert.ok(vis.every((m) => m.caps.includes("vision")));
});
