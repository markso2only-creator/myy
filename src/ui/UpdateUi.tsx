import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, UpdateCfg, UpdateInfo } from "./api";

// Проверка обновлений через GitHub Releases. Ничего не устанавливается автоматически:
// PRISM открывает страницу загрузки, а установщик обновляет программу поверх, сохраняя данные.
export function UpdatePanel() {
  const [cfg, setCfg] = useState<UpdateCfg | null>(null);
  const [repo, setRepo] = useState("");
  const [auto, setAuto] = useState(false);
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.updateGet().then((c) => { setCfg(c); setRepo(c.repo); setAuto(c.auto); }).catch((e) => setMsg(String(e)));
  }, []);

  const save = async () => {
    try { await api.updateSet(repo.trim(), auto); setMsg("Сохранено."); } catch (e) { setMsg(String(e)); }
  };

  const check = async () => {
    setBusy(true); setMsg(""); setInfo(null);
    try {
      await api.updateSet(repo.trim(), auto);
      setInfo(await api.updateCheck());
    } catch (e) { setMsg(String(e)); }
    finally { setBusy(false); }
  };

  return (
    <div className="settings-block">
      <label>Обновления{cfg ? ` (установлена версия ${cfg.current})` : ""}</label>
      <input placeholder="Репозиторий GitHub с релизами, например владелец/prism" value={repo} onChange={(e) => setRepo(e.target.value)} />
      <label className="check">
        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
        Проверять при запуске (не чаще раза в сутки)
      </label>
      <div className="row">
        <button type="button" className="txt-btn" onClick={() => void save()}>Сохранить</button>
        <button type="button" className="txt-btn on" disabled={busy || !repo.trim()} onClick={() => void check()}>{busy ? "Проверяю…" : "Проверить обновления"}</button>
      </div>
      {info && (info.newer ? (
        <div className="row">
          <span className="badge">Доступна версия {info.latest}</span>
          <button type="button" className="txt-btn on" onClick={() => void openUrl(info.asset ?? info.url)}>Скачать установщик</button>
          <button type="button" className="txt-btn" onClick={() => void openUrl(info.url)}>Что нового</button>
        </div>
      ) : <p className="hint">У вас последняя версия ({info.current}).</p>)}
      {msg && <p className="hint">{msg}</p>}
      <p className="hint">Запустите скачанный установщик: он обновит PRISM поверх, настройки, история и память сохранятся. В режиме Offline проверка отключена.</p>
    </div>
  );
}
