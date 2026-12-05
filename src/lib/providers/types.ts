import type { ChatMessage, ModelInfo, MessagePerformance } from "@/modules/chat/chat-types";
import type { ReasoningLevel } from "@/lib/reasoning-capabilities";

export type LmChatCompleteResult = {
  performance: MessagePerformance;
  responseId?: string;
  toolCalls?: ProviderToolCall[];
};

export type ProviderToolCall = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
};

export type ProviderToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type ProviderChatOptions = {
  messages: ChatMessage[];
  model: string;
  temperature?: number;
  contextLength?: number;
  maxTokens?: number;
  topP?: number;
  repetitionPenalty?: number;
  stopSequences?: string[];
  previousResponseId?: string;
  tools?: ProviderToolDefinition[];
  toolChoice?: "auto" | "none";
  reasoningEnabled?: boolean;
  reasoningLevel?: ReasoningLevel;
  responseFormat?: { type: "json_object" | "text" };
  signal?: AbortSignal;
  onChunk: (content: string, done: boolean) => void;
  onReasoningChunk?: (content: string, done: boolean) => void;
  onModelLoadProgress?: (phase: string, percent?: number) => void;
  onToolCallDetected?: (call: Pick<ProviderToolCall, "id" | "name">) => void;
  onComplete?: (result: LmChatCompleteResult) => void;
  onError: (error: string) => void;
};

export type ProviderConnectResult = {
  success: boolean;
  message?: string;
};

export type ProviderPrepareModelOptions = {
  signal?: AbortSignal;
  onProgress?: (phase: string, percent?: number) => void;
  contextLength?: number;
  forceReload?: boolean;
};

export type ProviderConnectivityRequirement = "local" | "internet";

export interface ProviderAdapter {
  id: string;
  name: string;
  connectivityRequirement: ProviderConnectivityRequirement;
  /** Optional capability flags. Use these to opt into provider-specific features. */
  capabilities?: {
    jsonMode?: boolean;
  };
  isAvailable: () => Promise<boolean>;
  fetchModels: () => Promise<ModelInfo[]>;
  sendChat: (options: ProviderChatOptions) => Promise<void>;
  /** Load or swap to the given model before a chat request. */
  prepareModel?: (modelId: string, options?: ProviderPrepareModelOptions) => Promise<void>;
  /** Unload all loaded model instances (e.g. on app shutdown). */
  unloadAllModels?: () => Promise<void>;
  /** Re-check availability without starting external processes. */
  reconnect?: () => Promise<ProviderConnectResult>;
  /** Start the provider's local server (e.g. LM Studio via `lms`). */
  startServer?: () => Promise<ProviderConnectResult>;
}
