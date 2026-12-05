import type { ChatMessage } from "@/modules/chat/chat-types";
import type {
  LmChatCompleteResult,
  ProviderChatOptions,
  ProviderToolCall,
  ProviderToolDefinition,
} from "@/lib/providers/types";
import type { LmChatStats } from "@/lib/performance";
import type { ReasoningLevel } from "@/lib/reasoning-capabilities";
import {
  DEFAULT_TEMPERATURE,
  formatLmStudioCaughtError,
  formatLmStudioRequestError,
  normalizeLmStudioBaseUrl,
  runLmStudioExclusive,
  type OpenAiStreamState,
  type StreamState,
  type V1OutputItem,
} from "@/lib/lm-studio-client";
import { withFetchTimeout } from "@/lib/abort-utils";
import { buildLmStudioInput } from "@/lib/message-attachments";
import { buildMessagePerformance } from "@/lib/performance";
import { usesNvidiaThinkingToggle } from "@/lib/reasoning-capabilities";
import {
  inspectLmStudioReasoning,
  lmStudioReasoningEffort,
  lmStudioReasoningValue,
} from "@/lib/lm-studio-reasoning";
import {
  createReasoningProtocolState,
  processReasoningProtocolChunk,
} from "@/lib/reasoning-protocol";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";

export const CHAT_PATH = "/api/v1/chat";
const OPENAI_CHAT_PATH = "/v1/chat/completions";

export type LmStudioChatOptions = Omit<ProviderChatOptions, "onComplete"> & {
  baseUrl?: string;
  store?: boolean;
  onComplete?: (result: LmChatCompleteResult) => void;
};

export type OpenAiChatSendOptions = {
  messages: ChatMessage[];
  model: string;
  baseUrl?: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  stopSequences?: string[];
  tools?: ProviderToolDefinition[];
  toolChoice?: "auto" | "none";
  reasoningEnabled?: boolean;
  reasoningLevel?: ReasoningLevel;
  responseFormat?: { type: "json_object" | "text" };
  headers?: Record<string, string>;
  omitUnsupportedFields?: boolean;
  signal?: AbortSignal;
  startedAt: number;
  onChunk: (content: string, done: boolean) => void;
  onReasoningChunk?: (content: string, done: boolean) => void;
  onToolCallDetected?: (call: Pick<ProviderToolCall, "id" | "name">) => void;
  onComplete?: (result: LmChatCompleteResult) => void;
  onError: (error: string) => void;
};

function formatTranscript(messages: ChatMessage[]): string {
  return messages
    .map((msg) => {
      const content = msg.content.trim();
      if (!content) return "";
      const label =
        msg.role === "user" ? "User" : msg.role === "assistant" ? "Assistant" : "System";
      return `${label}: ${content}`;
    })
    .filter(Boolean)
    .join("\n\n");
}

function isClosedTauriResourceError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /resource id \d+ is invalid/i.test(message);
}

type SseEventHandler = (eventType: string, data: string) => "continue" | "done";

/** Parse one SSE block and dispatch its data payload. Returns true on "done". */
function dispatchSseBlock(block: string, onEvent: SseEventHandler): boolean {
  let eventType = "";
  let data = "";

  for (const line of block.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("event:")) {
      eventType = trimmed.slice(6).trim();
    } else if (trimmed.startsWith("data:")) {
      data = trimmed.slice(5).trim();
    }
  }

  if (data && onEvent(eventType, data) === "done") return true;
  return false;
}

export async function readV1SseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: SseEventHandler,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch((error: unknown) => {
          if (!isClosedTauriResourceError(error)) throw error;
        });
        return;
      }

      const { done, value } = await reader.read().catch((error: unknown) => {
        if (signal?.aborted || isClosedTauriResourceError(error)) {
          return { done: true, value: undefined } as ReadableStreamReadResult<Uint8Array>;
        }
        throw error;
      });
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      // Servers may separate events with "\n\n" or "\r\n\r\n", and a "\r\n"
      // pair can straddle a chunk boundary. Normalize line endings to "\n",
      // but hold back a trailing "\r" until we know whether a "\n" follows.
      let trailingCr = "";
      if (buffer.endsWith("\r")) {
        trailingCr = "\r";
        buffer = buffer.slice(0, -1);
      }
      buffer = buffer.replace(/\r\n?/g, "\n") + trailingCr;

      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";

      for (const block of blocks) {
        if (dispatchSseBlock(block, onEvent)) return;
      }
    }

    buffer += decoder.decode();
    const tail = buffer.trim();
    if (tail) {
      dispatchSseBlock(tail, onEvent);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch (error) {
      if (!isClosedTauriResourceError(error)) {
        console.warn("[LM Studio] Failed to release stream reader:", error);
      }
    }
  }
}

export function parseToolArguments(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {};
    } catch {
      return {};
    }
  }
  return typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function stableToolCallId(index: number): string {
  return `tool-${index}`;
}

export function extractMessageText(output: V1OutputItem[] | undefined): string {
  if (!output?.length) return "";
  return output
    .filter((item): item is { type: "message"; content: string } => item.type === "message")
    .map((item) => item.content)
    .join("");
}

export function extractReasoningText(output: V1OutputItem[] | undefined): string {
  if (!output?.length) return "";
  return output
    .filter((item): item is { type: "reasoning"; content: string } => item.type === "reasoning")
    .map((item) => item.content)
    .join("");
}

export function extractToolCalls(output: V1OutputItem[] | undefined): ProviderToolCall[] {
  if (!output?.length) return [];
  const calls: ProviderToolCall[] = [];
  let fallbackIndex = 0;

  const pushCall = (value: unknown) => {
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    const fn = record.function && typeof record.function === "object"
      ? record.function as Record<string, unknown>
      : undefined;
    const name = typeof record.name === "string"
      ? record.name.trim()
      : typeof fn?.name === "string"
        ? fn.name.trim()
        : "";
    if (!name) return;
    calls.push({
      id:
        typeof record.id === "string"
          ? record.id
          : typeof record.call_id === "string"
            ? record.call_id
            : stableToolCallId(fallbackIndex),
      name,
      arguments: parseToolArguments(record.arguments ?? record.args ?? fn?.arguments),
    });
    fallbackIndex += 1;
  };

  for (const item of output) {
    if ("tool_calls" in item && Array.isArray(item.tool_calls)) {
      for (const call of item.tool_calls) pushCall(call);
    }

    if (item.type !== "tool_call" && item.type !== "function_call") continue;
    pushCall(item);
  }

  return calls;
}

export function buildV1ChatBody(options: {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  contextLength?: number;
  previousResponseId?: string;
  maxTokens?: number;
  topP?: number;
  repetitionPenalty?: number;
  stopSequences?: string[];
  store?: boolean;
  tools?: ProviderToolDefinition[];
  toolChoice?: "auto" | "none";
  reasoningEnabled?: boolean;
  reasoning?: string;
  responseFormat?: { type: "json_object" | "text" };
}): Record<string, unknown> {
  const {
    model,
    messages,
    temperature,
    previousResponseId,
    topP,
    repetitionPenalty,
    stopSequences,
    store = true,
    tools,
    toolChoice,
    reasoningEnabled,
    reasoning,
  } = options;
  const systemPrompt = messages
    .filter((m) => m.role === "system" && m.content.trim())
    .map((m) => m.content.trim())
    .join("\n\n");
  const dialogue = messages.filter((m) => m.role !== "system");

  const body: Record<string, unknown> = {
    model,
    stream: true,
    store,
    temperature: temperature ?? DEFAULT_TEMPERATURE,
  };

  // NOTE: LM Studio's /api/v1/chat endpoint does not accept `max_tokens`.
  // Token limits should be managed via the OpenAI-compatible endpoint if needed.

  if (topP != null && topP < 1) {
    body.top_p = topP;
  }

  if (repetitionPenalty != null && repetitionPenalty !== 1) {
    body.repeat_penalty = repetitionPenalty;
  }

  if (stopSequences && stopSequences.length > 0) {
    body.stop = stopSequences;
  }

  if (tools && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = toolChoice ?? "auto";
  }

  // LM Studio's native endpoint takes a single `reasoning` value and errors on
  // options the model does not advertise, so `reasoning` wins when resolved.
  if (reasoning) {
    body.reasoning = reasoning;
  } else if (reasoningEnabled === false) {
    body.reasoning = "off";
  }

  if (systemPrompt) {
    body.system_prompt = systemPrompt;
  }

  if (previousResponseId?.startsWith("resp_")) {
    body.previous_response_id = previousResponseId;
    const lastUser = [...dialogue].reverse().find((m) => m.role === "user");
    body.input = lastUser
      ? buildLmStudioInput(lastUser.content, lastUser.attachments)
      : "";
  } else {
    const lastUser = dialogue[dialogue.length - 1];
    const onlyUserTurn =
      dialogue.length === 1 && lastUser?.role === "user" && lastUser.attachments?.length;
    if (onlyUserTurn) {
      body.input = buildLmStudioInput(lastUser.content, lastUser.attachments);
    } else {
      body.input = formatTranscript(dialogue);
    }
  }

  if (typeof body.input === "string" && !body.input.trim()) {
    const lastUser = [...dialogue].reverse().find((m) => m.role === "user" && m.content.trim());
    if (lastUser) {
      body.input = buildLmStudioInput(lastUser.content.trim(), lastUser.attachments);
    }
  }

  return body;
}

export function processV1StreamEvent(
  eventType: string,
  data: string,
  state: StreamState,
  onChunk: (content: string, done: boolean) => void,
  onReasoningChunk?: (content: string, done: boolean) => void,
  onModelLoadProgress?: (phase: string, percent?: number) => void,
): "continue" | "done" {
  if (!data) return "continue";

  try {
    const parsed = JSON.parse(data) as {
      type?: string;
      content?: string;
      result?: {
        output?: V1OutputItem[];
        stats?: LmChatStats;
        response_id?: string;
      };
      error?: { message?: string };
    };

    const type = parsed.type ?? eventType;

    if (type === "reasoning.delta" && parsed.content) {
      state.accumulatedReasoning += parsed.content;
      onReasoningChunk?.(parsed.content, false);
      return "continue";
    }

    if (type === "message.delta" && parsed.content) {
      if (state.firstTokenAt == null) state.firstTokenAt = Date.now();
      state.accumulatedContent += parsed.content;
      onChunk(parsed.content, false);
      return "continue";
    }

    if (type.startsWith("model_load.")) {
      const phase = type === "model_load.start" ? "loading"
        : type === "model_load.progress" ? "loading"
        : type === "model_load.end" ? "ready"
        : type === "model_load.error" ? "error"
        : "loading";
      const percent = typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>).percent != null
          ? Number((parsed as Record<string, unknown>).percent)
          : undefined
        : undefined;
      onModelLoadProgress?.(phase, Number.isFinite(percent) ? percent : undefined);
      return "continue";
    }

    if (type === "error") {
      console.error("[LM Studio]", parsed.error?.message ?? "Stream error");
      return "continue";
    }

    if (type === "chat.end" && parsed.result) {
      if (parsed.result.stats) state.stats = parsed.result.stats;
      if (parsed.result.response_id) state.responseId = parsed.result.response_id;

      const toolCalls = extractToolCalls(parsed.result.output);
      if (toolCalls.length > 0) state.toolCalls = toolCalls;

      const finalReasoning = extractReasoningText(parsed.result.output);
      if (finalReasoning.length > state.accumulatedReasoning.length) {
        const reasoningRemainder = finalReasoning.slice(state.accumulatedReasoning.length);
        if (reasoningRemainder) {
          state.accumulatedReasoning = finalReasoning;
          onReasoningChunk?.(reasoningRemainder, false);
        }
      }

      const finalText = extractMessageText(parsed.result.output);
      if (finalText && finalText.length > state.accumulatedContent.length) {
        const remainder = finalText.slice(state.accumulatedContent.length);
        if (remainder) {
          if (state.firstTokenAt == null) state.firstTokenAt = Date.now();
          state.accumulatedContent = finalText;
          onChunk(remainder, false);
        }
      }

      onReasoningChunk?.("", true);
      onChunk("", true);
      return "done";
    }
  } catch {
    // skip malformed chunk
  }

  return "continue";
}

function openAiChatUrl(baseUrl?: string): string {
  const root = normalizeLmStudioBaseUrl(baseUrl);
  return root.endsWith("/v1") ? `${root}/chat/completions` : `${root}${OPENAI_CHAT_PATH}`;
}

function buildOpenAiMessage(message: ChatMessage): Record<string, unknown> {
  const imageAttachments = message.attachments?.filter((a) => a.fileType === "image") ?? [];
  const fileAttachments = message.attachments?.filter((a) => a.fileType !== "image" && a.textContent) ?? [];
  const hasImages = imageAttachments.length > 0;
  const hasFiles = fileAttachments.length > 0;

  if (hasImages || hasFiles) {
    const contentParts: Array<Record<string, unknown>> = [];

    const text = message.content.trim();
    if (text) {
      contentParts.push({ type: "text", text });
    }

    for (const att of fileAttachments) {
      contentParts.push({
        type: "text",
        text: `\n\n--- File: ${att.name} (${att.mimeType}) ---\n${att.textContent}\n--- End: ${att.name} ---`,
      });
    }

    for (const att of imageAttachments) {
      contentParts.push({
        type: "image_url",
        image_url: { url: att.dataUrl },
      });
    }

    return {
      role: message.role,
      content: contentParts.length > 0 ? contentParts : message.content,
    };
  }

  return {
    role: message.role,
    content: message.content,
  };
}

export function buildOpenAiChatBody(options: {
  model: string;
  messages: ChatMessage[];
  baseUrl?: string;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  stopSequences?: string[];
  tools?: ProviderToolDefinition[];
  toolChoice?: "auto" | "none";
  stream?: boolean;
  reasoningEnabled?: boolean;
  reasoningLevel?: ReasoningLevel;
  responseFormat?: { type: "json_object" | "text" };
  omitUnsupportedFields?: boolean;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: options.model,
    messages: options.messages.map(buildOpenAiMessage),
    stream: options.stream ?? false,
    temperature: options.temperature ?? DEFAULT_TEMPERATURE,
  };

  if (options.maxTokens != null && options.maxTokens > 0) body.max_tokens = options.maxTokens;
  if (options.topP != null && options.topP < 1) body.top_p = options.topP;
  if (options.stopSequences && options.stopSequences.length > 0) body.stop = options.stopSequences;
  if (options.tools && options.tools.length > 0) {
    body.tools = options.tools;
    body.tool_choice = options.toolChoice ?? "auto";
  }
  if (usesNvidiaThinkingToggle(options.model, options.baseUrl) && !options.omitUnsupportedFields) {
    body.chat_template_kwargs = {
      enable_thinking: options.reasoningLevel ? options.reasoningLevel !== "off" : options.reasoningEnabled !== false,
    };
  } else if (options.reasoningLevel && !options.omitUnsupportedFields) {
    // Prefer the exact options the endpoint advertises; unknown support sends
    // nothing so a model is never rejected for an unsupported effort value.
    const advertised = lmStudioReasoningEffort(options.model, options.reasoningLevel, options.baseUrl);
    const effort =
      advertised ??
      (options.reasoningLevel === "off"
        ? "none"
        : options.reasoningLevel);
    body.reasoning_effort = effort;
  } else if (options.reasoningEnabled === false && !options.omitUnsupportedFields) {
    body.reasoning_effort = "none";
  }
  if (options.responseFormat?.type === "json_object") {
    body.response_format = { type: "json_object" };
  }

  return body;
}

function buildOpenAiUsageStats(
  usage: { prompt_tokens?: number; completion_tokens?: number },
  stopReason?: string,
): LmChatStats {
  return {
    tokens_per_second: 0,
    time_to_first_token: 0,
    generation_time: 0,
    stop_reason: stopReason,
    input_tokens: usage.prompt_tokens,
    total_output_tokens: usage.completion_tokens,
  } as LmChatStats;
}

export function finalizeOpenAiToolCalls(state: OpenAiStreamState): ProviderToolCall[] {
  if (state.toolCallAccumulators.size === 0) return [];
  return [...state.toolCallAccumulators.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, acc]) => ({
      id: acc.id ?? stableToolCallId(index),
      name: acc.name ?? "",
      arguments: parseToolArguments(acc.arguments),
    }))
    .filter((call) => call.name);
}

/** Shared finalization for SSE `[DONE]` and non-stream OpenAI-compatible replies. */
function finalizeOpenAiResponse(
  state: OpenAiStreamState,
  onChunk: (content: string, done: boolean) => void,
  onReasoningChunk?: (content: string, done: boolean) => void,
): void {
  const normalized = processReasoningProtocolChunk(
    state.reasoningProtocol ??= createReasoningProtocolState(),
    "",
    true,
  );
  if (normalized.reasoning) {
    state.accumulatedReasoning += normalized.reasoning;
    onReasoningChunk?.(normalized.reasoning, false);
  }
  if (normalized.content) {
    if (state.firstTokenAt == null) state.firstTokenAt = Date.now();
    state.accumulatedContent += normalized.content;
    onChunk(normalized.content, false);
  }
  if (!state.toolCalls?.length) {
    const toolCalls = finalizeOpenAiToolCalls(state);
    if (toolCalls.length > 0) state.toolCalls = toolCalls;
  }
  onReasoningChunk?.("", true);
  onChunk("", true);
}

export function processOpenAiStreamData(
  data: string,
  state: OpenAiStreamState,
  onChunk: (content: string, done: boolean) => void,
  onReasoningChunk?: (content: string, done: boolean) => void,
  onToolCallDetected?: (call: Pick<ProviderToolCall, "id" | "name">) => void,
): "continue" | "done" {
  if (data === "[DONE]") {
    finalizeOpenAiResponse(state, onChunk, onReasoningChunk);
    return "done";
  }

  try {
    const parsed = JSON.parse(data) as {
      id?: string;
      choices?: Array<{
        delta?: {
          content?: string | null;
          reasoning_content?: string | null;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
        finish_reason?: string | null;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };

    if (parsed.id) state.responseId = parsed.id;

    const choice = parsed.choices?.[0];
    const delta = choice?.delta;

    if (delta?.reasoning_content) {
      state.accumulatedReasoning += delta.reasoning_content;
      onReasoningChunk?.(delta.reasoning_content, false);
    }

    if (delta?.content) {
      const normalized = processReasoningProtocolChunk(
        state.reasoningProtocol ??= createReasoningProtocolState(),
        delta.content,
      );
      if (normalized.reasoning) {
        state.accumulatedReasoning += normalized.reasoning;
        onReasoningChunk?.(normalized.reasoning, false);
      }
      if (normalized.content) {
        if (state.firstTokenAt == null) state.firstTokenAt = Date.now();
        state.accumulatedContent += normalized.content;
        onChunk(normalized.content, false);
      }
    }

    if (delta?.tool_calls) {
      for (const call of delta.tool_calls) {
        const index = call.index ?? 0;
        let acc = state.toolCallAccumulators.get(index);
        if (!acc) {
          acc = { arguments: "" };
          state.toolCallAccumulators.set(index, acc);
        }
        if (call.id) acc.id = call.id;
        if (call.function?.name) acc.name = call.function.name;
        if (call.function?.arguments) acc.arguments += call.function.arguments;

        if (call.function?.name && !state.notifiedToolIndices.has(index)) {
          state.notifiedToolIndices.add(index);
          onToolCallDetected?.({
            id: call.id ?? acc.id ?? `tool-${index}`,
            name: call.function.name,
          });
        }
      }
    }

    if (parsed.usage) {
      state.stats = buildOpenAiUsageStats(parsed.usage, choice?.finish_reason ?? undefined);
    }

    if (choice?.finish_reason === "tool_calls") {
      const toolCalls = finalizeOpenAiToolCalls(state);
      if (toolCalls.length > 0) state.toolCalls = toolCalls;
    }
  } catch {
    // skip malformed chunk
  }

  return "continue";
}

export async function sendOpenAiCompatibleChat(
  options: OpenAiChatSendOptions,
): Promise<void> {
  const streamState: OpenAiStreamState = {
    accumulatedContent: "",
    accumulatedReasoning: "",
    toolCallAccumulators: new Map(),
    notifiedToolIndices: new Set(),
  };

  try {
    const { signal: fetchSignal, cleanup: cleanupFetchTimeout } = withFetchTimeout(options.signal);
    try {
      const res = await tauriFetch(openAiChatUrl(options.baseUrl), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...options.headers },
        body: JSON.stringify(buildOpenAiChatBody({ ...options, stream: true })),
        signal: fetchSignal,
      });

      if (!res.ok) {
        options.onError(await formatLmStudioRequestError(res));
        return;
      }

      const handleEvent = (_eventType: string, data: string) =>
        processOpenAiStreamData(data, streamState, options.onChunk, options.onReasoningChunk, options.onToolCallDetected);

      if (res.body) {
        await readV1SseStream(res.body, handleEvent, options.signal);
      } else {
        const json = await res.json() as {
          id?: string;
          choices?: Array<{
            message?: {
              content?: string | null;
              reasoning_content?: string | null;
              tool_calls?: unknown;
            };
            finish_reason?: string;
          }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        };
        const choice = json.choices?.[0];
        const message = choice?.message;
        streamState.responseId = json.id;
        const reasoning = message?.reasoning_content?.trim() ?? "";
        if (reasoning) {
          streamState.accumulatedReasoning = reasoning;
          options.onReasoningChunk?.(reasoning, false);
        }
        const content = message?.content ?? "";
        if (content) streamState.firstTokenAt = Date.now();
        if (json.usage) {
          streamState.stats = buildOpenAiUsageStats(json.usage, choice?.finish_reason);
        }
        streamState.toolCalls = extractToolCalls([
          { type: "message", content, tool_calls: message?.tool_calls },
        ]);
        finalizeOpenAiResponse(streamState, options.onChunk, options.onReasoningChunk);
      }

      if (!streamState.toolCalls?.length) {
        const toolCalls = finalizeOpenAiToolCalls(streamState);
        if (toolCalls.length > 0) streamState.toolCalls = toolCalls;
      }

      options.onComplete?.({
        performance: buildMessagePerformance({
          content: streamState.accumulatedContent,
          startedAt: options.startedAt,
          completedAt: Date.now(),
          firstTokenAt: streamState.firstTokenAt,
          stats: streamState.stats,
        }),
        responseId: streamState.responseId,
        toolCalls: streamState.toolCalls,
      });
    } finally {
      cleanupFetchTimeout();
    }
  } catch (err: unknown) {
    options.onError(formatLmStudioCaughtError(err, options.signal));
  }
}

export async function sendLmStudioChat(options: LmStudioChatOptions): Promise<void> {
  const run = () => sendLmStudioChatImpl(options);
  return runLmStudioExclusive(run);
}

async function sendLmStudioChatImpl(options: LmStudioChatOptions): Promise<void> {
  const {
    messages,
    model,
    baseUrl,
    temperature,
    contextLength,
    maxTokens,
    topP,
    repetitionPenalty,
    stopSequences,
    store,
    previousResponseId,
    tools,
    toolChoice,
    reasoningEnabled,
    reasoningLevel,
    responseFormat,
    signal,
    onChunk,
    onReasoningChunk,
    onModelLoadProgress,
    onToolCallDetected,
    onComplete,
    onError,
  } = options;

  const startedAt = Date.now();
  const streamState: StreamState = {
    accumulatedContent: "",
    accumulatedReasoning: "",
  };

  if (tools && tools.length > 0) {
    await sendOpenAiCompatibleChat({
      messages,
      model,
      baseUrl,
      temperature,
      maxTokens,
      topP,
      stopSequences,
      tools,
      toolChoice,
      reasoningEnabled,
      reasoningLevel,
      responseFormat,
      signal,
      startedAt,
      onChunk,
      onReasoningChunk,
      onToolCallDetected,
      onComplete,
      onError,
    });
    return;
  }

  try {
    // Resolve capabilities independently of composer lookup timing.
    if (reasoningLevel) await inspectLmStudioReasoning(model, baseUrl);
    if (signal?.aborted) return;
    const { signal: fetchSignal, cleanup: cleanupFetchTimeout } = withFetchTimeout(signal);
    try {
      const res = await tauriFetch(`${normalizeLmStudioBaseUrl(baseUrl)}${CHAT_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          buildV1ChatBody({
            model,
            messages,
            temperature,
            contextLength,
            maxTokens,
            topP,
            repetitionPenalty,
            stopSequences,
            store,
            previousResponseId,
            tools,
            toolChoice,
            reasoningEnabled,
            reasoning: reasoningLevel ? lmStudioReasoningValue(model, reasoningLevel, baseUrl) : undefined,
            responseFormat,
          }),
        ),
        signal: fetchSignal,
      });

      if (!res.ok) {
        onError(await formatLmStudioRequestError(res));
        return;
      }

      const handleEvent = (eventType: string, data: string) =>
        processV1StreamEvent(eventType, data, streamState, onChunk, onReasoningChunk, onModelLoadProgress);

      if (res.body) {
        await readV1SseStream(res.body, handleEvent, signal);
      } else {
        const json = (await res.json()) as {
          output?: Array<{ type: string; content: string; tool_calls?: unknown }>;
          stats?: LmChatStats;
          response_id?: string;
        };
        streamState.stats = json.stats;
        streamState.responseId = json.response_id;
        const toolCalls = extractToolCalls(json.output);
        if (toolCalls.length > 0) streamState.toolCalls = toolCalls;
        const reasoning = extractReasoningText(json.output);
        if (reasoning) {
          streamState.accumulatedReasoning = reasoning;
          onReasoningChunk?.(reasoning, false);
        }
        const text = extractMessageText(json.output);
        if (text) {
          streamState.firstTokenAt = Date.now();
          streamState.accumulatedContent = text;
          onChunk(text, false);
        }
        onReasoningChunk?.("", true);
        onChunk("", true);
      }

      onComplete?.({
        performance: buildMessagePerformance({
          content: streamState.accumulatedContent,
          startedAt,
          completedAt: Date.now(),
          firstTokenAt: streamState.firstTokenAt,
          stats: streamState.stats,
        }),
        responseId: streamState.responseId,
        toolCalls: streamState.toolCalls,
      });
    } finally {
      cleanupFetchTimeout();
    }
  } catch (err: unknown) {
    onError(formatLmStudioCaughtError(err, signal));
  }
}
