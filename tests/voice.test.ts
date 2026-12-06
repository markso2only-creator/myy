import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeWav, resampleMono, plainForSpeech, splitSentences, toBase64, errText } from "../src/ui/voiceUtil.ts";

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
