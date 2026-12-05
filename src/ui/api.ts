import { invoke } from "@tauri-apps/api/core";

export interface Conversation { id: number; title: string; updated_at: number; preview: string }
export interface Message {
  id: number;
  conversation_id: number;
  role: "user" | "assistant";
  content: string;
  created_at: number;
}
export interface SendOutcome {
  user: Message;
  assistant: Message | null;
  error: string | null;
  error_kind: string | null;
}
export interface MemoryItem {
  id: number;
  text: string;
  kind: "fact" | "preference" | "project" | "decision";
  created_at: number;
  updated_at: number;
}
export type TaskStatus = "planning" | "running" | "paused" | "verifying" | "done" | "cancelled" | "failed";
export interface TaskStep { title: string; status: "pending" | "running" | "done" }
export interface TaskView {
  conversation_id: number;
  title: string;
  status: TaskStatus;
  steps: TaskStep[];
  current: number;
  note: string;
}
export type WebMode = "auto" | "on" | "off";
export const WEB_NEXT: Record<WebMode, WebMode> = { auto: "on", on: "off", off: "auto" };
export const WEB_LABEL: Record<WebMode, string> = {
  auto: "Авто: ищу в интернете только когда нужно",
  on: "Включён: ищу на каждый вопрос",
  off: "Выключен: без интернета",
};
export interface AiSettings { host: string; model: string; system_prompt: string }
export interface OllamaModel { name: string; size: number }
export interface OllamaStatus {
  state: "running" | "not_running" | "not_installed";
  version: string | null;
  models: OllamaModel[];
  error: string | null;
}

export const api = {
  conversations: () => invoke<Conversation[]>("list_conversations"),
  create: () => invoke<Conversation>("create_conversation"),
  messages: (conversationId: number) => invoke<Message[]>("get_messages", { conversationId }),
  send: (conversationId: number, text: string) =>
    invoke<SendOutcome>("send_message", { conversationId, text }),
  stop: () => invoke<void>("stop_generation"),
  remove: (conversationId: number) => invoke<void>("delete_conversation", { conversationId }),
  clear: () => invoke<void>("clear_history"),
  settings: () => invoke<AiSettings>("get_settings"),
  saveSettings: (settings: AiSettings) => invoke<void>("save_settings", { settings }),
  status: () => invoke<OllamaStatus>("ollama_status"),
  startOllama: () => invoke<void>("start_ollama"),
  pull: (name: string) => invoke<void>("pull_model", { name }),
  autostart: () => invoke<boolean>("get_autostart"),
  setAutostart: (enabled: boolean) => invoke<boolean>("set_autostart", { enabled }),
  web: () => invoke<boolean>("get_web"),
  setWeb: (enabled: boolean) => invoke<boolean>("set_web", { enabled }),
  warmup: () => invoke<void>("warmup_model"),
  taskStatus: () => invoke<TaskView | null>("task_status"),
  taskPause: () => invoke<void>("task_pause"),
  taskResume: () => invoke<void>("task_resume"),
  taskCancel: () => invoke<void>("task_cancel"),
  taskDismiss: () => invoke<void>("task_dismiss"),
  memoryList: () => invoke<MemoryItem[]>("memory_list"),
  memoryAdd: (text: string) => invoke<MemoryItem>("memory_add", { text }),
  memoryUpdate: (id: number, text: string) => invoke<void>("memory_update", { id, text }),
  memoryDelete: (id: number) => invoke<void>("memory_delete", { id }),
  memoryClear: () => invoke<void>("memory_clear"),
  webMode: () => invoke<WebMode>("get_web_mode"),
  setWebMode: (mode: WebMode) => invoke<WebMode>("set_web_mode", { mode }),
  cancelPull: () => invoke<void>("cancel_pull"),
};
