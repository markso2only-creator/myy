import test from "node:test";
import assert from "node:assert/strict";
import { localTheme, parseGen } from "../src/ui/themeGen";

test("локальный режим понимает описание", () => {
  const { theme, matched } = localTheme("Светлая мятная тема");
  assert.ok(matched && theme.light && theme.h === 140);
  assert.equal(localTheme("абв").matched, false);
});
test("ответ модели проверяется и ограничивается", () => {
  const t = parseGen('Вот: {"h": 999, "sat": -5, "light": "yes"}');
  assert.deepEqual([t.h, t.sat, t.light], [360, 10, false]);
  assert.throws(() => parseGen("не знаю"));
});
