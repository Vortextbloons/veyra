import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { invoke } from "@tauri-apps/api/core";
import type { ModelInfo } from "@/modules/chat/chat-types";
import type { ProviderToolCall } from "@/lib/providers/types";
import type { LmChatStats } from "@/lib/performance";
import type { ReasoningProtocolState } from "@/lib/reasoning-protocol";
import { inferSupportsImages } from "@/lib/message-attachments";
import { rememberLmStudioReasoningOptions } from "@/lib/lm-studio-reasoning";

export const DEFAULT_LM_STUDIO_BASE_URL = "http://localhost:1234";
export const DEFAULT_TEMPERATURE = 0.7;

/** One base-URL normalizer shared by every LM Studio endpoint. */
export function normalizeLmStudioBaseUrl(baseUrl?: string): string {
  return (baseUrl?.trim() || DEFAULT_LM_STUDIO_BASE_URL).replace(/\/+$/, "");
}

export type V1OutputItem =
  | { type: "message"; content: string; tool_calls?: unknown }
  | { type: "reasoning"; content: string }
  | {
      type: "tool_call" | "function_call";
      id?: string;
      call_id?: string;
      name?: string;
      arguments?: unknown;
      args?: unknown;
      function?: { name?: string; arguments?: unknown };
    }
  | { type: string; content?: string };

export type StreamState = {
  firstTokenAt?: number;
  accumulatedContent: string;
  accumulatedReasoning: string;
  stats?: LmChatStats;
  responseId?: string;
  toolCalls?: ProviderToolCall[];
};

export type OpenAiStreamState = StreamState & {
  toolCallAccumulators: Map<number, { id?: string; name?: string; arguments: string }>;
  notifiedToolIndices: Set<number>;
  reasoningProtocol?: ReasoningProtocolState;
};

export type LmStudioModelEntry = {
  id?: unknown;
  key?: unknown;
  model?: unknown;
  path?: unknown;
  loaded?: unknown;
  state?: unknown;
  status?: unknown;
  loaded_instances?: unknown;
  /** `/api/v1/models` exposes per-model capabilities, including reasoning options. */
  capabilities?: unknown;
  selected_variant?: unknown;
  variants?: unknown;
};

export type LoadedLmStudioModelInstance = {
  modelId: string;
  instanceId: string;
  contextLength?: number;
};

export type LmStudioReasoningReport = {
  modelId: string;
  options: string[];
  defaultOption?: string;
};

/** Accept every shape LM Studio uses for its native model listing. */
export function parseLmStudioModelEntries(json: unknown): LmStudioModelEntry[] {
  if (Array.isArray(json)) return json as LmStudioModelEntry[];
  if (!json || typeof json !== "object") return [];

  const record = json as Record<string, unknown>;
  if (Array.isArray(record.data)) return record.data as LmStudioModelEntry[];
  if (Array.isArray(record.models)) return record.models as LmStudioModelEntry[];
  if (Array.isArray(record.loaded)) return record.loaded as LmStudioModelEntry[];
  return [];
}

/** The single parser for the reasoning capabilities advertised by a model entry. */
export function reasoningReportFromEntry(entry: LmStudioModelEntry): LmStudioReasoningReport | null {
  const record = entry as Record<string, unknown>;
  const selected = typeof record.selected_variant === "string" ? record.selected_variant : "";
  const keyed = typeof record.key === "string" ? record.key : "";
  const modelId = (selected || keyed).trim();
  if (!modelId) return null;

  const capabilities = record.capabilities;
  if (!capabilities || typeof capabilities !== "object") return null;
  const reasoning = (capabilities as Record<string, unknown>).reasoning;
  if (!reasoning || typeof reasoning !== "object") return null;

  const reasoningRecord = reasoning as Record<string, unknown>;
  const allowed = Array.isArray(reasoningRecord.allowed_options)
    ? reasoningRecord.allowed_options.filter((option): option is string => typeof option === "string")
    : [];
  if (allowed.length === 0) return null;

  const defaultOption =
    typeof reasoningRecord.default === "string" ? reasoningRecord.default : undefined;
  return { modelId, options: allowed, defaultOption };
}

/** One native model fetch, shared by model discovery and reasoning detection. */
export async function fetchNativeModels(baseUrl?: string): Promise<LmStudioModelEntry[]> {
  try {
    const res = await tauriFetch(`${normalizeLmStudioBaseUrl(baseUrl)}/api/v1/models`);
    if (!res.ok) return [];
    return parseLmStudioModelEntries(await res.json());
  } catch {
    return [];
  }
}

export async function isServerRunning(baseUrl?: string): Promise<boolean> {
  try {
    const res = await tauriFetch(`${normalizeLmStudioBaseUrl(baseUrl)}/v1/models`);
    return res.ok;
  } catch {
    return false;
  }
}

export async function startServer(baseUrl?: string): Promise<{ success: boolean; message: string }> {
  try {
    const endpoint = await invoke<string>("start_lm_studio_server", {
      baseUrl: baseUrl?.trim() || null,
    });
    return { success: true, message: `Server ready at ${endpoint}` };
  } catch (err) {
    return {
      success: false,
      message: err instanceof Error ? err.message : "Failed to start LM Studio server",
    };
  }
}

export async function ensureServerRunning(baseUrl?: string): Promise<boolean> {
  const url = normalizeLmStudioBaseUrl(baseUrl);
  if (await isServerRunning(url)) return true;

  const result = await startServer(url);
  if (!result.success) {
    console.error("[LM Studio]", result.message);
    return false;
  }

  return isServerRunning(url);
}

function modelIdFromEntry(entry: LmStudioModelEntry): string {
  const record = entry as Record<string, unknown>;
  const selectedVariant = record.selected_variant;
  if (typeof selectedVariant === "string" && selectedVariant.trim()) {
    return selectedVariant.trim();
  }
  const value = entry.id ?? entry.key ?? entry.model ?? entry.path;
  return typeof value === "string" ? value.trim() : "";
}

function loadedInstancesFromEntry(entry: LmStudioModelEntry): LoadedLmStudioModelInstance[] {
  if (!Array.isArray(entry.loaded_instances)) return [];
  const modelId = modelIdFromEntry(entry);
  if (!modelId) return [];

  return entry.loaded_instances
    .map((instance) => {
      if (!instance || typeof instance !== "object") return null;
      const { id, config } = instance as { id?: unknown; config?: { context_length?: unknown } };
      const instanceId = typeof id === "string" ? id.trim() : "";
      if (!instanceId) return null;
      const contextLength = config?.context_length;
      return typeof contextLength === "number" && Number.isSafeInteger(contextLength) && contextLength > 0
        ? { modelId, instanceId, contextLength }
        : { modelId, instanceId };
    })
    .filter((instance): instance is LoadedLmStudioModelInstance => Boolean(instance));
}

function isLoadedModelEntry(entry: LmStudioModelEntry): boolean {
  if (entry.loaded === true) return true;
  const state = typeof entry.state === "string" ? entry.state.toLowerCase() : "";
  const status = typeof entry.status === "string" ? entry.status.toLowerCase() : "";
  return state === "loaded" || status === "loaded";
}

/** Cache the reasoning options LM Studio advertises so requests only use accepted values. */
async function cacheReasoningOptions(baseUrl?: string): Promise<void> {
  for (const entry of await fetchNativeModels(baseUrl)) {
    const found = reasoningReportFromEntry(entry);
    if (found) rememberLmStudioReasoningOptions(found.modelId, found.options, baseUrl);
  }
}

export async function fetchModels(baseUrl?: string): Promise<ModelInfo[]> {
  try {
    const res = await tauriFetch(`${normalizeLmStudioBaseUrl(baseUrl)}/v1/models`);
    if (!res.ok) return [];
    const json = await res.json() as { data?: Array<{ id: string }> };
    await cacheReasoningOptions(baseUrl);
    return (json.data ?? []).map((m) => ({
      id: m.id,
      name: m.id,
      supportsImages: inferSupportsImages(m.id),
    }));
  } catch {
    return [];
  }
}

export async function fetchLoadedLmStudioModelInstancesDirect(
  baseUrl?: string,
): Promise<LoadedLmStudioModelInstance[]> {
  return (await fetchNativeModels(baseUrl)).flatMap((entry) => {
    const instances = loadedInstancesFromEntry(entry);
    if (instances.length > 0) return instances;
    if (!isLoadedModelEntry(entry)) return [];

    const modelId = modelIdFromEntry(entry);
    return modelId ? [{ modelId, instanceId: modelId }] : [];
  });
}

export async function loadLmStudioModelDirect(
  model: string,
  options?: {
    baseUrl?: string;
    contextLength?: number;
    flashAttention?: boolean;
  },
): Promise<{ success: boolean; message: string; instanceId?: string }> {
  try {
    const res = await tauriFetch(`${normalizeLmStudioBaseUrl(options?.baseUrl)}/api/v1/models/load`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        context_length: options?.contextLength,
        flash_attention: options?.flashAttention,
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      return { success: false, message: `Load failed (${res.status}): ${text}` };
    }

    const json = await res.json() as { load_time_seconds?: number; instance_id?: unknown };
    return {
      success: true,
      message: `Model loaded in ${json.load_time_seconds?.toFixed(1)}s`,
      ...(typeof json.instance_id === "string" ? { instanceId: json.instance_id } : {}),
    };
  } catch (err) {
    return {
      success: false,
      message: err instanceof Error ? err.message : "Failed to load model",
    };
  }
}

export async function unloadLmStudioModelDirect(
  instanceId: string,
  baseUrl?: string,
): Promise<{ success: boolean; message: string }> {
  try {
    const res = await tauriFetch(`${normalizeLmStudioBaseUrl(baseUrl)}/api/v1/models/unload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instance_id: instanceId }),
    });

    if (!res.ok) {
      const text = await res.text();
      return { success: false, message: `Unload failed (${res.status}): ${text}` };
    }

    return { success: true, message: "Model unloaded" };
  } catch (err) {
    return {
      success: false,
      message: err instanceof Error ? err.message : "Failed to unload model",
    };
  }
}

/** Serializes all LM Studio HTTP work so only one request runs at a time. */
let chain: Promise<void> = Promise.resolve();

const DEFAULT_LM_STUDIO_TASK_TIMEOUT_MS = 300_000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`LM Studio request timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export function runLmStudioExclusive<T>(
  task: () => Promise<T>,
  timeoutMs = DEFAULT_LM_STUDIO_TASK_TIMEOUT_MS,
): Promise<T> {
  const run = chain.then(
    () => withTimeout(task(), timeoutMs),
    () => withTimeout(task(), timeoutMs),
  );
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function formatLmStudioRequestError(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  return text
    ? `Request failed (${res.status}): ${text.slice(0, 200)}`
    : `Request failed with status ${res.status}`;
}

export function formatLmStudioCaughtError(err: unknown, signal?: AbortSignal): string {
  if (signal?.aborted) return "Request aborted";
  return err instanceof Error ? err.message : "Unknown error";
}
