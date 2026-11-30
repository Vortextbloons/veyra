import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSession } from "@/modules/agents/agent-types";

const mocks = vi.hoisted(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
  return { save: vi.fn().mockResolvedValue(undefined) };
});
vi.mock("@/lib/conversation-storage", () => ({ saveConversationSnapshot: mocks.save, loadConversationSnapshot: vi.fn().mockResolvedValue([]) }));
import { useAgentStore } from "@/modules/agents/agent-store";
import { useChatStore } from "@/stores/chat-store";
import { flushPiConversations, initializePiConversations } from "@/modules/agents/pi-conversation-storage";

const session: AgentSession = { id: "pi-session", runtime: "pi", mode: "chat", status: "running", projectPath: "", prompt: "Question", title: "Question", model: "test", startedAt: 1, events: [{ id: "u", type: "status", title: "Prompt", detail: "Question", at: 1 }, { id: "a", type: "output", title: "Pi", detail: "Answer", at: 2 }] };

describe("encrypted Pi conversation history", () => {
  beforeEach(() => { mocks.save.mockClear(); });
  it("restores saved run state and preserves old conversations", () => {
    useChatStore.setState({ hydrationState: "ready", conversations: [{ id: "legacy", title: "Old chat", createdAt: 1, updatedAt: 2, messages: [] }, { id: session.id, title: session.title, createdAt: 1, updatedAt: 2, messages: [], agentSession: { ...session, status: "stopped" } }] });
    useAgentStore.setState({ sessions: [] });
    const originalHistory = useChatStore.getState().conversations;
    initializePiConversations();
    expect(useChatStore.getState().conversations).toBe(originalHistory);
    expect(useAgentStore.getState().sessions[0]).toMatchObject({ id: session.id, status: "stopped" });
    expect(useChatStore.getState().conversations.map((item) => item.id)).toContain("legacy");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("saves partial output as recoverable stopped work and deletes linked history", () => {
    useAgentStore.setState({ sessions: [session] });
    flushPiConversations();
    const saved = useChatStore.getState().conversations.find((item) => item.id === session.id);
    expect(saved?.agentSession?.status).toBe("stopped");
    expect(saved?.messages.map((message) => message.content)).toEqual(["Question", "Answer"]);
    const raw = localStorage.getItem("veyra-agent-store");
    expect(raw).not.toContain('"events"');
    useAgentStore.setState({ sessions: [] });
    flushPiConversations();
    expect(useChatStore.getState().conversations.some((item) => item.id === session.id)).toBe(false);
    expect(useChatStore.getState().conversations.some((item) => item.id === "legacy")).toBe(true);
  });
  it("persists a moved Pi session with its new project assignment", () => {
    useAgentStore.setState({ sessions: [{ ...session, status: "stopped", projectId: "old" }] });
    useAgentStore.setState((state) => ({ sessions: state.sessions.map((item) => ({ ...item, projectId: "new" })) }));
    flushPiConversations();
    const saved = useChatStore.getState().conversations.find((item) => item.id === session.id);
    expect(saved?.projectId).toBe("new");
    expect(saved?.agentSession?.projectId).toBe("new");
    expect(saved?.messages.map((message) => message.content)).toEqual(["Question", "Answer"]);
  });
  it("persists a renamed chat and its Pi session title", () => {
    useAgentStore.setState({ sessions: [{ ...session, status: "stopped" }] });
    useAgentStore.getState().renameChat(session.id, "  Renamed chat  ");
    const saved = useChatStore.getState().conversations.find((item) => item.id === session.id);
    expect(saved).toMatchObject({ title: "Renamed chat", agentSession: { title: "Renamed chat" } });
  });

  it("keeps a request's Skill record in the saved conversation", () => {
    const invocation = { id: "skill.pdf-tools.abcd1234", name: "PDF tools", slug: "pdf-tools", contentHash: "hash-v1", instructions: "Read the reference first.", scope: "turn" as const };
    const withSkill: AgentSession = { ...session, events: [{ id: "u", type: "status", title: "Prompt", detail: "Question", at: 1, skillInvocations: [invocation] }, { id: "a", type: "output", title: "Pi", detail: "Answer", at: 2 }] };
    useAgentStore.setState({ sessions: [withSkill] });
    flushPiConversations();
    const saved = useChatStore.getState().conversations.find((item) => item.id === session.id);
    const userMessage = saved?.messages.find((message) => message.role === "user");
    expect(userMessage?.skillInvocations).toEqual([invocation]);
    // The saved message is the durable copy; a restored session is rebuilt from
    // the encrypted snapshot, which carries the same record.
    expect(saved?.agentSession?.events.find((event) => event.title === "Prompt")?.skillInvocations).toEqual([invocation]);
  });

  it("throttles live saves but flushes final output immediately", () => {
    vi.useFakeTimers();
    try {
      useAgentStore.setState({ sessions: [session] });
      flushPiConversations();
      mocks.save.mockClear();
      const updated = { ...session, events: [...session.events, { id: "b", type: "output" as const, title: "Pi", detail: "More", at: 3 }] };
      useAgentStore.setState({ sessions: [updated] });
      vi.advanceTimersByTime(1999);
      expect(mocks.save).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(mocks.save).toHaveBeenCalledTimes(1);
      mocks.save.mockClear();
      useAgentStore.setState({ sessions: [{ ...updated, status: "stopped" }] });
      expect(mocks.save).toHaveBeenCalledTimes(1);
      expect(useChatStore.getState().conversations.find((item) => item.id === session.id)?.messages.at(-1)?.content).toContain("More");
      flushPiConversations();
      expect(mocks.save).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

});
