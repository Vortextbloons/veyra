import { useCallback, useMemo } from "react";
import { useChatStore } from "@/stores/chat-store";
import { useProviderStore } from "@/stores/provider-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useConnectivityStore } from "@/stores/connectivity-store";
import { useChatSend } from "@/hooks/use-chat-send";
import { useModelContextSettings } from "@/hooks/use-chat-context-panel";

export function useChatPipeline({ projectId, webSearchEnabled }: { projectId?: string; webSearchEnabled: boolean }) {
  const providers = useProviderStore((state) => state.providers);
  const selectedProvider = useProviderStore((state) => state.selectedProvider);
  const models = useProviderStore((state) => state.models);
  const selectedModel = useProviderStore((state) => state.selectedModel);
  const connectionPhase = useProviderStore((state) => state.connectionPhase);
  const connectionError = useProviderStore((state) => state.connectionError);
  const modelLoadProgress = useChatStore((state) => state.modelLoadProgress);
  const favoriteModels = useSettingsStore((state) => state.favoriteModels);
  const connectivity = useConnectivityStore((state) => state.effectiveConnectivity);
  const { contextLength, reservedOutputTokens } = useModelContextSettings(selectedModel);
  const context = useMemo(() => ({ contextLength, reservedOutputTokens }), [contextLength, reservedOutputTokens]);
  const supportsImages = models.find((model) => model.id === selectedModel)?.supportsImages ?? false;
  const { handleSend, handleRetry } = useChatSend({
    projectId, selectedModel, selectedProvider, supportsImages,
    effectiveWebSearchEnabled: webSearchEnabled && connectivity === "online",
    selectedModelContextSettings: context,
  });
  const handleNewChat = useCallback(() => useChatStore.getState().setActiveConversationId(null), []);
  const handleDeleteChat = useCallback((id: string) => useChatStore.getState().deleteConversation(id), []);
  return { providers, selectedProvider, models, selectedModel, connectionPhase, connectionError, modelLoadProgress, favoriteModels, handleSend, handleRetry, handleNewChat, handleDeleteChat };
}
