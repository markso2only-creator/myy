import { test } from "node:test";
import assert from "node:assert/strict";
import { slotWarning, capLabels } from "../src/ui/routerCheck.ts";

const base = { installed: new Set(["llama3:8b"]), isCloud: false, mode: "auto" as const };

test("пустой слот и нормальная модель без предупреждений", () => {
  assert.equal(slotWarning("", base), "");
  assert.equal(slotWarning("llama3:8b", base), "");
});
test("эмбеддер, облако в Offline, неустановленная модель", () => {
  assert.match(slotWarning("nomic-embed-text", { ...base, chat: false }), /эмбеддинг/);
  assert.match(slotWarning("remote::x::gpt", { ...base, isCloud: true, mode: "offline" }), /Offline/);
  assert.match(slotWarning("qwen:7b", base), /не установлена/);
  assert.equal(slotWarning("remote::x::m", base), "");
});
test("подписи возможностей", () => {
  assert.deepEqual(capLabels({ chat: false, vision: false, tools: false, reasoning: false, source: "name" }), ["эмбеддинги"]);
  assert.deepEqual(capLabels({ chat: true, vision: true, tools: true, reasoning: false, source: "ollama" }), ["чат", "зрение", "инструменты"]);
});
