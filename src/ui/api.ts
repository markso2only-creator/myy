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

export interface ProviderInfo { id: string; name: string; base_url: string; has_key: boolean; enabled: string[] }
export const REMOTE_PREFIX = "remote::";
export const isRemote = (m: string) => m.startsWith(REMOTE_PREFIX);

export interface DiskInfo { mount: string; free: number; total: number }
export interface ModelStorageInfo { path: string; free: number | null; total: number | null; ollama_path: string; is_custom: boolean }
export interface SystemInfo { ram_total: number; cpu: string; cores: number; disks: DiskInfo[]; models_dir: string; models_dir_free: number | null }
export interface GgufFile { name: string; size: number; sha256: string | null }
export interface LlamaCfg { exe: string; port: number; args: string; running: boolean; model: string }
export interface PcSetting {
  id: string; group: string; label: string; note: string; kind: "choice" | "color" | "image";
  choices: { value: number; label: string }[]; supported: boolean; reason: string | null;
  current_value: number | null; current_text: string | null; has_default: boolean;
}
export interface PcInfo { windows: string; build: number; supported: boolean; settings: PcSetting[] }
export interface PcDesired { id: string; value: number | null; text: string | null }
export interface PcChange { id: string; label: string; from: string; to: string }
export interface PcApplied { backup_id: number; changes: PcChange[]; explorer_hint: boolean }
export interface PcBackup { id: number; ts: number; label: string; count: number; restored: boolean }
export interface UpdateCfg { repo: string; auto: boolean; current: string }
export interface UpdateInfo { current: string; latest: string; newer: boolean; url: string; asset: string | null; notes: string }
export interface RouterCfg {
  mode: "manual" | "auto" | "offline" | "online"; fast: string; code: string; smart: string; online: string; fallback: string;
  cloud_allowed: boolean; cloud_memory: boolean;
}
export interface ModelCaps { chat: boolean; code: boolean; vision: boolean; tools: boolean; reasoning: boolean; embedding: boolean; source: string }
export interface RoutePreview { kind: string; model: string; cloud: boolean; reason: string | null; fallback: string | null; error: string | null }
export interface RouterInfo { conversation_id: number; model: string; cloud: boolean; reason: string | null }

export interface AgentPlanItem { text: string; status: "pending" | "active" | "done" }
export interface AgentLogItem { n: number; tool: string; summary: string; risk: "safe" | "modify" | "danger"; status: string; result: string }
export interface AgentPending { id: string; tool: string; summary: string; risk: "safe" | "modify" | "danger"; details: string }
export interface AgentRun { run_id: number; goal: string; status: string; model: string; plan: AgentPlanItem[]; log: AgentLogItem[]; pending: AgentPending | null; summary: string; queue: string[] }
export interface AgentActionRec { n: number; ts: number; tool: string; summary: string; risk: string; status: string; result: string }
export interface AgentRunRec { id: number; goal: string; started_at: number; status: string; summary: string; actions: AgentActionRec[] }
export interface AgentSettings { defaults: string[]; extra: string[]; workspace: string; auto_modify: boolean }
export interface ImageIn { name: string; data: string; thumb: string }
export interface VisionPlan { target: "local" | "cloud" | "none"; model: string; reason: string; needs_consent: boolean; ocr_available: boolean }
export interface VisionCfg { model: string; cloud_model: string; installed_vision: string[] }
export interface AttachmentMeta { id: number; message_id: number; name: string; mime: string; thumb: string }
export interface WhisperModelFile { name: string; size: number }
export interface VoiceCfg { whisper_exe: string; whisper_model: string; models: WhisperModelFile[] }

export const api = {
  modelStorageGet: () => invoke<ModelStorageInfo>("model_storage_get"),
  modelStorageSet: (path: string) => invoke<ModelStorageInfo>("model_storage_set", { path }),
  modelStoragePick: () => invoke<string>("model_storage_pick"),
  modelStorageOpen: () => invoke<void>("model_storage_open"),
  agentStart: (goal: string) => invoke<void>("agent_start", { goal }),
  agentConfirm: (id: string, approve: boolean) => invoke<void>("agent_confirm", { id, approve }),
  agentStop: () => invoke<void>("agent_stop"),
  agentState: () => invoke<AgentRun>("agent_state"),
  agentHistory: (limit?: number) => invoke<AgentRunRec[]>("agent_history", { limit }),
  agentClearHistory: () => invoke<void>("agent_clear_history"),
  agentSettingsGet: () => invoke<AgentSettings>("agent_settings_get"),
  agentSettingsSet: (extra: string[], autoModify: boolean) => invoke<void>("agent_settings_set", { extra, autoModify }),
  voiceGet: () => invoke<VoiceCfg>("voice_get"),
  voiceSet: (whisperExe: string, whisperModel: string) => invoke<void>("voice_set", { whisperExe, whisperModel }),
  voiceModelDelete: (name: string) => invoke<void>("voice_model_delete", { name }),
  voiceRecognizers: () => invoke<string[]>("voice_recognizers"),
  voiceTranscribe: (engine: string, lang: string, wavB64: string) => invoke<string>("voice_transcribe", { engine, lang, wavB64 }),
  conversations: () => invoke<Conversation[]>("list_conversations"),
  create: () => invoke<Conversation>("create_conversation"),
  messages: (conversationId: number, limit?: number) => invoke<Message[]>("get_messages", { conversationId, limit: limit ?? null }),
  pcInfo: () => invoke<PcInfo>("pc_info"),
  pcPreview: (desired: PcDesired[]) => invoke<PcChange[]>("pc_preview", { desired }),
  pcApply: (desired: PcDesired[], label: string) => invoke<PcApplied>("pc_apply", { desired, label }),
  pcBackups: () => invoke<PcBackup[]>("pc_backups"),
  pcRestore: (id: number) => invoke<string>("pc_restore", { id }),
  pcUndoLast: () => invoke<string>("pc_undo_last"),
  pcReset: () => invoke<PcApplied>("pc_reset"),
  pcRestartExplorer: () => invoke<void>("pc_restart_explorer"),
  updateGet: () => invoke<UpdateCfg>("update_get"),
  updateSet: (repo: string, auto: boolean) => invoke<void>("update_set", { repo, auto }),
  updateCheck: () => invoke<UpdateInfo>("update_check"),
  send: (conversationId: number, text: string, images?: ImageIn[], imageMode?: "ocr", cloudConsent?: boolean) =>
    invoke<SendOutcome>("send_message", { conversationId, text, images, imageMode, cloudConsent }),
  visionPlan: () => invoke<VisionPlan>("vision_plan"),
  visionOcr: (image: ImageIn, lang: string) => invoke<string>("vision_ocr", { image, lang }),
  visionGet: () => invoke<VisionCfg>("vision_get"),
  visionSet: (model: string, cloudModel: string) => invoke<void>("vision_set", { model, cloudModel }),
  attachmentsFor: (conversationId: number) => invoke<AttachmentMeta[]>("attachments_for", { conversationId }),
  attachmentFull: (id: number) => invoke<{ mime: string; data: string }>("attachment_full", { id }),
  stop: () => invoke<void>("stop_generation"),
  remove: (conversationId: number) => invoke<void>("delete_conversation", { conversationId }),
  clear: () => invoke<void>("clear_history"),
  settings: () => invoke<AiSettings>("get_settings"),
  saveSettings: (settings: AiSettings) => invoke<void>("save_settings", { settings }),
  status: () => invoke<OllamaStatus>("ollama_status"),
  startOllama: () => invoke<void>("start_ollama"),
  restartOllama: () => invoke<void>("restart_ollama"),
  pull: (name: string) => invoke<void>("pull_model", { name }),
  sphereVisible: () => invoke<boolean>("get_sphere_visible"),
  setSphereVisible: (visible: boolean) => invoke<void>("set_sphere_visible", { visible }),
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
  providerSave: (id: string | null, name: string, baseUrl: string, apiKey: string | null) =>
    invoke<ProviderInfo>("provider_save", { id, name, baseUrl, apiKey }),
  providerDelete: (id: string) => invoke<void>("provider_delete", { id }),
  providerSetEnabled: (id: string, models: string[]) => invoke<void>("provider_set_enabled", { id, models }),
  providerModels: (id: string) => invoke<string[]>("provider_models", { id }),
  setupDone: () => invoke<boolean>("setup_done"),
  setupSet: (done: boolean) => invoke<void>("setup_set", { done }),
  installOllama: () => invoke<void>("install_ollama"),
  systemInfo: () => invoke<SystemInfo>("system_info"),
  ollamaDelete: (name: string) => invoke<void>("ollama_delete", { name }),
  ggufList: () => invoke<GgufFile[]>("gguf_list"),
  ggufDelete: (name: string) => invoke<void>("gguf_delete", { name }),
  ggufCancel: () => invoke<void>("gguf_cancel"),
  ggufDownload: (url: string, filename: string, sha256: string | null) => invoke<void>("gguf_download", { url, filename, sha256 }),
  ggufVerify: (name: string) => invoke<string>("gguf_verify", { name }),
  ggufImport: (file: string, model: string) => invoke<void>("gguf_import", { file, model }),
  llamacppGet: () => invoke<LlamaCfg>("llamacpp_get"),
  llamacppSet: (exe: string, port: number, args: string) => invoke<void>("llamacpp_set", { exe, port, args }),
  llamacppStart: (file: string) => invoke<string>("llamacpp_start", { file }),
  llamacppStop: () => invoke<void>("llamacpp_stop"),
  routerGet: () => invoke<RouterCfg>("router_get"),
  routerLast: () => invoke<RouterInfo | null>("router_last"),
  routerPreview: (text: string, research: boolean, task: boolean) => invoke<RoutePreview>("router_preview", { text, research, task }),
  modelCaps: (model: string) => invoke<ModelCaps>("model_caps", { model }),
  routerSave: (cfg: RouterCfg) => invoke<void>("router_save", { cfg }),
  multiAsk: (prompt: string, models: string[], run: number) => invoke<void>("multi_ask", { prompt, models, run }),
  multiStop: () => invoke<void>("multi_stop"),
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
