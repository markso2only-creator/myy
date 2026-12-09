// PRISM v18 — подготовка изображений в интерфейсе (всё локально: ничего не отправляется, пока пользователь не нажмёт «Отправить»).
import { useCallback, useRef, useState } from "react";
import { ImageIn } from "./api";
import { checkImageFile, fitSize, stripDataUrl, MAX_IMAGES, MAX_SIDE, THUMB_SIDE } from "./lib";
export { ALLOWED_EXT, ALLOWED_MIME, MAX_RAW_BYTES, MAX_SIDE, THUMB_SIDE, MAX_IMAGES, extOf, checkImageFile, fitSize, stripDataUrl } from "./lib";

export interface PendingImage { id: string; name: string; data: string; thumb: string; url: string; full: string; w: number; h: number }

async function decode(blob: Blob): Promise<ImageBitmap> {
  try { return await createImageBitmap(blob); }
  catch { throw new Error("Не удалось прочитать изображение: файл повреждён или формат не поддерживается."); }
}
function render(bmp: ImageBitmap, max: number, quality: number): string {
  const { w, h } = fitSize(bmp.width, bmp.height, max);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d");
  if (!g) throw new Error("Не удалось обработать изображение.");
  g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); // прозрачность → белый фон (JPEG)
  g.drawImage(bmp, 0, 0, w, h);
  return c.toDataURL("image/jpeg", quality);
}

/** Проверяет, уменьшает (до 1568 px) и конвертирует в JPEG; делает миниатюру. */
export async function prepareImage(blob: Blob, name: string): Promise<PendingImage> {
  const bad = checkImageFile(name, blob.type, blob.size);
  if (bad) throw new Error(bad);
  const bmp = await decode(blob);
  try {
    const full = render(bmp, MAX_SIDE, 0.9), thumb = render(bmp, THUMB_SIDE, 0.8);
    return { id: `${Date.now()}${Math.random().toString(36).slice(2, 7)}`, name, data: stripDataUrl(full), thumb: stripDataUrl(thumb), url: thumb, full, w: bmp.width, h: bmp.height };
  } finally { bmp.close(); }
}
export const toImageIn = (p: PendingImage): ImageIn => ({ name: p.name, data: p.data, thumb: p.thumb });

export function useImages() {
  const [images, setImages] = useState<PendingImage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<PendingImage[]>([]); ref.current = images;

  const addBlobs = useCallback(async (items: { blob: Blob; name: string }[]) => {
    setError(null);
    for (const it of items) {
      if (ref.current.length >= MAX_IMAGES) { setError(`Можно прикрепить не больше ${MAX_IMAGES} изображений.`); break; }
      try {
        const p = await prepareImage(it.blob, it.name);
        ref.current = [...ref.current, p]; setImages(ref.current);
      } catch (e) { setError(String((e as Error).message ?? e)); }
    }
  }, []);
  const addFiles = useCallback((files: FileList | File[] | null) => {
    if (!files) return;
    void addBlobs(Array.from(files).map((f) => ({ blob: f, name: f.name || "изображение" })));
  }, [addBlobs]);
  /** Вставка из буфера: возвращает true, если в буфере были изображения (тогда вставка текста отменяется). */
  const onPaste = useCallback((e: { clipboardData: DataTransfer | null; preventDefault: () => void }) => {
    const items = Array.from(e.clipboardData?.items ?? []).filter((i) => i.kind === "file" && i.type.startsWith("image/"));
    if (!items.length) return false;
    e.preventDefault();
    const stamp = new Date().toLocaleTimeString("ru-RU").replace(/:/g, "-");
    void addBlobs(items.flatMap((i, n) => { const f = i.getAsFile(); return f ? [{ blob: f, name: f.name && f.name !== "image.png" ? f.name : `снимок ${stamp}${n ? `-${n + 1}` : ""}.png` }] : []; }));
    return true;
  }, [addBlobs]);
  const remove = useCallback((id: string) => { ref.current = ref.current.filter((x) => x.id !== id); setImages(ref.current); }, []);
  const clear = useCallback(() => { ref.current = []; setImages([]); }, []);
  return { images, error, setError, addFiles, onPaste, remove, clear };
}
