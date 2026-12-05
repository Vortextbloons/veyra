import { expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ conversations: [] as unknown[], sessions: [] as unknown[] }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@/workers/conversation-decrypt.worker?worker", () => ({ default: class { constructor() { throw new Error("benchmark uses crypto fallback"); } } }));
vi.mock("@/workers/conversation-encrypt.worker?worker", () => ({ default: class { constructor() { throw new Error("benchmark uses crypto fallback"); } } }));
vi.mock("@/stores/chat-store", () => ({ useChatStore: { getState: () => ({ conversations: fixture.conversations }), setState: (state: { conversations: unknown[] }) => { fixture.conversations = state.conversations; } } }));
vi.mock("@/modules/agents/agent-store", () => ({ useAgentStore: { getState: () => ({ sessions: fixture.sessions }), setState: (state: { sessions: unknown[] }) => { fixture.sessions = state.sessions; }, subscribe: () => () => undefined } }));

it.skipIf(!process.env.VEYRA_STARTUP_BENCHMARK)("measures Pi restoration with synthetic history", async () => {
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined } });
  const conversations = Array.from({ length: 200 }, (_, i) => ({
    id: `chat-${i}`, title: "Synthetic benchmark", createdAt: 1, updatedAt: 2,
    messages: Array.from({ length: 40 }, (_, j) => ({ id: `message-${j}`, role: j % 2 ? "assistant" : "user", content: "Synthetic content. ".repeat(30), timestamp: j })),
    agentSession: { id: `chat-${i}`, runtime: "pi", mode: "chat", status: "stopped", projectPath: "", prompt: "Test", title: "Synthetic benchmark", model: "test", startedAt: 1,
      events: Array.from({ length: 40 }, (_, j) => ({ id: `event-${j}`, type: j % 2 ? "output" : "status", title: j % 2 ? "Pi" : "Prompt", detail: "Synthetic content. ".repeat(30), at: j })) },
  }));
  const restoreMs: number[] = [];
  for (let run = 0; run < 7; run++) {
    vi.resetModules();
    fixture.conversations = conversations;
    fixture.sessions = [];
    const { initializePiConversations } = await import("@/modules/agents/pi-conversation-storage");
    const restoreStart = performance.now();
    initializePiConversations();
    restoreMs.push(performance.now() - restoreStart);
    expect(fixture.sessions).toHaveLength(200);
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  process.stdout.write(JSON.stringify({ benchmark: "startup", runs: 7, conversations: 200, messagesPerChat: 40, restoreMedianMs: median(restoreMs) }) + "\n");
}, 30000);
