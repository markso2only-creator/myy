// Геометрия компактной сферы: окно растёт влево и вверх от сферы (правый нижний угол остаётся на месте).
export const BASE = 120;      // логический размер окна-сферы
export const PANEL_W = 380;   // ширина развёрнутого окна
export const PANEL_H = 300;   // высота панели над сферой

export interface Rect { x: number; y: number; w: number; h: number }

/** Развёрнутое окно в физических пикселях при масштабе sf; правый нижний угол совпадает с углом сферы. */
export function expandedRect(cur: Rect, sf: number): Rect {
  const w = Math.round(PANEL_W * sf), h = Math.round((BASE + PANEL_H) * sf);
  return { x: cur.x + cur.w - w, y: cur.y + cur.h - h, w, h };
}

/** Свёрнутое окно: тот же правый нижний угол, размер BASE. */
export function collapsedRect(cur: Rect, sf: number): Rect {
  const s = Math.round(BASE * sf);
  return { x: cur.x + cur.w - s, y: cur.y + cur.h - s, w: s, h: s };
}

/** Последние сообщения диалога для мини-ленты (не больше n). */
export function lastMessages<T>(all: T[], n: number): T[] {
  return all.slice(Math.max(0, all.length - n));
}
