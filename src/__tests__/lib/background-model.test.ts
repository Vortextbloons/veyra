import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settings: { backgroundProviderId: "", backgroundModelId: "" },
  sendChat: vi.fn(),
}));

vi.mock("@/stores/settings-store", () => ({ useSettingsStore: { getState: () => mocks.settings } }));
vi.mock("@/lib/providers", () => ({ getProviderAdapter: () => ({ sendChat: mocks.sendChat }) }));
vi.mock("@/lib/connectivity/provider-connectivity", () => ({ isProviderAllowedForConnectivity: () => true }));
vi.mock("@/lib/lm-model-session", () => ({
  runPostChatModelPipeline: ({ runTitle }: { runTitle: () => Promise<void> }) => runTitle(),
}));

import { generateChatTitle, resolveBackgroundModel } from "@/lib/background-model";
import type { ProviderChatOptions } from "@/lib/providers/types";

const parent = { providerId: "lm-studio", model: "chat-model" };

describe("background model", () => {
  beforeEach(() => {
    mocks.settings.backgroundProviderId = "";
    mocks.settings.backgroundModelId = "";
    mocks.sendChat.mockReset();
  });

  it("inherits the chat model until a provider and model are configured", () => {
    expect(resolveBackgroundModel(parent)).toBe(parent);
    mocks.settings.backgroundProviderId = "cloud";
    expect(resolveBackgroundModel(parent)).toBe(parent);
    mocks.settings.backgroundModelId = " utility-model ";
    expect(resolveBackgroundModel(parent)).toEqual({ providerId: "cloud", model: "utility-model" });
  });

  it("uses the configured model to generate and clean up a title", async () => {
    mocks.settings.backgroundProviderId = "cloud";
    mocks.settings.backgroundModelId = "utility-model";
    mocks.sendChat.mockImplementation(async (options: ProviderChatOptions) => {
      options.onChunk?.('"Plan a garden"\nExtra text', false);
    });
    await expect(generateChatTitle(parent, "Help plan a garden", () => true)).resolves.toBe("Plan a garden");
    expect(mocks.sendChat).toHaveBeenCalledWith(expect.objectContaining({ model: "utility-model" }));
  });
});
