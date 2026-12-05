import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
  return {
    abortBackground: vi.fn(),
    prepare: vi.fn(),
    start: vi.fn().mockResolvedValue("session"),
  };
});
vi.mock("@/modules/memory/memory-service", () => ({ abortActiveMemoryExtractions: mocks.abortBackground }));
vi.mock("@/lib/lm-model-session", () => ({
  prepareAgentLmStudioModel: (model: string, contextLength: number, signal: AbortSignal, onProgress: (phase: string) => void) =>
    mocks.prepare(model, contextLength, signal, onProgress),
}));
import { useChatSend } from "@/hooks/use-chat-send";
import { useAgentStore } from "@/modules/agents/agent-store";
import { abortAgentRuns, runAgentSend, waitForAgentRunsIdle } from "@/lib/agent-run-control";

function sendFromChat(provider = "cloud") {
  let send: ReturnType<typeof useChatSend>["handleSend"] = () => {};
  function Harness() {
    send = useChatSend({ selectedModel: "model", selectedProvider: provider, supportsImages: true, effectiveWebSearchEnabled: true, selectedModelContextSettings: { contextLength: 16384, reservedOutputTokens: 2048 } }).handleSend;
    return null;
  }
  renderToStaticMarkup(<Harness />);
  return send;
}

describe("unified Chat dispatch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.start.mockResolvedValue("session");
    mocks.prepare.mockResolvedValue(undefined);
    useAgentStore.setState({ runtimeAvailable: true, sessions: [], activeSessionId: null, projectPath: "", startSession: mocks.start });
  });

  it("sends through Pi without a project and keeps Veyra web search enabled", async () => {
    sendFromChat()("Answer a question");
    await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledWith(expect.objectContaining({ projectPath: "", prompt: "Answer a question", webSearchEnabled: true })));
    expect(mocks.abortBackground).toHaveBeenCalledOnce();
    expect(mocks.start.mock.calls[0]?.[0]).not.toHaveProperty("mode");
    await waitForAgentRunsIdle();
  });

  it("captures the workspace before navigation can redirect a follow-up", async () => {
    useAgentStore.setState({ activeSessionId: "captured", projectPath: "/first" });
    sendFromChat()("Continue");
    useAgentStore.setState({ activeSessionId: "other", projectPath: "/second" });
    await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledWith(expect.objectContaining({ continueSessionId: "captured", projectPath: "/first" })));
    await waitForAgentRunsIdle();
  });

  it("rejects a duplicate send while a dispatch for the same workspace is in flight", async () => {
    void runAgentSend({ projectId: null, projectPath: "" }, (signal) => new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
    }));
    sendFromChat()("Duplicate");
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.abortBackground).not.toHaveBeenCalled();
    abortAgentRuns();
    await waitForAgentRunsIdle();
  });

  it("dispatches two chats in the same workspace independently", async () => {
    let finishFirst!: (id: string) => void;
    mocks.start.mockImplementationOnce(() => new Promise<string>((resolve) => { finishFirst = resolve; }));
    const send = sendFromChat();
    useAgentStore.setState({ activeSessionId: "first" });
    send("First prompt");
    useAgentStore.setState({ activeSessionId: "second" });
    send("Second prompt");
    finishFirst("first");
    await waitForAgentRunsIdle();
    expect(mocks.start).toHaveBeenNthCalledWith(2, expect.objectContaining({ continueSessionId: "second", prompt: "Second prompt" }));
  });

  it("does not start Pi when the dispatch is aborted during model preparation", async () => {
    mocks.prepare.mockImplementation((_model: string, _contextLength: number, signal: AbortSignal) =>
      new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })),
    );
    sendFromChat("lm-studio")("Cancel during load");
    await vi.waitFor(() => expect(mocks.prepare).toHaveBeenCalledOnce());
    abortAgentRuns();
    await waitForAgentRunsIdle();
    expect(mocks.start).not.toHaveBeenCalled();
  });
});
