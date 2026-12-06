import { useCallback, useEffect, useRef, useState } from "react";
import { api, VisionPlan, VisionCfg } from "./api";
import * as Ic from "./icons";
import { PendingImage, toImageIn } from "./vision";

export interface ShownImage { id?: number; name: string; url: string; full?: string }

/** Кнопка «прикрепить изображение». */
export function AttachImageButton({ onFiles, className = "attach" }: { onFiles: (f: FileList | null) => void; className?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={ref} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" multiple hidden
        onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
      <button type="button" className={className} onClick={() => ref.current?.click()} aria-label="Прикрепить изображение" title="Прикрепить изображение (или вставьте из буфера: Ctrl+V)">
        <Ic.Image />
      </button>
    </>
  );
}

/** Ряд прикреплённых изображений над полем ввода: удалить, распознать текст (OCR). */
export function ImageTray({ images, error, onRemove, onText, onDismissError }: {
  images: PendingImage[]; error: string | null; onRemove: (id: string) => void; onText: (t: string) => void; onDismissError: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const ocr = async (p: PendingImage) => {
    setBusy(p.id); setMsg(null);
    try {
      const t = await api.visionOcr(toImageIn(p), "auto");
      if (t.trim()) onText(`Текст с изображения «${p.name}»:\n${t}\n`); else setMsg("Текст на изображении не найден.");
    } catch (e) { setMsg(String(e)); }
    setBusy(null);
  };
  if (!images.length && !error) return null;
  return (
    <div className="img-tray">
      {images.map((p) => (
        <div className="img-chip" key={p.id} title={`${p.name} · ${p.w}×${p.h}`}>
          <img src={p.url} alt={p.name} />
          <button type="button" className="img-x" onClick={() => onRemove(p.id)} aria-label="Убрать изображение"><Ic.Close /></button>
          <button type="button" className="img-ocr" disabled={busy === p.id} onClick={() => void ocr(p)} title="Распознать текст на изображении (локально) и добавить в сообщение">{busy === p.id ? "…" : "Aa"}</button>
        </div>
      ))}
      {(error || msg) && <div className="img-err" role="alert">{error ?? msg} <button className="txt-btn" onClick={() => { onDismissError(); setMsg(null); }}>Скрыть</button></div>}
    </div>
  );
}

export function Lightbox({ img, onClose }: { img: ShownImage; onClose: () => void }) {
  const [src, setSrc] = useState(img.full ?? img.url);
  useEffect(() => {
    let alive = true;
    if (!img.full && img.id !== undefined) api.attachmentFull(img.id).then((f) => { if (alive) setSrc(`data:${f.mime};base64,${f.data}`); }).catch(() => {});
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => { alive = false; window.removeEventListener("keydown", k); };
  }, [img, onClose]);
  return (
    <div className="lightbox" onClick={onClose} role="dialog" aria-label={img.name}>
      <img src={src} alt={img.name} onClick={(e) => e.stopPropagation()} />
      <button className="lightbox-x" onClick={onClose} aria-label="Закрыть"><Ic.Close /></button>
    </div>
  );
}

/** Изображения внутри сообщения чата. */
export function MsgImages({ imgs }: { imgs: ShownImage[] }) {
  const [open, setOpen] = useState<ShownImage | null>(null);
  const close = useCallback(() => setOpen(null), []);
  return (
    <div className="msg-imgs">
      {imgs.map((i, n) => <button key={i.id ?? n} className="msg-img" onClick={() => setOpen(i)} title={i.name}><img src={i.url} alt={i.name} /></button>)}
      {open && <Lightbox img={open} onClose={close} />}
    </div>
  );
}

export type GateChoice = "send" | "ocr" | "cancel" | "models";

/** Диалог перед отправкой изображения: облако (явное согласие) или нет vision-модели. */
export function useVisionGate() {
  const [plan, setPlan] = useState<VisionPlan | null>(null);
  const res = useRef<((c: GateChoice) => void) | null>(null);
  const ask = useCallback((p: VisionPlan) => new Promise<GateChoice>((resolve) => { res.current = resolve; setPlan(p); }), []);
  const done = (c: GateChoice) => { setPlan(null); res.current?.(c); res.current = null; };
  const element = plan && (
    <div className="gate" role="dialog" aria-modal="true">
      <div className="gate-box">
        {plan.target === "cloud" ? (
          <>
            <h3>Отправить изображение в облако?</h3>
            <p>{plan.reason}.</p>
            <p className="hint">Модель: {plan.model}. Изображение и текст сообщения будут переданы стороннему сервису по вашему согласию. Этот выбор действует только для текущей отправки.</p>
            <div className="row">
              <button className="send" onClick={() => done("send")}>Отправить в облако</button>
              {plan.ocr_available && <button className="txt-btn" onClick={() => done("ocr")}>Только текст (локальный OCR)</button>}
              <button className="txt-btn" onClick={() => done("cancel")}>Отмена</button>
            </div>
          </>
        ) : (
          <>
            <h3>Нужна vision-модель</h3>
            <p>{plan.reason}</p>
            <div className="row">
              <button className="send" onClick={() => done("models")}>Открыть «Модели»</button>
              {plan.ocr_available && <button className="txt-btn" onClick={() => done("ocr")}>Распознать текст (OCR) и ответить</button>}
              <button className="txt-btn" onClick={() => done("cancel")}>Отмена</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
  return { ask, element };
}

/** Настройки Vision (в Настройках). */
export function VisionSettingsPanel() {
  const [cfg, setCfg] = useState<VisionCfg | null>(null);
  const [cloud, setCloud] = useState<string[]>([]);
  const [msg, setMsg] = useState("");
  const load = useCallback(async () => {
    const [a, b] = await Promise.allSettled([api.visionGet(), api.providersList()]);
    if (a.status === "fulfilled") setCfg(a.value);
    if (b.status === "fulfilled") setCloud(b.value.flatMap((p) => p.enabled.map((m) => `remote::${p.id}::${m}`)));
  }, []);
  useEffect(() => { void load(); }, [load]);
  const save = async (model: string, cloudModel: string) => {
    try { await api.visionSet(model, cloudModel); setMsg("Сохранено."); await load(); } catch (e) { setMsg(String(e)); }
  };
  if (!cfg) return <p className="hint">Загрузка…</p>;
  return (
    <div className="settings-block">
      <label>Локальная vision-модель для изображений
        <select value={cfg.model} onChange={(e) => void save(e.target.value, cfg.cloud_model)}>
          <option value="">Автоматически (текущая, если умеет, иначе первая подходящая)</option>
          {cfg.installed_vision.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </label>
      {cfg.installed_vision.length === 0 && <p className="hint">Установленных vision-моделей нет. Скачайте gemma3:4b, moondream или minicpm-v:8b на экране «Модели» (фильтр «Vision»). Пока можно использовать локальный OCR (кнопка «Aa» на вложении).</p>}
      <label>Облачная vision-модель (необязательно)
        <select value={cfg.cloud_model} onChange={(e) => void save(cfg.model, e.target.value)}>
          <option value="">Не использовать облако для изображений</option>
          {cloud.map((m) => <option key={m} value={m}>{m.replace("remote::", "").replace("::", " · ")}</option>)}
        </select>
      </label>
      <p className="hint">Конфиденциальность: изображения обрабатываются локально. В облако они уходят только если выбрана облачная модель или назначена облачная vision-модель, облако разрешено на странице «Роутер» и вы подтвердили отправку в появившемся окне. OCR выполняется встроенными средствами Windows без интернета.</p>
      {msg && <p className="hint">{msg}</p>}
    </div>
  );
}
