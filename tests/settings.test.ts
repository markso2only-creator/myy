import test from "node:test";
import assert from "node:assert/strict";
import { exportSettings, importSettings, undoImport, Store } from "../src/ui/settingsIO";

const store = (): Store => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};

test("экспорт, импорт и отмена", () => {
  const a = store(), b = store();
  a.setItem("prism.theme", "green");
  b.setItem("prism.scale", "110");
  importSettings(b, exportSettings(a));
  assert.equal(b.getItem("prism.theme"), "green");
  assert.equal(b.getItem("prism.scale"), null);
  undoImport(b);
  assert.equal(b.getItem("prism.theme"), null);
  assert.equal(b.getItem("prism.scale"), "110");
});

test("неверный файл ничего не меняет", () => {
  const s = store();
  const bad = JSON.stringify({ app: "prism", format: 1, values: { "prism.theme": "green", "prism.scale": "999" } });
  for (const text of [bad, "{", "null", '{"app":"prism","format":1,"values":{"toString":"1"}}']) assert.throws(() => importSettings(s, text));
  assert.equal(s.getItem("prism.theme"), null);
});

test("именованные конфигурации", async () => {
  const { profiles, saveProfile, deleteProfile } = await import("../src/ui/settingsIO");
  const s = store();
  s.setItem("prism.theme", "green");
  saveProfile(s, " Работа ");
  s.setItem("prism.theme", "mac");
  importSettings(s, profiles(s)["Работа"]);
  assert.equal(s.getItem("prism.theme"), "green");
  deleteProfile(s, "Работа");
  assert.deepEqual(profiles(s), {});
});
