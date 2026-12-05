import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, Conversation } from "@/modules/chat/chat-types";
import type { AgentSession } from "@/modules/agents/agent-types";

const mocks = vi.hoisted(() => ({
  saveConversationIndex: vi.fn(),
  saveConversationItem: vi.fn(),
  deleteConversationItem: vi.fn(),
  clearConversationItems: vi.fn(),
  loadConversationItem: vi.fn(async () => null),
}));

vi.mock("@/lib/conversation-storage", () => ({
  loadConversationIndex: vi.fn(async () => ({ entries: [], importedLegacy: false })),
  loadConversationItem: mocks.loadConversationItem,
  saveConversationIndex: mocks.saveConversationIndex,
  saveConversationItem: mocks.saveConversationItem,
  deleteConversationItem: mocks.deleteConversationItem,
  clearConversationItems: mocks.clearConversationItems,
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

import { useChatStore } from "@/stores/chat-store";

function conversation(messages: ChatMessage[], overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: "conversation-1",
    title: "Conversation",
    messages,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function session(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "session-1",
    title: "Session",
    projectPath: "",
    status: "completed",
    startedAt: 1,
    endedAt: 2,
    events: [],
    ...overrides,
  } as AgentSession;
}

describe("chat store conversation index", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useChatStore.setState({
      conversations: [],
      loadedConversations: {},
      activeConversationId: null,
    });
  });

  it("moves a conversation and its mirrored session into a project", () => {
    const conv = conversation([], { agentSession: session() });
    useChatStore.getState().upsertConversation(conv, { persist: false });

    useChatStore.getState().moveConversation("conversation-1", "project-a");

    const [movedEntry] = useChatStore.getState().conversations;
    const movedLoaded = useChatStore.getState().loadedConversations["conversation-1"];
    expect(movedEntry?.projectId).toBe("project-a");
    expect(movedLoaded?.projectId).toBe("project-a");
    expect(movedLoaded?.agentSession?.projectId).toBe("project-a");
    expect(mocks.saveConversationIndex).toHaveBeenCalledOnce();
    expect(mocks.saveConversationItem).toHaveBeenCalledOnce();
  });

  it("drops project scope from every conversation when the project is cleared", () => {
    useChatStore.getState().upsertConversation(
      conversation([], { id: "in-project", projectId: "project-a", agentSession: session({ projectId: "project-a" }) }),
      { persist: false },
    );
    useChatStore.getState().upsertConversation(
      conversation([], { id: "elsewhere", projectId: "project-b" }),
      { persist: false },
    );

    useChatStore.getState().clearProject("project-a");

    const byId = new Map(useChatStore.getState().conversations.map((e) => [e.id, e]));
    expect(byId.get("in-project")?.projectId).toBeUndefined();
    expect(useChatStore.getState().loadedConversations["in-project"]?.agentSession?.projectId).toBeUndefined();
    expect(byId.get("elsewhere")?.projectId).toBe("project-b");
    expect(mocks.saveConversationItem).toHaveBeenCalledTimes(1);
  });

  it("selects the next conversation after a delete and persists the list", () => {
    useChatStore.getState().upsertConversation(conversation([], { id: "first" }), { persist: false });
    useChatStore.getState().upsertConversation(conversation([], { id: "second" }), { persist: false });
    useChatStore.setState({ activeConversationId: "first" });

    useChatStore.getState().deleteConversation("first");

    expect(useChatStore.getState().conversations.map((item) => item.id)).toEqual(["second"]);
    expect(useChatStore.getState().activeConversationId).toBe("second");
    expect(mocks.deleteConversationItem).toHaveBeenCalledWith("first");
    expect(mocks.saveConversationIndex).toHaveBeenCalledOnce();
  });

  it("keeps titles trimmed and bounded", () => {
    useChatStore.getState().upsertConversation(conversation([]), { persist: false });

    useChatStore.getState().renameConversation("conversation-1", "   ");
    expect(useChatStore.getState().conversations[0]?.title).toBe("Conversation");

    useChatStore.getState().renameConversation("conversation-1", `  ${"x".repeat(120)}  `);
    expect(useChatStore.getState().conversations[0]?.title).toHaveLength(80);
  });

  it("updates a document artifact in place and rejects invalid content", () => {
    const document = {
      id: "artifact-1",
      format: "document" as const,
      title: "Original plan",
      content: "# Original",
      createdAt: 1,
    };
    const assistant: ChatMessage = {
      id: "assistant-1",
      role: "assistant",
      content: "",
      timestamp: 2,
      artifact: document,
    };
    useChatStore.getState().upsertConversation(conversation([assistant]), { persist: false });

    expect(useChatStore.getState().updateAssistantDocument("assistant-1", "Revised plan", "# Revised")).toBe(true);
    expect(useChatStore.getState().loadedConversations["conversation-1"]?.messages[0]?.artifact).toMatchObject({
      id: "artifact-1",
      title: "Revised plan",
      content: "# Revised",
    });

    expect(useChatStore.getState().updateAssistantDocument("assistant-1", "", "# Empty title")).toBe(false);
  });

  it("ignores document updates for non-document artifacts", () => {
    const html = {
      id: "artifact-2",
      format: "html" as const,
      title: "Chart",
      content: "<p>hi</p>",
      createdAt: 1,
    };
    useChatStore.getState().upsertConversation(
      conversation([{ id: "assistant-2", role: "assistant", content: "", timestamp: 2, artifact: html }]),
      { persist: false },
    );

    expect(useChatStore.getState().updateAssistantDocument("assistant-2", "New", "<p>bye</p>")).toBe(false);
    expect(useChatStore.getState().loadedConversations["conversation-1"]?.messages[0]?.artifact?.title).toBe("Chart");
  });
});
