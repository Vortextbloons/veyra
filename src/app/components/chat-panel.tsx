import { useMemo, useState, useSyncExternalStore } from "react";
import type { ChatPanelProps } from "@/modules/chat/chat-types";
import { ProviderConnectionBanner } from "@/components/provider-connection-banner";
import { ProviderSelector } from "@/components/provider-selector";
import { ModelSelector, type Model } from "@/components/model-selector";
import { ModelLoadingBar } from "@/components/model-loading-bar";
import { AgentsPanel } from "@/modules/agents/components/agents-panel";
import { Composer } from "@/modules/chat/components/composer";
import { ContextMeterButton } from "@/modules/chat/components/context-meter";
import { abortAgentRuns, getAgentRunSnapshot, sameAgentRunScope, subscribeToAgentRuns } from "@/lib/agent-run-control";
import { useAgentStore } from "@/modules/agents/agent-store";
import { useProjectStore } from "@/modules/projects/project-store";
import { useBashAvailability } from "@/modules/agents/use-bash-availability";
import { useChatContextPanel } from "@/hooks/use-chat-context-panel";
import { useShallow } from "zustand/react/shallow";

export function ChatPanel({
  onSend, supportsImages, providers = [], selectedProvider = "", onProviderChange,
  providerConnectionPhase = "idle", providerConnectionError = null, onProviderReconnect,
  onProviderStartServer, models = [], selectedModel = "", onModelChange, favoriteModels = [],
  onToggleFavorite, contextStats, webSearchEnabled = false, onWebSearchChange,
  webSearchDisabled = false, webSearchDisabledReason, sidebarsCollapsed = 0, modelLoadProgress,
  agentSessions, activeAgentSessionId = null, agentRuntimeAvailable = null,
  agentProjectPath = "", onAgentProjectPathChange, onAgentRuntimeCheck, onAgentSessionStop, onRetryRequest,
}: ChatPanelProps) {
  const [suggestedPrompt, setSuggestedPrompt] = useState("");
  const runScopes = useSyncExternalStore(subscribeToAgentRuns, getAgentRunSnapshot, getAgentRunSnapshot).scopes;
  const project = useProjectStore((state) => state.projects.find((item) => item.id === state.activeProjectId));
  const activeScope = { projectId: project?.id, projectPath: agentProjectPath, sessionId: activeAgentSessionId };
  const pendingRun = runScopes.some((scope) => sameAgentRunScope(scope, activeScope));
  const active = useAgentStore(useShallow((state) => {
    const session = (agentSessions ?? state.sessions).find((item) => item.id === activeAgentSessionId);
    return session ? {
      id: session.id,
      status: session.status,
      projectId: session.projectId,
      projectPath: session.projectPath,
      contextTokens: session.contextTokens,
      contextUsage: session.contextUsage,
      eventCount: session.events.length,
    } : null;
  }));
  const running = active?.status === "running" ? active : null;
  const context = useChatContextPanel({
    activeAgentSession: active?.projectId === project?.id && active?.projectPath.trim() === agentProjectPath.trim() ? active : null,
  });
  const meterStats = contextStats ?? context.displayContextStats ?? {
    estimatedTokens: 0,
    contextLimit: context.resolvedContextLength,
    percentUsed: 0,
    includedMessages: 0,
    droppedMessages: 0,
    reservedOutputTokens: context.resolvedReservedOutputTokens,
  };
  const busy = Boolean(running || pendingRun);
  // A fresh chat keeps the composer compact; once there is a conversation to
  // read, the composer grows to the same width as the messages above it.
  const hasConversation = Boolean(active?.eventCount);
  // Bash is only exposed while a project folder is attached, so this probe
  // only matters there.
  const bashAvailability = useBashAvailability(Boolean(agentProjectPath.trim()));
  const currentProvider = providers.find((provider) => provider.id === selectedProvider);
  const selectorModels: Model[] = useMemo(() => {
    const favorites = new Set(favoriteModels);
    return models.map((model) => ({
      id: model.id, name: model.name, provider: currentProvider?.name ?? "LM Studio",
      contextWindow: model.contextWindow, size: model.size, isFavorite: favorites.has(model.id),
      supportsImages: model.supportsImages,
    }));
  }, [models, favoriteModels, currentProvider?.name]);
  const stop = () => {
    abortAgentRuns((scope) => sameAgentRunScope(scope, activeScope));
    if (running) onAgentSessionStop?.(running.id);
  };
  return <AgentsPanel
    sessions={agentSessions} activeSessionId={activeAgentSessionId}
    runtimeAvailable={agentRuntimeAvailable} projectPath={agentProjectPath}
    onProjectPathChange={(path) => onAgentProjectPathChange?.(path)}
    onCheckRuntime={() => onAgentRuntimeCheck?.()} onStopSession={(id) => onAgentSessionStop?.(id)}
    onRetryRequest={(turn) => onRetryRequest?.({ id: turn.id, content: turn.content })}
    onSuggestion={setSuggestedPrompt}
    connection={<ProviderConnectionBanner provider={currentProvider ?? null} phase={providerConnectionPhase} error={providerConnectionError} onReconnect={() => onProviderReconnect?.()} onStartServer={() => onProviderStartServer?.()} />}
    composer={<div className={`mx-auto w-full shrink-0 pb-3 pt-2 transition-[max-width] duration-200 ease-out ${hasConversation ? (sidebarsCollapsed ? "max-w-[1400px] px-6" : "max-w-[1400px] px-8") : (sidebarsCollapsed ? "max-w-[1100px] px-3" : "max-w-[1100px] px-4")}`}>
      {modelLoadProgress && modelLoadProgress.phase !== "ready" && <div className="px-1 pb-2"><ModelLoadingBar progress={modelLoadProgress} /></div>}
      <Composer key={activeAgentSessionId ?? "new"}
        suggestedPrompt={suggestedPrompt} onSend={onSend} onStop={stop}
        busy={busy} disabled={agentRuntimeAvailable !== true || !selectedModel || (busy && !running)}
        onSteer={running ? (text) => useAgentStore.getState().steerSession(running.id, text) : undefined}
        supportsImages={supportsImages ?? context.supportsImages} composerTextClass={sidebarsCollapsed ? "text-[14.5px]" : "text-[14px]"}
        webSearchEnabled={webSearchEnabled} onWebSearchChange={onWebSearchChange}
        webSearchDisabled={webSearchDisabled} webSearchDisabledReason={webSearchDisabledReason}
        contextIndicator={<ContextMeterButton stats={meterStats} sessionId={activeAgentSessionId ?? undefined} />}
        selectorControls={<>
          <ProviderSelector value={selectedProvider} providers={providers} onChange={onProviderChange} connectionPhase={providerConnectionPhase} onReconnect={(id) => onProviderReconnect?.(id)} onStartServer={(id) => onProviderStartServer?.(id)} />
          <ModelSelector value={selectedModel} models={selectorModels} onChange={onModelChange} onToggleFavorite={onToggleFavorite} />
        </>}
      />
      {bashAvailability && !bashAvailability.available ? (
        <p role="status" className="mx-auto mt-2 max-w-[720px] text-center text-[11px] leading-relaxed text-amber-300/85">
          {bashAvailability.message}
        </p>
      ) : (
        <p className="mt-2 text-center text-[11px] text-[var(--color-muted)]">{project ? project.name : "Can edit files and run commands"}{project && agentProjectPath ? " · Linked folder" : ""}</p>
      )}
    </div>}
  />;
}
