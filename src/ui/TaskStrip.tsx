import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, TaskView } from "./api";

const ACTIVE = ["planning", "running", "paused", "verifying"];

function label(t: TaskView): string {
  switch (t.status) {
    case "planning": return "Составляю план…";
    case "running": return `Этап ${t.current + 1} из ${t.steps.length}: ${t.steps[t.current]?.title ?? ""}`;
    case "paused": return t.note || "Пауза";
    case "verifying": return "Проверяю результат…";
    case "done": return "Задача выполнена";
    case "cancelled": return "Задача отменена";
    default: return `Ошибка: ${t.note || "не удалось выполнить задачу"}`;
  }
}

/** Текущая задача планировщика: этап, прогресс, пауза / продолжить / отмена. */
export default function TaskStrip() {
  const [task, setTask] = useState<TaskView | null>(null);

  useEffect(() => {
    api.taskStatus().then(setTask).catch(() => {});
    const un = listen<TaskView>("task-update", (e) => setTask(e.payload));
    return () => { un.then((f) => f()); };
  }, []);

  // Завершённую задачу показываем несколько секунд и убираем.
  useEffect(() => {
    if (!task || ACTIVE.includes(task.status)) return;
    const t = setTimeout(() => { setTask(null); api.taskDismiss().catch(() => {}); }, 6000);
    return () => clearTimeout(t);
  }, [task]);

  if (!task) return null;
  const active = ACTIVE.includes(task.status);
  const done = task.steps.filter((s) => s.status === "done").length;
  const pct = task.status === "done" ? 100 : task.steps.length ? Math.round((done / task.steps.length) * 100) : 4;

  return (
    <div className={`task-strip ${task.status}`} role="status">
      <div className="task-head">
        <span className="task-title" title={task.title}>{task.title}</span>
        <span className="task-btns">
          {task.status === "running" && <button className="txt-btn" onClick={() => api.taskPause().catch(() => {})}>Пауза</button>}
          {task.status === "paused" && <button className="txt-btn" onClick={() => api.taskResume().catch(() => {})}>Продолжить</button>}
          {active && <button className="txt-btn" onClick={() => api.taskCancel().catch(() => {})}>Отмена</button>}
        </span>
      </div>
      <div className="task-label">{label(task)}</div>
      <div className="task-bar"><div className="task-fill" style={{ width: `${pct}%` }} /></div>
    </div>
  );
}
