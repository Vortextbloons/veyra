import { beforeEach, describe, expect, it, vi } from "vitest";

type ChatEntry = { id: string; projectId?: string };

const mocks = vi.hoisted(() => ({
  chat: {
    conversations: [] as ChatEntry[],
    loadedConversations: {} as Record<string, ChatEntry>,
    activeConversationId: null as string | null,
  },
  chatSetState: vi.fn(),
  agent: {
    sessions: [] as ChatEntry[],
    activeSessionId: null as string | null,
  },
  agentSetState: vi.fn(),
  dropLockedMemories: vi.fn(),
}));

vi.mock("@/stores/chat-store", () => ({
  useChatStore: {
    getState: () => mocks.chat,
    setState: (patch: Record<string, unknown>) => {
      mocks.chatSetState(patch);
      Object.assign(mocks.chat, patch);
    },
  },
}));

vi.mock("@/modules/agents/agent-store", () => ({
  useAgentStore: {
    getState: () => mocks.agent,
    setState: (updater: (state: typeof mocks.agent) => Record<string, unknown>) => {
      const patch = updater(mocks.agent);
      mocks.agentSetState(patch);
      Object.assign(mocks.agent, patch);
    },
  },
}));

vi.mock("@/modules/memory/memory-store", () => ({
  useMemoryStore: { getState: () => ({ dropLockedMemories: mocks.dropLockedMemories }) },
}));

vi.mock("@/lib/project-vault", () => ({}));
vi.mock("@/modules/projects/vault-session-store", () => ({
  useVaultSessionStore: { getState: () => ({}) },
}));
vi.mock("@/modules/projects/locked-project-registry", () => ({
  addLockedProjectId: vi.fn(),
  removeLockedProjectId: vi.fn(),
  getLockedProjectIds: vi.fn(() => new Set<string>()),
  isLockedProjectId: vi.fn(() => false),
  setLockedProjectIds: vi.fn(() => new Set<string>()),
  stripLockedConversations: vi.fn(),
  stripLockedMemories: vi.fn(),
}));

import { purgeProjectFromSharedStores } from "@/modules/projects/locked-project-storage";

beforeEach(() => {
  mocks.chat = {
    conversations: [],
    loadedConversations: {},
    activeConversationId: null,
  };
  mocks.agent = { sessions: [], activeSessionId: null };
  mocks.chatSetState.mockClear();
  mocks.agentSetState.mockClear();
  mocks.dropLockedMemories.mockClear();
});

describe("purgeProjectFromSharedStores", () => {
  it("keeps the lock-registration behavior: clear the active id, leave memories alone", () => {
    mocks.chat = {
      conversations: [{ id: "a", projectId: "p" }, { id: "b" }],
      loadedConversations: { a: { id: "a", projectId: "p" } },
      activeConversationId: "a",
    };
    mocks.agent = { sessions: [{ id: "s", projectId: "p" }], activeSessionId: "s" };

    purgeProjectFromSharedStores("p");

    expect(mocks.chat).toEqual({
      conversations: [{ id: "b" }],
      loadedConversations: {},
      activeConversationId: null,
    });
    expect(mocks.agent).toEqual({ sessions: [], activeSessionId: null });
    expect(mocks.dropLockedMemories).not.toHaveBeenCalled();
  });

  it("keeps the conceal behavior: sweep orphaned loaded chats, fall back to the next chat, drop memories", () => {
    mocks.chat = {
      conversations: [{ id: "a", projectId: "p" }, { id: "b" }, { id: "c" }],
      loadedConversations: {
        a: { id: "a", projectId: "p" },
        orphan: { id: "orphan", projectId: "p" },
      },
      activeConversationId: "a",
    };
    mocks.agent = { sessions: [{ id: "s", projectId: "p" }, { id: "t" }], activeSessionId: "s" };

    purgeProjectFromSharedStores("p", { keepActiveConversation: true, dropMemories: true });

    expect(mocks.chat).toEqual({
      conversations: [{ id: "b" }, { id: "c" }],
      loadedConversations: {},
      activeConversationId: "b",
    });
    expect(mocks.agent).toEqual({ sessions: [{ id: "t" }], activeSessionId: null });
    expect(mocks.dropLockedMemories).toHaveBeenCalledWith("p");
  });

  it("does not sweep orphaned loaded chats for lock registration", () => {
    const orphan = { id: "orphan", projectId: "p" };
    mocks.chat = {
      conversations: [],
      loadedConversations: { orphan },
      activeConversationId: "other",
    };

    purgeProjectFromSharedStores("p");

    expect(mocks.chatSetState).not.toHaveBeenCalled();
    expect(mocks.chat.loadedConversations).toEqual({ orphan });
    expect(mocks.chat.activeConversationId).toBe("other");
    expect(mocks.dropLockedMemories).not.toHaveBeenCalled();
  });
});
