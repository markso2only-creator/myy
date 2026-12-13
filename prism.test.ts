// Все тесты PRISM в одном файле (раньше — 9 файлов tests/*.test.ts). Каждый бывший файл — отдельный блок.
import test from "node:test";
import assert from "node:assert/strict";
import { MODELS, checkCompat, recommend, ramNeeded, findModel, licenseKind, compareModels } from "./src/ui/catalog";
import { parseColor, stepEnergy, shouldAnimate, FRAG, GLASS_FRAG, glassHue, GLASS_BASE, suggestPath, sameDisk, rippleGeometry, parsePrompts, addPrompt, removePrompt, filterPrompts, BUILTIN_PROMPTS, needsOllamaRestart } from "./src/ui/lib";
import { slotWarning, capLabels } from "./src/ui/lib";
import { exportSettings, importSettings, undoImport, Store } from "./src/ui/settingsIO";
import { THEMES, DEFAULT_THEME } from "./src/ui/theme";
import { localTheme, parseGen } from "./src/ui/lib";
import { readFileSync } from "node:fs";
import { checkImageFile, fitSize, stripDataUrl, extOf } from "./src/ui/lib";
import { encodeWav, resampleMono, plainForSpeech, splitSentences, toBase64, errText } from "./src/ui/lib";

// ===== catalog.test.ts =====
{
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

test("лицензии классифицируются; Qwen Research и Gemma — не «свободные»", () => {
  assert.equal(licenseKind("Apache 2.0"), "free");
  assert.equal(licenseKind("MIT"), "free");
  assert.equal(licenseKind("Qwen Research License"), "research");
  assert.equal(licenseKind("Gemma Terms of Use"), "terms");
  assert.equal(licenseKind("Apache 2.0 (код) / MiniCPM Model License"), "terms");
  for (const x of MODELS) assert.ok(["free", "terms", "research"].includes(licenseKind(x.license)));
});

test("сравнение: нужно 2–3 известные модели, строки одинаковой ширины", () => {
  const hw = { ramGb: 16, diskFreeGb: 100, vramGb: null };
  assert.deepEqual(compareModels(["qwen3:4b"], hw), []);
  assert.deepEqual(compareModels(["qwen3:4b", "нет-такой"], hw), []);
  const t = compareModels(["qwen3:4b", "qwen3:8b", "qwen3:14b", "qwen3:30b"], hw);
  assert.ok(t.length >= 8);
  for (const r of t) assert.equal(r.values.length, 3);
});
}

// ===== planet.test.ts =====
{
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
test("поворот оттенка: по умолчанию 0, красная тема — сдвиг", () => {
  assert.equal(glassHue(GLASS_BASE), 0);
  assert.ok(Math.abs(glassHue([0.9, 0.16, 0.2])) > 1);
  assert.ok(Math.abs(glassHue([0.2, 0.9, 0.3])) <= Math.PI);
});
test("папка моделей на диске: предложение и подсветка диска", () => {
  assert.equal(suggestPath("D:\\"), "D:\\PRISM\\Models");
  assert.equal(suggestPath("E:"), "E:\\PRISM\\Models");
  assert.ok(sameDisk("d:\\PRISM\\Models", "D:\\"));
  assert.ok(!sameDisk("C:\\Users", "D:\\"));
  assert.ok(!sameDisk("C:\\Users", ""));
});
test("волна от нажатия покрывает кнопку до дальнего угла", () => {
  const g = rippleGeometry({ left: 10, top: 20, width: 100, height: 40 }, 20, 30);   // клик у левого верхнего угла
  assert.ok(g.size >= 2 * Math.hypot(90, 30) - 2);
  assert.equal(Math.round(g.left + g.size / 2), 10);
  assert.equal(Math.round(g.top + g.size / 2), 10);
});
test("шаблоны: добавление, удаление, поиск, битые данные", () => {
  assert.deepEqual(parsePrompts("не json"), []);
  assert.deepEqual(parsePrompts('{"a":1}'), []);
  let l = addPrompt([], "  Тест ", " текст ", 5);
  assert.equal(l.length, 1); assert.equal(l[0].title, "Тест"); assert.equal(l[0].id, "u5");
  assert.equal(addPrompt(l, "", "x").length, 1);
  assert.equal(parsePrompts(JSON.stringify(l))[0].text, "текст");
  assert.equal(removePrompt(l, "u5").length, 0);
  const all = [...l, ...BUILTIN_PROMPTS];
  assert.ok(filterPrompts(all, "ошибк", "all").some((p) => p.title === "Найти ошибку"));
  assert.ok(filterPrompts(all, "", "Код").every((p) => p.cat === "Код"));
});
test("ошибка хранилища Ollama предлагает перезапуск", () => {
  assert.ok(needsOllamaRestart("Выбрана отдельная папка моделей, но Ollama не была запущена через PRISM. Закройте Ollama."));
  assert.ok(needsOllamaRestart("Папка Ollama изменилась. Закройте Ollama и запустите её заново через PRISM."));
  assert.ok(!needsOllamaRestart("Недостаточно места: модели нужно 5 ГБ"));
  assert.ok(!needsOllamaRestart("Некорректное имя модели"));
});
test("шейдер содержит нужные uniform и main", () => {
  for (const u of ["uRes", "uTime", "uC1", "uC2", "uHi", "uEnergy", "uTilt", "uLight", "uRot", "uRing", "uR", "void main"]) assert.ok(FRAG.includes(u), u);
});
test("стеклянный шар: нужные uniform и main", () => {
  for (const u of ["uRes", "uTime", "uTex", "uHue", "uEnergy", "void main"]) assert.ok(GLASS_FRAG.includes(u), u);
});
}

// ===== routercheck.test.ts =====
{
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
}

// ===== settings.test.ts =====
{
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
  const { profiles, saveProfile, deleteProfile } = await import("./src/ui/settingsIO");
  const s = store();
  s.setItem("prism.theme", "green");
  saveProfile(s, " Работа ");
  s.setItem("prism.theme", "mac");
  importSettings(s, profiles(s)["Работа"]);
  assert.equal(s.getItem("prism.theme"), "green");
  deleteProfile(s, "Работа");
  assert.deepEqual(profiles(s), {});
});
}

// ===== theme.test.ts =====
{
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
  const { getAppleLook } = await import("./src/ui/theme");
  assert.equal(getAppleLook(), true); // без localStorage (Node) — значение по умолчанию
});

test("контраст текста в светлых и полностью цветных темах не ниже 4.5", async () => {
  const { themeVars } = await import("./src/ui/theme");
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
}

// ===== themegen.test.ts =====
{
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
}

// ===== typography.test.ts =====
{
const css = readFileSync(new URL("./src/ui/styles.css", import.meta.url), "utf8");

test("размеры до 24px берутся из шкалы", () => {
  const raw = [...css.matchAll(/font-size:\s*([\d.]+)px/g)].map((m) => Number(m[1])).filter((v) => v <= 24);
  assert.deepEqual(raw, []);
});

test("все использованные токены объявлены, скобки парны", () => {
  for (const [, name] of css.matchAll(/var\((--fs-\w+)\)/g)) assert.ok(css.includes(`${name}:`), name);
  assert.equal(css.split("{").length, css.split("}").length);
});
}

// ===== vision.test.ts =====
{
test("поддерживаемые форматы проходят", () => {
  for (const [n, m] of [["a.png", "image/png"], ["b.jpg", "image/jpeg"], ["c.webp", "image/webp"], ["d.gif", "image/gif"], ["e.bmp", "image/bmp"]])
    assert.equal(checkImageFile(n, m, 1000), null);
  assert.equal(checkImageFile("noMime.PNG", "", 1000), null);
});
test("неподдерживаемые форматы и размеры дают понятную ошибку", () => {
  assert.match(checkImageFile("x.heic", "image/heic", 10)!, /PNG или JPEG/);
  assert.match(checkImageFile("doc.pdf", "application/pdf", 10)!, /не поддерживается/);
  assert.match(checkImageFile("a.png", "image/png", 30 * 1024 * 1024)!, /больше/);
  assert.match(checkImageFile("a.png", "image/png", 0)!, /пустой/);
});
test("уменьшение сохраняет пропорции и не увеличивает", () => {
  assert.deepEqual(fitSize(3136, 1568, 1568), { w: 1568, h: 784 });
  assert.deepEqual(fitSize(800, 600, 1568), { w: 800, h: 600 });
  assert.deepEqual(fitSize(100, 4000, 256), { w: 6, h: 256 });
});
test("data URL → base64", () => {
  assert.equal(stripDataUrl("data:image/jpeg;base64,QUJD"), "QUJD");
  assert.equal(extOf("A.b.JPG"), "jpg");
});
}

// ===== voice.test.ts =====
{
test("WAV: корректный заголовок RIFF/PCM16 моно", () => {
  const buf = encodeWav(new Float32Array([0, 0.5, -0.5, 1, -1]), 16000);
  const v = new DataView(buf);
  assert.equal(buf.byteLength, 44 + 10);
  assert.equal(String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3)), "RIFF");
  assert.equal(v.getUint16(22, true), 1); assert.equal(v.getUint32(24, true), 16000); assert.equal(v.getUint16(34, true), 16);
  assert.equal(v.getInt16(44 + 6, true), 32767); assert.equal(v.getInt16(44 + 8, true), -32768);
});
test("ресемплинг 48к→16к даёт треть отсчётов", () => {
  const out = resampleMono(new Float32Array(4800).fill(0.3), 48000, 16000);
  assert.equal(out.length, 1600); assert.ok(Math.abs(out[100] - 0.3) < 1e-6);
});
test("base64 совпадает с Buffer", () => {
  const b = new Uint8Array([1, 2, 3, 250, 251, 252, 0, 99]).buffer;
  assert.equal(toBase64(b), Buffer.from(new Uint8Array(b)).toString("base64"));
});
test("Markdown очищается для озвучивания", () => {
  const t = plainForSpeech("# Заголовок\n**Жирный** и `код` [ссылка](https://x.y)\n```js\nalert(1)\n```\n- пункт");
  assert.ok(!/[#*`\[\]]/.test(t) && t.includes("Жирный") && t.includes("ссылка") && !t.includes("alert"));
});
test("длинный текст режется на фразы", () => {
  const parts = splitSentences("Раз. Два! Три? " + "слово ".repeat(100) + ".", 120);
  assert.ok(parts.length >= 2 && parts.every((p) => p.length < 400));
});
test("ошибки микрофона переводятся", () => {
  assert.match(errText({ name: "NotAllowedError" }), /запрещён/);
  assert.match(errText({ name: "NotFoundError" }), /не найден/);
  assert.equal(errText("x"), "x");
});
}

// ===== v35: темы-сцены =====
{
test("темы-сцены: четыре штуки, у каждой есть фон-рисунок и сдвиг оттенка в CSS", () => {
  const scenes = THEMES.filter((t) => t.scene);
  assert.deepEqual(scenes.map((t) => t.scene).sort(), ["aurora", "crystal", "green", "room"]);
  const css = readFileSync(new URL("./src/ui/styles.css", import.meta.url), "utf8");
  for (const t of scenes) {
    assert.ok(readFileSync(new URL(`./public/themes/${t.scene}.jpg`, import.meta.url)).length > 20000, t.scene);
    assert.ok(readFileSync(new URL(`./public/themes/${t.scene}-logo.png`, import.meta.url)).length > 1000, t.scene);
    assert.ok(css.includes(`html[data-scene="${t.scene}"]`), t.scene);
  }
  assert.equal(new Set(THEMES.map((t) => t.id)).size, THEMES.length);
});
}
