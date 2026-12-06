import { test } from "node:test";
import assert from "node:assert/strict";
import { checkImageFile, fitSize, stripDataUrl, extOf } from "../src/ui/visionUtil.ts";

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
