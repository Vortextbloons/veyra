import { useMemo } from "react";
import type { ContextStats } from "@/modules/chat/chat-types";
import { useProviderStore } from "@/stores/provider-store";
import { useSettingsStore } from "@/stores/settings-store";
import type { AgentSession } from "@/modules/agents/agent-types";

type SessionContext = Pick<AgentSession, "contextTokens" | "contextUsage"> & { eventCount: number };

export function useChatContextPanel({ activeAgentSession }: { activeAgentSession?: SessionContext | null }) {
  const defaultContextLength = useSettingsStore((state) => state.defaultContextLength);
  const defaultReservedOutputTokens = useSettingsStore((state) => state.defaultReservedOutputTokens);
  const modelOverrides = useSettingsStore((state) => state.modelOverrides);
  const models = useProviderStore((state) => state.models);
  const selectedModel = useProviderStore((state) => state.selectedModel);
  const resolvedContextLength = modelOverrides[selectedModel]?.contextLength ?? (defaultContextLength || models.find((model) => model.id === selectedModel)?.contextWindow || 8192);
  const resolvedReservedOutputTokens = modelOverrides[selectedModel]?.reservedOutputTokens ?? defaultReservedOutputTokens;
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
      estimatedTokens, contextLimit: resolvedContextLength,
      percentUsed: resolvedContextLength > 0 ? Math.round(estimatedTokens / resolvedContextLength * 100) : 0,
      includedMessages: activeAgentSession.eventCount, droppedMessages: 0,
      reservedOutputTokens: resolvedReservedOutputTokens, includedLabel: "conversation events",
    };
  }, [activeAgentSession, resolvedContextLength, resolvedReservedOutputTokens]);
  return { resolvedContextLength, resolvedReservedOutputTokens, displayContextStats, supportsImages: models.find((model) => model.id === selectedModel)?.supportsImages ?? false };
}
