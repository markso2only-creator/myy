import { useCallback, useEffect, useState } from "react";
import { api, PcInfo, PcSetting, PcChange, PcBackup, PcDesired } from "./api";
import { invoke } from "@tauri-apps/api/core";

const fmtDate = (ts: number) => new Date(ts * 1000).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

// Кастомизация Windows: только проверенные настройки, предпросмотр изменений, резервная копия перед применением и откат.
export default function PcPage() {
  const [info, setInfo] = useState<PcInfo | null>(null);
  const [draft, setDraft] = useState<Record<string, PcDesired>>({});
  const [changes, setChanges] = useState<PcChange[] | null>(null);
  const [backups, setBackups] = useState<PcBackup[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"" | "reset" | "explorer">("");
  const [label, setLabel] = useState("");
  const [explorerHint, setExplorerHint] = useState(false);

  const load = useCallback(async () => {
    try {
      const [i, b] = await Promise.all([api.pcInfo(), api.pcBackups()]);
      setInfo(i); setBackups(b);
    } catch (e) { setMsg({ ok: false, text: String(e) }); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const desiredList = Object.values(draft);
  const set = (s: PcSetting, patch: Partial<PcDesired>) => {
    setChanges(null); setMsg(null);
    setDraft((d) => {
      const base: PcDesired = d[s.id] ?? { id: s.id, value: null, text: null };
      return { ...d, [s.id]: { ...base, ...patch } };
    });
  };
  const clear = (id: string) => { setChanges(null); setDraft((d) => { const n = { ...d }; delete n[id]; return n; }); };

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { setMsg({ ok: false, text: String(e) }); } finally { setBusy(false); }
  };

  const preview = () => run(async () => {
    const c = await api.pcPreview(desiredList);
    setChanges(c);
    setMsg(c.length === 0 ? { ok: true, text: "Выбранные значения уже установлены: менять нечего." } : null);
  });

  const apply = () => run(async () => {
    const r = await api.pcApply(desiredList, label);
    setDraft({}); setChanges(null); setLabel(""); setExplorerHint(r.explorer_hint);
    setMsg({ ok: true, text: `Применено изменений: ${r.changes.length}. Резервная копия сохранена: «${label.trim() || "Изменение оформления"}».` });
    await load();
  });

  const undo = () => run(async () => { setMsg({ ok: true, text: await api.pcUndoLast() }); await load(); });
  const restore = (id: number) => run(async () => { setMsg({ ok: true, text: await api.pcRestore(id) }); await load(); });
  const reset = () => run(async () => {
    setConfirm("");
    const r = await api.pcReset();
    setExplorerHint(r.explorer_hint);
    setMsg({ ok: true, text: `Возвращены стандартные значения Windows (изменений: ${r.changes.length}). Прежние настройки сохранены в резервной копии.` });
    await load();
  });
  const explorer = () => run(async () => { setConfirm(""); await api.pcRestartExplorer(); setExplorerHint(false); setMsg({ ok: true, text: "Проводник перезапущен." }); });

  const groups = info ? [...new Set(info.settings.map((s) => s.group))] : [];

  const control = (s: PcSetting) => {
    const d = draft[s.id];
    if (!s.supported) return <span className="hint">{s.reason}</span>;
    if (s.kind === "choice") {
      const cur = d?.value ?? s.current_value;
      return (
        <div className="pc-seg">
          {s.choices.map((c) => (
            <button key={c.value} type="button" className={`txt-btn${cur === c.value ? " on" : ""}${d?.value === c.value ? " draft" : ""}`}
              onClick={() => (c.value === s.current_value ? clear(s.id) : set(s, { value: c.value }))}>{c.label}</button>
          ))}
        </div>
      );
    }
    if (s.kind === "color") {
      const cur = d?.text ?? s.current_text ?? "#0078d4";
      return (
        <div className="row">
          <input type="color" value={cur} onChange={(e) => set(s, { text: e.target.value })} />
          <code>{cur}</code>
          {d && <button type="button" className="txt-btn" onClick={() => clear(s.id)}>Сбросить выбор</button>}
        </div>
      );
    }
    return (
      <div className="pc-wall">
        <input placeholder={String.raw`Полный путь, например C:\Users\Имя\Pictures\фон.jpg`} value={d?.text ?? ""} onChange={(e) => (e.target.value.trim() ? set(s, { text: e.target.value }) : clear(s.id))} />
        {s.current_text && <span className="hint">Сейчас: {s.current_text}</span>}
      </div>
    );
  };

  return (
    <div className="mm settings pc">
      <div className="dash-head">
        <h2>Кастомизация ПК</h2>
        <div className="dash-tools">
          <button className="txt-btn" disabled={busy || backups.every((b) => b.restored)} onClick={() => void undo()}>Откатить последнее</button>
          <button className="txt-btn" onClick={() => void load()}>Обновить</button>
        </div>
      </div>

      {info && (
        <div className="dash-panel">
          <div className="row"><b>{info.windows}</b><span className="badge">сборка {info.build}</span></div>
          {!info.supported && <p className="hint">Эта версия Windows не поддерживается: изменения оформления отключены.</p>}
          <p className="hint">Меняются только перечисленные ниже настройки текущего пользователя, права администратора не нужны. Перед применением сохраняется резервная копия, любое изменение можно откатить. Безопасность Windows (Defender, UAC) и системные файлы не затрагиваются.</p>
        </div>
      )}

      {msg && <p className={`hint pc-msg${msg.ok ? " ok" : ""}`}>{msg.text}</p>}
      {explorerHint && (
        <div className="banner">
          Для части настроек панели задач и Проводника нужен перезапуск Проводника.
          {confirm === "explorer"
            ? <><button className="txt-btn on" onClick={() => void explorer()}>Да, перезапустить</button><button className="txt-btn" onClick={() => setConfirm("")}>Отмена</button></>
            : <button className="txt-btn" onClick={() => setConfirm("explorer")}>Перезапустить Проводник</button>}
        </div>
      )}

      {groups.map((g) => (
        <div className="dash-panel" key={g}>
          <div className="dash-k">{g}</div>
          {info!.settings.filter((s) => s.group === g).map((s) => (
            <div className={`pc-row${s.supported ? "" : " off"}`} key={s.id}>
              <div className="pc-info"><b>{s.label}</b><span>{s.note}</span></div>
              <div className="pc-ctl">{control(s)}</div>
            </div>
          ))}
        </div>
      ))}

      <div className="dash-panel">
        <div className="dash-k">Применение</div>
        <input placeholder="Название изменения (для резервной копии, необязательно)" value={label} onChange={(e) => setLabel(e.target.value)} />
        <div className="row">
          <button className="txt-btn" disabled={busy || desiredList.length === 0} onClick={() => void preview()}>Показать изменения ({desiredList.length})</button>
          <button className="txt-btn on" disabled={busy || !changes || changes.length === 0} onClick={() => void apply()}>Применить</button>
        </div>
        {changes && changes.length > 0 && (
          <table className="dash-table">
            <thead><tr><th>Настройка</th><th>Сейчас</th><th>Станет</th></tr></thead>
            <tbody>{changes.map((c) => <tr key={c.id}><td>{c.label}</td><td>{c.from}</td><td>{c.to}</td></tr>)}</tbody>
          </table>
        )}
        <p className="hint">Сначала нажмите «Показать изменения»: вы увидите, что именно изменится, и только после этого станет доступна кнопка «Применить».</p>
      </div>

      <div className="dash-panel">
        <div className="dash-k">Резервные копии</div>
        {backups.length === 0 && <p className="hint">Пока нет изменений.</p>}
        {backups.map((b) => (
          <div className="mm-row" key={b.id}>
            <div className="mm-info"><b>{b.label}</b><span>{fmtDate(b.ts)} · значений: {b.count}{b.restored ? " · уже восстановлена" : ""}</span></div>
            <div className="mm-act"><button className="txt-btn" disabled={busy} onClick={() => void restore(b.id)}>Восстановить</button></div>
          </div>
        ))}
        <div className="row">
          {confirm === "reset"
            ? <><span className="hint">Вернуть стандартные значения Windows для перечисленных настроек? Текущие сохранятся в копии.</span><button className="txt-btn on" onClick={() => void reset()}>Да, вернуть</button><button className="txt-btn" onClick={() => setConfirm("")}>Отмена</button></>
            : <button className="txt-btn" disabled={busy} onClick={() => setConfirm("reset")}>Вернуть стандартные настройки Windows</button>}
        </div>
      </div>
      <WindowsPacks />
    </div>
  );
}

// ===================== WindowsPacks (раньше — WindowsPacks.tsx) =====================
const KINDS = [
  { kind: "cursors", title: "Курсоры Windows", hint: "Файлы .cur/.ani с именами Arrow, Hand, Wait, IBeam, Help, AppStarting, No, SizeAll и т. п." },
  { kind: "sounds", title: "Звуки Windows", hint: "Файлы .wav: Default, SystemAsterisk, SystemExclamation, SystemHand, SystemNotification, DeviceConnect, DeviceDisconnect." },
];

function Pack({ kind, title, hint }: (typeof KINDS)[number]) {
  const [folder, setFolder] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (job: () => Promise<string>) => {
    setBusy(true);
    try { setNote(await job()); } catch (e) { setNote(String(e)); }
    setBusy(false);
  };
  return (
    <div className="settings-block">
      <label>{title}</label>
      <p className="hint">{hint}</p>
      <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="Путь к папке с набором" />
      <div>
        <button type="button" disabled={busy || !folder.trim()} onClick={() => void run(async () => `Применено файлов: ${await invoke<number>("pack_apply", { kind, folder })}`)}>Применить</button>{" "}
        <button type="button" disabled={busy} onClick={() => void run(async () => { await invoke("pack_restore", { kind }); return "Исходные значения восстановлены."; })}>Восстановить исходные</button>
      </div>
      {note && <p className="hint" role="status">{note}</p>}
    </div>
  );
}

function WindowsPacks() {
  return <>{KINDS.map((k) => <Pack key={k.kind} {...k} />)}</>;
}
