import { invoke } from "@tauri-apps/api/core";

export type SphereState = "idle" | "listening" | "thinking" | "speaking" | "error";
export type Role = "user" | "assistant";

export interface Conversation { id: number; title: string; createdAt: number; updatedAt: number }
export interface ChatMessage { id: number; conversationId: number; role: Role; content: string; createdAt: number }

export const api = {
  listConversations: () => invoke<Conversation[]>("list_conversations"),
  createConversation: () => invoke<Conversation>("create_conversation"),
  getMessages: (conversationId: number) => invoke<ChatMessage[]>("get_messages", { conversationId }),
  addMessage: (conversationId: number, role: Role, content: string) =>
    invoke<ChatMessage>("add_message", { conversationId, role, content }),
  deleteConversation: (id: number) => invoke<void>("delete_conversation", { id }),
  clearHistory: () => invoke<void>("clear_history"),
  askAi: (conversationId: number) => invoke<ChatMessage>("ask_ai", { conversationId }),
  setSphereState: (state: SphereState) => invoke<void>("set_sphere_state", { state }),
};
