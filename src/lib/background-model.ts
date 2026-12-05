import { useSettingsStore } from "@/stores/settings-store";
import { getProviderAdapter } from "@/lib/providers";
import { isProviderAllowedForConnectivity } from "@/lib/connectivity/provider-connectivity";
import { getAgentRunSnapshot, subscribeToAgentRuns, waitForAgentRunsIdle } from "@/lib/agent-run-control";
import { runPostChatModelPipeline } from "@/lib/lm-model-session";

export function resolveBackgroundModel(parent: { providerId: string; model: string }) {
  const { backgroundProviderId, backgroundModelId } = useSettingsStore.getState();
  const model = backgroundModelId.trim();
  return backgroundProviderId && model ? { providerId: backgroundProviderId, model } : parent;
}

export async function generateChatTitle(
  parent: { providerId: string; model: string },
  prompt: string,
  shouldApply: () => boolean,
): Promise<string | undefined> {
  await waitForAgentRunsIdle();
  if (!shouldApply() || getAgentRunSnapshot().scopes.length) return;
  const { providerId, model } = resolveBackgroundModel(parent);
  const adapter = getProviderAdapter(providerId);
  if (!adapter || !isProviderAllowedForConnectivity(providerId)) return;

  const controller = new AbortController();
  const unsubscribe = subscribeToAgentRuns(() => {
    if (getAgentRunSnapshot().scopes.length) controller.abort();
  });
  let title = "";
  let failed = false;
  try {
    await runPostChatModelPipeline({
      chatModel: providerId === parent.providerId ? parent.model : model,
      titleModel: model,
      summaryModel: model,
      providerId,
      willTitle: true,
      willSummarize: false,
      signal: controller.signal,
      runTitle: async () => {
        if (!shouldApply() || !isProviderAllowedForConnectivity(providerId)) return;
        await adapter.sendChat({
          model,
          messages: [
            { id: "title-instructions", role: "system", timestamp: 0, content: "Write a short chat title of 3 to 7 words for the user's message. Return only the title, on one line." },
            { id: "title-source", role: "user", timestamp: 0, content: prompt.slice(0, 1500) },
          ],
          temperature: 0,
          maxTokens: 32,
          reasoningEnabled: false,
          signal: controller.signal,
          onChunk: (chunk) => { title += chunk.slice(0, Math.max(0, 160 - title.length)); },
          onError: () => { failed = true; },
          onComplete: () => {},
        });
      },
      runSummary: async () => undefined,
    });
    if (failed || controller.signal.aborted || !shouldApply()) return;
    return title.trim().split(/\r?\n/, 1)[0]?.replace(/^["'“‘]+|["'”’]+$/g, "").trim().slice(0, 80) || undefined;
  } finally {
    unsubscribe();
  }
}
