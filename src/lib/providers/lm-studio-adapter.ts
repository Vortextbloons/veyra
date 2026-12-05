import { ensureServerRunning, fetchModels, isServerRunning } from "@/lib/lm-studio-client";
import { sendLmStudioChat } from "@/lib/lm-studio-chat";
import type { ProviderAdapter } from "@/lib/providers/types";

export const lmStudioAdapter: ProviderAdapter = {
  id: "lm-studio",
  name: "LM Studio",
  connectivityRequirement: "local",
  capabilities: { jsonMode: true },
  isAvailable: () => isServerRunning(),
  fetchModels: () => fetchModels(),
  prepareModel: async (modelId, options) => {
    const { ensureLmStudioModel } = await import("@/lib/lm-model-session");
    await ensureLmStudioModel(modelId, options?.signal, options?.onProgress, {
      forceReload: options?.forceReload,
      contextLength: options?.contextLength,
    });
  },
  unloadAllModels: async () => {
    const { unloadAllLmStudioModels } = await import("@/lib/lm-model-session");
    await unloadAllLmStudioModels();
  },
  sendChat: (options) =>
    sendLmStudioChat({
      ...options,
      onComplete: (result) => options.onComplete?.(result),
    }),
  reconnect: async () => {
    const success = await isServerRunning();
    return {
      success,
      message: success
        ? undefined
        : "LM Studio server is not responding. Try starting the server or check that a model is loaded.",
    };
  },
  startServer: async () => {
    const success = await ensureServerRunning();
    return {
      success,
      message: success
        ? undefined
        : "Could not start LM Studio. Install LM Studio, open it once, then try again (Veyra will use the lms CLI from ~/.lmstudio/bin).",
    };
  },
};
