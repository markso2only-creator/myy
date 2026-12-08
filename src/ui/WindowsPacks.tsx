import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";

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

export default function WindowsPacks() {
  return <>{KINDS.map((k) => <Pack key={k.kind} {...k} />)}</>;
}
