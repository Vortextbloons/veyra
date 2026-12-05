import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  key: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
  primary: null as string | null,
  backup: null as string | null,
  sendChat: vi.fn(),
  pipelineDone: vi.fn(),
  restoreFailure: vi.fn(),
  backgroundJobsEnabled: true,
  selectedModel: "local-model",
  failRestore: false,
}));

vi.mock("@/modules/memory/memory-source-policy", () => ({
  prepareMemorySourceValidation: async () => true,
  isKnownMemorySource: () => true,
}));

vi.mock("@/stores/settings-store", () => ({ useSettingsStore: { getState: () => ({ backgroundJobsEnabled: mocks.backgroundJobsEnabled, backgroundModelId: "", backgroundProviderId: "" }) } }));
vi.mock("@/stores/provider-store", () => ({ useProviderStore: { getState: () => ({ selectedProvider: "lm-studio", selectedModel: mocks.selectedModel }) } }));
vi.mock("@/lib/connectivity/provider-connectivity", () => ({ isProviderAllowedForConnectivity: () => true }));
vi.mock("@/lib/agent-run-control", () => ({ waitForAgentRunsIdle: async () => {} }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: { memoryJson?: string }) => {
    if (command === "load_memory_snapshots") return { primary: mocks.primary, backup: mocks.backup };
    if (command === "load_or_create_conversation_key") return mocks.key;
    if (command === "save_memory_snapshot") {
      mocks.backup = mocks.primary;
      mocks.primary = args?.memoryJson ?? null;
    }
    return undefined;
  }),
}));

vi.mock("@/lib/providers", () => ({
  getProviderAdapter: () => ({ sendChat: mocks.sendChat }),
}));

vi.mock("@/lib/lm-model-session", () => ({
  runPostChatModelPipeline: async (options: { runTitle: () => Promise<unknown> }) => {
    try {
      await options.runTitle();
      if (mocks.failRestore) {
        mocks.restoreFailure();
        throw new Error("Model restore failed");
      }
    } finally {
      mocks.pipelineDone();
    }
  },
}));

const shortTurn = {
  sourceType: "chat" as const,
  sourceId: "chat",
  turnId: "turn",
  userText: "I prefer concise answers.",
  assistantText: "",
  model: "local-model",
  providerId: "lm-studio",
};

beforeEach(() => {
  mocks.primary = null;
  mocks.backup = null;
  mocks.sendChat.mockReset();
  mocks.sendChat.mockResolvedValue(undefined);
  mocks.pipelineDone.mockReset();
  mocks.restoreFailure.mockReset();
  mocks.backgroundJobsEnabled = true;
  mocks.selectedModel = "local-model";
  mocks.failRestore = false;
  vi.resetModules();
});

describe("memory service", () => {
  it("deduplicates an in-flight turn and allows it again after completion", async () => {
    const { useMemoryStore } = await import("@/modules/memory/memory-store");
    await useMemoryStore.getState().initialize();
    await useMemoryStore.getState().setEnabled(true);
    const { queueMemoryExtraction } = await import("@/modules/memory/memory-service");

    let release!: () => void;
    mocks.sendChat.mockImplementation(async () => new Promise<void>((done) => { release = done; }));
    queueMemoryExtraction(shortTurn);
    await vi.waitFor(() => expect(mocks.sendChat).toHaveBeenCalledOnce());
    queueMemoryExtraction(shortTurn);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(mocks.sendChat).toHaveBeenCalledOnce();

    release();
    await vi.waitFor(() => expect(mocks.pipelineDone).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 10));
    queueMemoryExtraction(shortTurn);
    await vi.waitFor(() => expect(mocks.sendChat).toHaveBeenCalledTimes(2));
  });

  it("keeps committed facts if final model preparation fails", async () => {
    const { useMemoryStore } = await import("@/modules/memory/memory-store");
    await useMemoryStore.getState().initialize();
    await useMemoryStore.getState().setEnabled(true);
    const { queueMemoryExtraction } = await import("@/modules/memory/memory-service");
    mocks.sendChat.mockImplementation(async (options: { onChunk: (text: string) => void }) => {
      options.onChunk('{"facts":["I prefer concise answers."]}');
    });
    mocks.failRestore = true;

    queueMemoryExtraction(shortTurn);
    await vi.waitFor(() => expect(mocks.restoreFailure).toHaveBeenCalledOnce());
    expect(useMemoryStore.getState().records).toHaveLength(1);
  });

  it("ignores invalid extraction output", async () => {
    const { useMemoryStore } = await import("@/modules/memory/memory-store");
    await useMemoryStore.getState().initialize();
    await useMemoryStore.getState().setEnabled(true);
    const { queueMemoryExtraction } = await import("@/modules/memory/memory-service");
    mocks.sendChat.mockImplementation(async (options: { onChunk: (text: string) => void }) => {
      options.onChunk("not json");
    });

    queueMemoryExtraction(shortTurn);
    await vi.waitFor(() => expect(mocks.pipelineDone).toHaveBeenCalledOnce());
    expect(useMemoryStore.getState().records).toEqual([]);
  });

  it("respects the background jobs switch and skips stale local model work", async () => {
    const { useMemoryStore } = await import("@/modules/memory/memory-store");
    await useMemoryStore.getState().initialize();
    await useMemoryStore.getState().setEnabled(true);
    const { queueMemoryExtraction } = await import("@/modules/memory/memory-service");

    mocks.backgroundJobsEnabled = false;
    queueMemoryExtraction(shortTurn);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(mocks.sendChat).not.toHaveBeenCalled();

    mocks.backgroundJobsEnabled = true;
    queueMemoryExtraction(shortTurn);
    mocks.selectedModel = "new-model";
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(mocks.sendChat).not.toHaveBeenCalled();
  });

  it("does not commit extracted facts when their source is deleted", async () => {
    const { useMemoryStore } = await import("@/modules/memory/memory-store");
    await useMemoryStore.getState().initialize();
    await useMemoryStore.getState().setEnabled(true);
    const { queueMemoryExtraction } = await import("@/modules/memory/memory-service");
    const { notifyMemoryDeletion } = await import("@/modules/memory/memory-lifecycle");

    let release!: () => void;
    mocks.sendChat.mockImplementation(async (options: { onChunk: (text: string) => void }) => {
      options.onChunk('{"facts":["I prefer concise answers."]}');
      await new Promise<void>((done) => { release = done; });
    });
    queueMemoryExtraction({ ...shortTurn, sourceId: "deleted-chat" });
    await vi.waitFor(() => expect(mocks.sendChat).toHaveBeenCalledOnce());

    notifyMemoryDeletion({ sourceType: "chat", sourceId: "deleted-chat" });
    release();
    await vi.waitFor(() => expect(mocks.pipelineDone).toHaveBeenCalledOnce());
    expect(useMemoryStore.getState().records).toEqual([]);
  });

  it("holds the extraction until provider cleanup finishes after cancellation", async () => {
    const { useMemoryStore } = await import("@/modules/memory/memory-store");
    await useMemoryStore.getState().initialize();
    await useMemoryStore.getState().setEnabled(true);
    const { queueMemoryExtraction, abortActiveMemoryExtractions } = await import("@/modules/memory/memory-service");

    let release!: () => void;
    mocks.sendChat.mockImplementation(async (options: { onComplete: () => void }) => {
      options.onComplete();
      await new Promise<void>((done) => { release = done; });
    });
    queueMemoryExtraction(shortTurn);
    await vi.waitFor(() => expect(mocks.sendChat).toHaveBeenCalledOnce());

    abortActiveMemoryExtractions();
    await Promise.resolve();
    await Promise.resolve();
    expect(mocks.pipelineDone).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(mocks.pipelineDone).toHaveBeenCalledOnce());
    expect(useMemoryStore.getState().records).toEqual([]);
  });

  it("retrieves personal and matching project memories with bounded lexical context", async () => {
    const { useMemoryStore } = await import("@/modules/memory/memory-store");
    await useMemoryStore.getState().initialize();
    await useMemoryStore.getState().addMemory("I prefer dark themes in my editor.");
    await useMemoryStore.getState().addMemory("Project Veyra uses TypeScript and React.", "project-a");
    await useMemoryStore.getState().addMemory("Project Atlas uses Rust.", "project-b");
    await useMemoryStore.getState().setEnabled(true);
    await vi.waitFor(() => expect(mocks.primary).not.toBeNull());

    const { retrieveMemoryContext } = await import("@/modules/memory/memory-service");
    const result = await retrieveMemoryContext({ query: "dark theme and TypeScript", projectId: "project-a" });
    expect(result.block).toContain("dark themes");
    expect(result.block).toContain("TypeScript and React");
    expect(result.block).not.toContain("Rust");
    expect(result.memoryIds).toHaveLength(2);

    const globalResult = await retrieveMemoryContext({ query: "dark TypeScript Rust", projectId: "project-b" });
    expect(globalResult.block).toContain("dark themes");
    expect(globalResult.block).toContain("Rust");
    expect(globalResult.block).not.toContain("TypeScript and React");
  });

  it("extracts only schema-validated facts from user text and ignores assistant output", async () => {
    const { useMemoryStore } = await import("@/modules/memory/memory-store");
    await useMemoryStore.getState().initialize();
    await useMemoryStore.getState().setEnabled(true);
    const { queueMemoryExtraction } = await import("@/modules/memory/memory-service");

    mocks.sendChat.mockImplementation(async (options: { messages: Array<{ content: string }>; onChunk: (chunk: string) => void; onComplete: () => void }) => {
      options.onChunk('{"facts":["The user prefers concise technical explanations.", "api_key=sk-12345678901234567890"]}');
      options.onComplete();
    });
    queueMemoryExtraction({
      sourceType: "chat",
      sourceId: "conversation-1",
      turnId: "turn-1",
      userText: "I prefer concise technical explanations.",
      assistantText: "This assistant message contains an invented secret.",
      model: "local-model",
      providerId: "lm-studio",
    });
    await vi.waitFor(() => expect(mocks.pipelineDone).toHaveBeenCalledOnce());

    expect(mocks.sendChat).toHaveBeenCalledOnce();
    const submitted = JSON.stringify(mocks.sendChat.mock.calls[0]?.[0]?.messages ?? []);
    expect(submitted).toContain("I prefer concise technical explanations.");
    expect(submitted).not.toContain("invented secret");
    expect(useMemoryStore.getState().records).toEqual([
      expect.objectContaining({ text: "The user prefers concise technical explanations.", sourceId: "conversation-1", turnId: "turn-1" }),
    ]);
  });

  it("cancels an in-flight extraction when memory is disabled", async () => {
    const { useMemoryStore } = await import("@/modules/memory/memory-store");
    await useMemoryStore.getState().initialize();
    await useMemoryStore.getState().setEnabled(true);
    const { queueMemoryExtraction } = await import("@/modules/memory/memory-service");

    let release!: () => void;
    mocks.sendChat.mockImplementation(async (options: { onChunk: (text: string) => void }) => {
      options.onChunk('{"facts":["I prefer concise answers."]}');
      await new Promise<void>((done) => { release = done; });
    });
    queueMemoryExtraction(shortTurn);
    await vi.waitFor(() => expect(mocks.sendChat).toHaveBeenCalledOnce());

    await useMemoryStore.getState().setEnabled(false);
    release();
    await vi.waitFor(() => expect(mocks.pipelineDone).toHaveBeenCalledOnce());
    expect(useMemoryStore.getState().records).toEqual([]);
  });
});
