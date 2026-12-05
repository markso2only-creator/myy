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

export interface ModelStat { model: string; requests: number; avg_ms: number; gen_tokens: number }
export interface DayStat { day: string; requests: number }
export interface StatsSummary {
  requests: number; avg_ms: number; prompt_tokens: number; gen_tokens: number; avg_tps: number;
  uptime_secs: number; conversations: number; messages: number; models: ModelStat[]; days: DayStat[];
}

export interface ProviderInfo { id: string; name: string; base_url: string; has_key: boolean; enabled: string[]; consent: boolean; local: boolean }
export interface ProviderTest { models: number; ms: number }
export interface EngineInfo { kind: "local" | "cloud"; model: string; configured: boolean }
export interface CatalogModel {
  id: string; title: string; group: "fast" | "balance" | "code" | "think" | "heavy"; purpose: string;
  ollama: string | null; gguf: { repo: string; file: string } | null;
  size_gb: number; ram_gb: number; license: string;
}
export interface SysInfo { ram_total_mb: number; ram_free_mb: number; disk_free_mb: number; cpu_threads: number }
export interface GgufModel { file: string; size: number }
export interface LlamaStatus {
  runtime_installed: boolean; runtime_version: string | null; models: GgufModel[]; models_dir: string; running: string | null;
}
export interface PullProgress { name: string; status: string; total: number; completed: number }
export type EngineMode = "auto" | "offline" | "online" | "manual";
export interface EngineConfig { mode: EngineMode; local_default: string; cloud_default: string }
export interface EngineUsed { kind: "local" | "cloud"; model: string; switched: boolean; notice: string | null }
export interface EngineHealth { internet: boolean; cloud_cooldown: boolean }
export const GGUF_PREFIX = "gguf::";
export const REMOTE_PREFIX = "remote::";
export const isRemote = (m: string) => m.startsWith(REMOTE_PREFIX);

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
  providersList: () => invoke<ProviderInfo[]>("providers_list"),
  providerSave: (id: string | null, name: string, baseUrl: string, apiKey: string | null, consent?: boolean) =>
    invoke<ProviderInfo>("provider_save", { id, name, baseUrl, apiKey, consent }),
  providerTest: (id: string) => invoke<ProviderTest>("provider_test", { id }),
  providerSetConsent: (id: string, consent: boolean) => invoke<void>("provider_set_consent", { id, consent }),
  providerDelete: (id: string) => invoke<void>("provider_delete", { id }),
  providerSetEnabled: (id: string, models: string[]) => invoke<void>("provider_set_enabled", { id, models }),
  providerModels: (id: string) => invoke<string[]>("provider_models", { id }),
  catalog: () => invoke<CatalogModel[]>("catalog_list"),
  sysInfo: () => invoke<SysInfo>("system_info"),
  llamaStatus: () => invoke<LlamaStatus>("llama_status"),
  llamaStop: () => invoke<void>("llama_stop"),
  llamaInstall: () => invoke<void>("llama_install_runtime"),
  llamaDownload: (id: string) => invoke<string>("llama_download_model", { id }),
  llamaDelete: (file: string) => invoke<void>("llama_delete_model", { file }),
  ollamaDelete: (name: string) => invoke<void>("ollama_delete_model", { name }),
  engineConfig: () => invoke<EngineConfig>("engine_get_config"),
  engineSetMode: (mode: EngineMode) => invoke<string>("engine_set_mode", { mode }),
  engineSetDefaults: (local: string, cloud: string) => invoke<void>("engine_set_defaults", { local, cloud }),
  engineCheck: () => invoke<EngineHealth>("engine_check"),
  engineInfo: () => invoke<EngineInfo>("engine_info"),
  statsSummary: (days: number) => invoke<StatsSummary>("stats_summary", { days }),
  statsClear: () => invoke<void>("stats_clear"),
  memoryList: () => invoke<MemoryItem[]>("memory_list"),
  memoryAdd: (text: string) => invoke<MemoryItem>("memory_add", { text }),
  memoryUpdate: (id: number, text: string) => invoke<void>("memory_update", { id, text }),
  memoryDelete: (id: number) => invoke<void>("memory_delete", { id }),
  memoryClear: () => invoke<void>("memory_clear"),
  webMode: () => invoke<WebMode>("get_web_mode"),
  setWebMode: (mode: WebMode) => invoke<WebMode>("set_web_mode", { mode }),
  cancelPull: () => invoke<void>("cancel_pull"),
};
