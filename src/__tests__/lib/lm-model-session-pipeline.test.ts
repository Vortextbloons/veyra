import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchLoadedLmStudioModelInstancesDirect: vi.fn(),
  loadLmStudioModelDirect: vi.fn(),
  unloadLmStudioModelDirect: vi.fn(),
  prepareProviderModel: vi.fn(),
}));

vi.mock("@/lib/lm-studio-client", () => ({
  fetchLoadedLmStudioModelInstancesDirect: mocks.fetchLoadedLmStudioModelInstancesDirect,
  loadLmStudioModelDirect: mocks.loadLmStudioModelDirect,
  unloadLmStudioModelDirect: mocks.unloadLmStudioModelDirect,
  runLmStudioExclusive: (task: () => Promise<unknown>) => task(),
}));

vi.mock("@/lib/providers", () => ({
  prepareProviderModel: mocks.prepareProviderModel,
}));

vi.mock("@/stores/settings-store", () => ({
  useSettingsStore: {
    getState: () => ({
      getModelSettings: () => ({ contextLength: 4096 }),
    }),
  },
}));

import { prepareAgentLmStudioModel, runPostChatModelPipeline } from "@/lib/lm-model-session";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchLoadedLmStudioModelInstancesDirect.mockResolvedValue([]);
  mocks.loadLmStudioModelDirect.mockResolvedValue({ success: true, message: "ok" });
  mocks.unloadLmStudioModelDirect.mockResolvedValue({ success: true, message: "ok" });
  mocks.prepareProviderModel.mockResolvedValue(undefined);
});

describe("runPostChatModelPipeline provider routing", () => {
  it("prepares background models through the cloud provider and never touches LM Studio", async () => {
    const runTitle = vi.fn(async () => "Cloud title");

    const result = await runPostChatModelPipeline({
      chatModel: "gpt-x",
      titleModel: "gpt-mini",
      summaryModel: "gpt-mini",
      providerId: "openai-cloud",
      willTitle: true,
      willSummarize: false,
      signal: undefined,
      runTitle,
      runSummary: vi.fn(async () => undefined),
    });

    expect(runTitle).toHaveBeenCalledOnce();
    expect(mocks.prepareProviderModel).toHaveBeenCalledWith(
      "openai-cloud",
      "gpt-mini",
      { signal: undefined },
    );
    // The final "restore chat model" step also follows the provider.
    expect(mocks.prepareProviderModel).toHaveBeenCalledWith(
      "openai-cloud",
      "gpt-x",
      { signal: undefined },
    );
    expect(mocks.fetchLoadedLmStudioModelInstancesDirect).not.toHaveBeenCalled();
    expect(mocks.loadLmStudioModelDirect).not.toHaveBeenCalled();
    expect(result).toEqual({ prompt: undefined, output: "Title: Cloud title" });
  });

  it("falls back to LM Studio preparation when no provider identity is given", async () => {
    await runPostChatModelPipeline({
      chatModel: "local-model",
      titleModel: "local-model",
      summaryModel: "local-model",
      willTitle: true,
      willSummarize: false,
      runTitle: vi.fn(async () => "Local title"),
      runSummary: vi.fn(async () => undefined),
    });

    expect(mocks.prepareProviderModel).not.toHaveBeenCalled();
    expect(mocks.loadLmStudioModelDirect).toHaveBeenCalled();
  });
});

describe("LM Studio agent model reuse", () => {
  it("keeps the matching context warm and unloads other instances", async () => {
    mocks.fetchLoadedLmStudioModelInstancesDirect.mockResolvedValue([
      { modelId: "agent-model", instanceId: "warm", contextLength: 8192 },
      { modelId: "agent-model", instanceId: "duplicate", contextLength: 4096 },
      { modelId: "other-model", instanceId: "other", contextLength: 8192 },
    ]);

    await prepareAgentLmStudioModel("agent-model", 8192);

    expect(mocks.fetchLoadedLmStudioModelInstancesDirect).toHaveBeenCalledOnce();
    expect(mocks.unloadLmStudioModelDirect.mock.calls).toEqual([["duplicate"], ["other"]]);
    expect(mocks.loadLmStudioModelDirect).not.toHaveBeenCalled();
  });

  it("reloads after a cached instance is replaced or its context changes", async () => {
    mocks.fetchLoadedLmStudioModelInstancesDirect
      .mockResolvedValueOnce([{ modelId: "agent-model", instanceId: "warm", contextLength: 8192 }])
      .mockResolvedValueOnce([{ modelId: "agent-model", instanceId: "warm", contextLength: 2048 }])
      .mockResolvedValueOnce([]);

    await prepareAgentLmStudioModel("agent-model", 8192);
    await prepareAgentLmStudioModel("agent-model", 8192);

    expect(mocks.unloadLmStudioModelDirect).toHaveBeenCalledWith("warm");
    expect(mocks.loadLmStudioModelDirect.mock.calls).toEqual([["agent-model", { contextLength: 8192 }]]);
  });
});
