import { create } from "zustand";
import type { Conversation, ModelLoadProgress } from "@/modules/chat/chat-types";
import { artifactByteLength, MAX_ARTIFACT_BYTES, normalizeArtifact } from "@/modules/chat/artifact";
import {
  clearConversationItems,
  deleteConversationItem,
  loadConversationIndex,
  loadConversationItem,
  saveConversationIndex,
  saveConversationItem,
  toConversationIndexEntry,
  type ConversationIndexEntry,
} from "@/lib/conversation-storage";
import { normalizeAttachment } from "@/lib/message-attachments";
import { notifyMemoryDeletion } from "@/modules/memory/memory-lifecycle";

/**
 * Single indexed, encrypted conversation store.
 *
 * `conversations` holds only the lightweight sidebar index (loaded at startup).
 * Full transcripts live in `loadedConversations` and are loaded on demand when
 * selected, with per-conversation encrypted persistence.
 */

type ConversationHydrationState = "loading" | "ready";

function normalizeConversation(conv: Conversation): Conversation {
  return {
    ...conv,
    messages: conv.messages.map((msg) => ({
      ...msg,
      attachments: msg.attachments?.map(normalizeAttachment),
    })),
  };
}

function indexEntryEqual(a: ConversationIndexEntry, b: ConversationIndexEntry): boolean {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.projectId === b.projectId &&
    a.modelId === b.modelId &&
    a.projectPath === b.projectPath &&
    a.hasAgentSession === b.hasAgentSession
  );
}

type ChatStore = {
  conversations: ConversationIndexEntry[];
  loadedConversations: Record<string, Conversation>;
  activeConversationId: string | null;
  hydrationState: ConversationHydrationState;
  modelLoadProgress: ModelLoadProgress;
  hydrateConversations: () => Promise<void>;
  loadConversation: (id: string) => Promise<Conversation | null>;
  upsertConversation: (conversation: Conversation, options?: { persist?: boolean }) => void;
  setActiveConversationId: (id: string | null) => void;
  moveConversation: (id: string, projectId?: string) => void;
  clearProject: (projectId: string) => void;
  deleteConversation: (id: string) => void;
  deleteAllConversations: () => void;
  renameConversation: (id: string, title: string) => void;
  updateAssistantDocument: (messageId: string, title: string, content: string) => boolean;
  setModelLoadProgress: (progress: ModelLoadProgress) => void;
};

let hydratePromise: Promise<void> | null = null;

export const useChatStore = create<ChatStore>((set, get) => ({
  conversations: [],
  loadedConversations: {},
  activeConversationId: null,
  hydrationState: "loading",
  modelLoadProgress: null,
  hydrateConversations: async () => {
    if (get().hydrationState === "ready") return;
    hydratePromise ??= (async () => {
      let entries: ConversationIndexEntry[];
      try {
        const result = await loadConversationIndex();
        entries = result.entries;
      } catch {
        // The storage layer surfaces a persistent banner and blocks writes so
        // recovery data cannot be overwritten. Keep the rest of the app usable.
        entries = [];
      }
      set({
        conversations: entries,
        activeConversationId: entries[0]?.id ?? null,
        hydrationState: "ready",
      });
    })().finally(() => {
      hydratePromise = null;
    });
    await hydratePromise;
  },
  loadConversation: async (id) => {
    const cached = get().loadedConversations[id];
    if (cached) return cached;
    try {
      const loaded = await loadConversationItem(id);
      if (!loaded) return null;
      const normalized = normalizeConversation(loaded);
      set((state) => ({
        loadedConversations: { ...state.loadedConversations, [id]: normalized },
      }));
      return normalized;
    } catch {
      return null;
    }
  },
  upsertConversation: (conversation, options) => {
    const persist = options?.persist !== false;
    const entry = toConversationIndexEntry(conversation);
    let indexChanged = false;
    set((state) => {
      const existingIndex = state.conversations.findIndex((item) => item.id === conversation.id);
      const nextIndex = [...state.conversations];
      if (existingIndex >= 0) {
        if (!indexEntryEqual(nextIndex[existingIndex], entry)) {
          nextIndex[existingIndex] = entry;
          indexChanged = true;
        }
      } else {
        nextIndex.unshift(entry);
        indexChanged = true;
      }
      return {
        conversations: indexChanged ? nextIndex : state.conversations,
        loadedConversations: { ...state.loadedConversations, [conversation.id]: conversation },
      };
    });
    if (persist) {
      void saveConversationItem(conversation);
      if (indexChanged) {
        void saveConversationIndex(get().conversations);
      }
    }
  },
  setActiveConversationId: (id) => set({ activeConversationId: id }),
  moveConversation: (id, projectId) => {
    set((state) => {
      const conversations = state.conversations.map((entry) =>
        entry.id === id ? { ...entry, projectId } : entry,
      );
      const loaded = state.loadedConversations[id];
      const nextLoaded = loaded
        ? {
            ...state.loadedConversations,
            [id]: {
              ...loaded,
              projectId,
              agentSession: loaded.agentSession ? { ...loaded.agentSession, projectId } : undefined,
            },
          }
        : state.loadedConversations;
      void saveConversationIndex(conversations);
      if (nextLoaded[id]) {
        void saveConversationItem(nextLoaded[id]);
      } else {
        void get()
          .loadConversation(id)
          .then((conv) => {
            if (!conv) return;
            const updated: Conversation = {
              ...conv,
              projectId,
              agentSession: conv.agentSession ? { ...conv.agentSession, projectId } : undefined,
            };
            set((s) => ({
              loadedConversations: { ...s.loadedConversations, [id]: updated },
            }));
            void saveConversationItem(updated);
          });
      }
      return { conversations, loadedConversations: nextLoaded };
    });
  },
  clearProject: (projectId) => {
    const affectedIds = get()
      .conversations.filter((entry) => entry.projectId === projectId)
      .map((entry) => entry.id);
    if (affectedIds.length === 0) return;
    set((state) => {
      const conversations = state.conversations.map((entry) =>
        entry.projectId === projectId ? { ...entry, projectId: undefined } : entry,
      );
      const nextLoaded = { ...state.loadedConversations };
      for (const id of affectedIds) {
        const loaded = nextLoaded[id];
        if (loaded) {
          nextLoaded[id] = {
            ...loaded,
            projectId: undefined,
            agentSession: loaded.agentSession
              ? { ...loaded.agentSession, projectId: undefined }
              : undefined,
          };
          void saveConversationItem(nextLoaded[id]);
        } else {
          void get()
            .loadConversation(id)
            .then((conv) => {
              if (!conv) return;
              const updated: Conversation = {
                ...conv,
                projectId: undefined,
                agentSession: conv.agentSession
                  ? { ...conv.agentSession, projectId: undefined }
                  : undefined,
              };
              set((s) => ({
                loadedConversations: { ...s.loadedConversations, [id]: updated },
              }));
              void saveConversationItem(updated);
            });
        }
      }
      void saveConversationIndex(conversations);
      return { conversations, loadedConversations: nextLoaded };
    });
  },
  deleteConversation: (id) => {
    notifyMemoryDeletion({ sourceType: "chat", sourceId: id });
    set((state) => {
      const conversations = state.conversations.filter((entry) => entry.id !== id);
      const { [id]: _removed, ...restLoaded } = state.loadedConversations;
      void deleteConversationItem(id);
      void saveConversationIndex(conversations);
      return {
        conversations,
        loadedConversations: restLoaded,
        activeConversationId:
          state.activeConversationId === id ? conversations[0]?.id ?? null : state.activeConversationId,
      };
    });
  },
  deleteAllConversations: () => {
    for (const entry of get().conversations) {
      notifyMemoryDeletion({ sourceType: "chat", sourceId: entry.id });
    }
    void clearConversationItems();
    void saveConversationIndex([]);
    set({ conversations: [], loadedConversations: {}, activeConversationId: null });
  },
  renameConversation: (id, title) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const limited = trimmed.length > 80 ? trimmed.slice(0, 80) : trimmed;
    set((state) => {
      const conversations = state.conversations.map((entry) =>
        entry.id === id ? { ...entry, title: limited } : entry,
      );
      const loaded = state.loadedConversations[id];
      const nextLoaded = loaded
        ? {
            ...state.loadedConversations,
            [id]: {
              ...loaded,
              title: limited,
              agentSession: loaded.agentSession ? { ...loaded.agentSession, title: limited } : undefined,
            },
          }
        : state.loadedConversations;
      void saveConversationIndex(conversations);
      if (nextLoaded[id]) {
        void saveConversationItem(nextLoaded[id]);
      } else {
        void get()
          .loadConversation(id)
          .then((conv) => {
            if (!conv) return;
            const updated: Conversation = {
              ...conv,
              title: limited,
              agentSession: conv.agentSession ? { ...conv.agentSession, title: limited } : undefined,
            };
            set((s) => ({
              loadedConversations: { ...s.loadedConversations, [id]: updated },
            }));
            void saveConversationItem(updated);
          });
      }
      return { conversations, loadedConversations: nextLoaded };
    });
  },
  updateAssistantDocument: (messageId, title, content) => {
    if (artifactByteLength(content) > MAX_ARTIFACT_BYTES) return false;
    let updated = false;
    set((state) => {
      let changedConv: Conversation | null = null;
      const nextLoaded = { ...state.loadedConversations };
      for (const [id, conversation] of Object.entries(state.loadedConversations)) {
        let conversationUpdated = false;
        const messages = conversation.messages.map((message) => {
          const existing = message.artifact;
          if (message.id !== messageId || message.role !== "assistant" || existing?.format !== "document") return message;
          const normalized = normalizeArtifact({ ...existing, title, content }, existing.id, existing.createdAt);
          if (!normalized.ok) return message;
          updated = conversationUpdated = true;
          return { ...message, artifact: normalized.artifact };
        });
        if (conversationUpdated) {
          changedConv = { ...conversation, messages, updatedAt: Date.now() };
          nextLoaded[id] = changedConv;
          break;
        }
      }
      if (!updated || !changedConv) return state;
      const savedConv = changedConv;
      const conversations = state.conversations.map((entry) =>
        entry.id === savedConv.id ? { ...entry, updatedAt: savedConv.updatedAt } : entry,
      );
      void saveConversationItem(savedConv);
      void saveConversationIndex(conversations);
      return { conversations, loadedConversations: nextLoaded };
    });
    return updated;
  },
  setModelLoadProgress: (progress) => set({ modelLoadProgress: progress }),
}));
