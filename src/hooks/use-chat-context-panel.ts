import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { ContextStats } from "@/modules/chat/chat-types";
import { useProviderStore } from "@/stores/provider-store";
import { useSettingsStore } from "@/stores/settings-store";
import type { AgentSession } from "@/modules/agents/agent-types";

type SessionContext = Pick<AgentSession, "contextTokens" | "contextUsage"> & { eventCount: number };

/**
 * Resolves the selected model's context settings from the store.
 *
 * The store owns the resolution (defaults, per-model overrides, model window),
 * so callers only subscribe to the inputs to stay reactive.
 */
export function useModelContextSettings(modelId: string) {
  // Subscribe without duplicating the resolution logic below.
  useSettingsStore(useShallow((state) => [
    state.modelOverrides,
    state.defaultContextLength,
    state.defaultReservedOutputTokens,
  ]));
  const { contextLength, reservedOutputTokens } = useSettingsStore.getState().getModelSettings(modelId);
  return { contextLength, reservedOutputTokens };
}

export function useChatContextPanel({ activeAgentSession }: { activeAgentSession?: SessionContext | null }) {
  const models = useProviderStore((state) => state.models);
  const selectedModel = useProviderStore((state) => state.selectedModel);
  const { contextLength, reservedOutputTokens } = useModelContextSettings(selectedModel);
  const displayContextStats: ContextStats | undefined = useMemo(() => {
    if (!activeAgentSession) return undefined;
    const estimatedTokens = Math.max(activeAgentSession.contextTokens ?? 0, 0);
    return {
      inputTokens: activeAgentSession.contextUsage?.input,
      outputTokens: activeAgentSession.contextUsage?.output,
      cacheReadTokens: activeAgentSession.contextUsage?.cacheRead,
      cacheWriteTokens: activeAgentSession.contextUsage?.cacheWrite,
      firstTokenMs: activeAgentSession.contextUsage?.firstTokenMs,
      decodeTokensPerSecond: activeAgentSession.contextUsage?.decodeTokensPerSecond,
      estimatedTokens, contextLimit: contextLength,
      percentUsed: contextLength > 0 ? Math.round(estimatedTokens / contextLength * 100) : 0,
      includedMessages: activeAgentSession.eventCount, droppedMessages: 0,
      reservedOutputTokens, includedLabel: "conversation events",
    };
  }, [activeAgentSession, contextLength, reservedOutputTokens]);
  return {
    resolvedContextLength: contextLength,
    resolvedReservedOutputTokens: reservedOutputTokens,
    displayContextStats,
    supportsImages: models.find((model) => model.id === selectedModel)?.supportsImages ?? false,
  };
}
