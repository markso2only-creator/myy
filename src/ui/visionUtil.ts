// Чистые функции Vision (без React/Tauri).
export const ALLOWED_EXT = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];
export const ALLOWED_MIME = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp"];
export const MAX_RAW_BYTES = 25 * 1024 * 1024;
export const MAX_SIDE = 1568;
export const THUMB_SIDE = 256;
export const MAX_IMAGES = 4;

export const extOf = (name: string) => (name.split(".").pop() ?? "").toLowerCase();

/** Проверка формата/размера до декодирования. Возвращает текст ошибки или null. */
export function checkImageFile(name: string, mime: string, size: number): string | null {
  const ok = ALLOWED_MIME.includes(mime) || (!mime && ALLOWED_EXT.includes(extOf(name)));
  if (!ok) {
    const e = extOf(name);
    const hint = ["heic", "heif", "tif", "tiff", "svg", "avif", "pdf", "raw", "psd"].includes(e) || /heic|tiff|svg|avif|pdf/.test(mime)
      ? ` Формат «${e || mime}» не поддерживается — сохраните изображение как PNG или JPEG.` : "";
    return `«${name}»: не изображение или формат не поддерживается (нужны PNG, JPEG, WebP, GIF, BMP).${hint}`;
  }
  if (size > MAX_RAW_BYTES) return `«${name}»: файл больше ${MAX_RAW_BYTES / 1024 / 1024} МБ.`;
  if (size === 0) return `«${name}»: файл пустой.`;
  return null;
}

/** Размеры после уменьшения: длинная сторона не больше max, пропорции сохраняются, не увеличиваем. */
export function fitSize(w: number, h: number, max: number): { w: number; h: number } {
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

export const stripDataUrl = (u: string) => u.slice(u.indexOf(",") + 1);
