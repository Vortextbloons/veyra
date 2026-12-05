import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSession } from "@/modules/agents/agent-types";
import type { Conversation } from "@/modules/chat/chat-types";

const mocks = vi.hoisted(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  });
  return {
    saveIndex: vi.fn().mockResolvedValue(undefined),
    saveItem: vi.fn().mockResolvedValue(undefined),
    deleteItem: vi.fn().mockResolvedValue(undefined),
    loadItem: vi.fn().mockResolvedValue(null),
  };
});

vi.mock("@/lib/conversation-storage", () => ({
  saveConversationIndex: mocks.saveIndex,
  saveConversationItem: mocks.saveItem,
  deleteConversationItem: mocks.deleteItem,
  clearConversationItems: vi.fn().mockResolvedValue(undefined),
  loadConversationIndex: vi.fn().mockResolvedValue({ entries: [], importedLegacy: false }),
  loadConversationItem: mocks.loadItem,
  toConversationIndexEntry: (conversation: Conversation) => ({
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    ...(conversation.projectId ? { projectId: conversation.projectId } : {}),
    ...(conversation.agentSession?.model ? { modelId: conversation.agentSession.model } : {}),
    ...(conversation.agentSession?.projectPath ? { projectPath: conversation.agentSession.projectPath } : {}),
    ...(conversation.agentSession ? { hasAgentSession: true } : {}),
  }),
}));

import { useAgentStore } from "@/modules/agents/agent-store";
import { useChatStore } from "@/stores/chat-store";
import { flushPiConversations, initializePiConversations } from "@/modules/agents/pi-conversation-storage";

const session: AgentSession = {
  id: "pi-session",
  runtime: "pi",
  mode: "chat",
  status: "running",
  projectPath: "",
  prompt: "Question",
  title: "Question",
  model: "test",
  startedAt: 1,
  events: [
    { id: "u", type: "status", title: "Prompt", detail: "Question", at: 1 },
    { id: "a", type: "output", title: "Pi", detail: "Answer", at: 2 },
  ],
};

describe("encrypted Pi conversation history", () => {
  beforeEach(() => {
    mocks.saveIndex.mockClear();
    mocks.saveItem.mockClear();
    mocks.deleteItem.mockClear();
    mocks.loadItem.mockReset().mockResolvedValue(null);
  });

  it("loads only the active transcript at startup and preserves old index entries", async () => {
    const restoredConv: Conversation = {
      id: session.id,
      title: session.title,
      createdAt: 1,
      updatedAt: 2,
      messages: [],
      agentSession: { ...session, status: "stopped" },
    };
    mocks.loadItem.mockResolvedValueOnce(restoredConv);

    useChatStore.setState({
      hydrationState: "ready",
      activeConversationId: session.id,
      conversations: [
        { id: "legacy", title: "Old chat", createdAt: 1, updatedAt: 2 },
        { id: session.id, title: session.title, createdAt: 1, updatedAt: 2, hasAgentSession: true },
      ],
      loadedConversations: {},
    });
    useAgentStore.setState({ sessions: [], activeSessionId: null });

    initializePiConversations();
    await vi.waitFor(() => {
      expect(useAgentStore.getState().sessions).toHaveLength(1);
    });

    expect(mocks.loadItem).toHaveBeenCalledWith(session.id);
    expect(useAgentStore.getState().sessions[0]).toMatchObject({ id: session.id, status: "stopped" });
    expect(useChatStore.getState().conversations.map((item) => item.id)).toContain("legacy");
    expect(mocks.saveIndex).not.toHaveBeenCalled();
    expect(mocks.saveItem).not.toHaveBeenCalled();
  });

  it("saves partial output as recoverable stopped work and deletes linked history", () => {
    useChatStore.setState({
      conversations: [{ id: "legacy", title: "Old chat", createdAt: 1, updatedAt: 2 }],
      loadedConversations: {},
    });
    useAgentStore.setState({ sessions: [session] });
    flushPiConversations();
    const saved = useChatStore.getState().loadedConversations[session.id];
    expect(saved?.agentSession?.status).toBe("stopped");
    expect(saved?.messages.map((message) => message.content)).toEqual(["Question", "Answer"]);
    expect(mocks.saveItem).toHaveBeenCalledWith(expect.objectContaining({ id: session.id }));
    const raw = localStorage.getItem("veyra-agent-store");
    expect(raw).not.toContain('"events"');

    useAgentStore.setState({ sessions: [] });
    flushPiConversations();
    expect(useChatStore.getState().conversations.some((item) => item.id === session.id)).toBe(false);
    expect(useChatStore.getState().conversations.some((item) => item.id === "legacy")).toBe(true);
    expect(mocks.deleteItem).toHaveBeenCalledWith(session.id);
  });

  it("persists a moved Pi session with its new project assignment", () => {
    useAgentStore.setState({ sessions: [{ ...session, status: "stopped", projectId: "old" }] });
    useAgentStore.setState((state) => ({ sessions: state.sessions.map((item) => ({ ...item, projectId: "new" })) }));
    flushPiConversations();
    const saved = useChatStore.getState().loadedConversations[session.id];
    expect(saved?.projectId).toBe("new");
    expect(saved?.agentSession?.projectId).toBe("new");
    expect(saved?.messages.map((message) => message.content)).toEqual(["Question", "Answer"]);
  });

  it("saves live checkpoints without rewriting the sidebar index", () => {
    useAgentStore.setState({ sessions: [session] });
    flushPiConversations();
    mocks.saveIndex.mockClear();
    const first = useChatStore.getState().loadedConversations[session.id];
    const events = [...session.events, { id: "more", type: "output" as const, title: "Pi stream", detail: "More", at: 3 }];
    useAgentStore.setState({ sessions: [{ ...session, events }] });
    flushPiConversations();
    const checkpoint = useChatStore.getState().loadedConversations[session.id];
    expect(checkpoint.messages.at(-1)?.content).toContain("More");
    expect(checkpoint.updatedAt).toBe(first.updatedAt);
    expect(mocks.saveIndex).not.toHaveBeenCalled();

    useAgentStore.setState({ sessions: [{ ...session, events, status: "ready", endedAt: first.updatedAt + 1 }] });
    expect(mocks.saveIndex).toHaveBeenCalledOnce();
  });

  it("persists a renamed chat and its Pi session title", () => {
    useAgentStore.setState({ sessions: [{ ...session, status: "stopped" }] });
    useAgentStore.getState().renameChat(session.id, "  Renamed chat  ");
    const saved = useChatStore.getState().loadedConversations[session.id];
    expect(saved).toMatchObject({ title: "Renamed chat", agentSession: { title: "Renamed chat" } });
  });

  it("saves an inline preview between the surrounding reply text", () => {
    const htmlPreview = { id: "preview", title: "Chart", html: "<svg></svg>", height: 240 };
    useAgentStore.setState({ sessions: [{
      ...session,
      status: "stopped",
      events: [
        ...session.events,
        { id: htmlPreview.id, type: "output", title: "HTML preview", at: 3, htmlPreview },
        { id: "summary", type: "output", title: "Pi", detail: "Takeaway", at: 4 },
      ],
    }] });
    flushPiConversations();
    const saved = useChatStore.getState().loadedConversations[session.id];
    expect(saved?.messages.map((message) => message.id)).toEqual(["u", "a", "preview", "summary"]);
    expect(saved?.messages[2]?.htmlPreview).toEqual(htmlPreview);
    expect(saved?.agentSession?.events[2]?.htmlPreview).toEqual(htmlPreview);
  });

  it("keeps a request's Skill record in the saved conversation", () => {
    const invocation = {
      id: "skill.pdf-tools.abcd1234",
      name: "PDF tools",
      slug: "pdf-tools",
      contentHash: "hash-v1",
      instructions: "Read the reference first.",
      scope: "turn" as const,
    };
    const withSkill: AgentSession = {
      ...session,
      events: [
        { id: "u", type: "status", title: "Prompt", detail: "Question", at: 1, skillInvocations: [invocation] },
        { id: "a", type: "output", title: "Pi", detail: "Answer", at: 2 },
      ],
    };
    useAgentStore.setState({ sessions: [withSkill] });
    flushPiConversations();
    const saved = useChatStore.getState().loadedConversations[session.id];
    const userMessage = saved?.messages.find((message) => message.role === "user");
    expect(userMessage?.skillInvocations).toEqual([invocation]);
    expect(saved?.agentSession?.events.find((event) => event.title === "Prompt")?.skillInvocations).toEqual([invocation]);
  });

  it("throttles live saves but flushes final output immediately", () => {
    vi.useFakeTimers();
    try {
      useAgentStore.setState({ sessions: [session] });
      flushPiConversations();
      mocks.saveItem.mockClear();
      const updated = {
        ...session,
        events: [...session.events, { id: "b", type: "output" as const, title: "Pi", detail: "More", at: 3 }],
      };
      useAgentStore.setState({ sessions: [updated] });
      vi.advanceTimersByTime(1999);
      expect(mocks.saveItem).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(mocks.saveItem).toHaveBeenCalledTimes(1);
      mocks.saveItem.mockClear();
      useAgentStore.setState({ sessions: [{ ...updated, status: "stopped" }] });
      expect(mocks.saveItem).toHaveBeenCalledTimes(1);
      expect(useChatStore.getState().loadedConversations[session.id]?.messages.at(-1)?.content).toContain("More");
      flushPiConversations();
      expect(mocks.saveItem).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
