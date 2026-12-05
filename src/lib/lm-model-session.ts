import {
  fetchLoadedLmStudioModelInstancesDirect,
  loadLmStudioModelDirect,
  runLmStudioExclusive,
  unloadLmStudioModelDirect,
  type LoadedLmStudioModelInstance,
} from "@/lib/lm-studio-client";
import { useSettingsStore } from "@/stores/settings-store";

let loadedModelId: string | null = null;
let loadedContextLength: number | null = null;
let loadedInstanceId: string | null = null;

export function normalizeLmStudioModelId(id: string): string {
  const trimmed = id.trim();
  if (!trimmed) return "";
  const atIndex = trimmed.indexOf("@");
  return atIndex >= 0 ? trimmed.slice(0, atIndex) : trimmed;
}

export function sameLmStudioModel(a: string, b: string): boolean {
  const left = normalizeLmStudioModelId(a);
  const right = normalizeLmStudioModelId(b);
  if (!left || !right) return false;
  if (left === right) return true;

  const leftTail = left.includes("/") ? left.split("/").pop() ?? left : left;
  const rightTail = right.includes("/") ? right.split("/").pop() ?? right : right;
  return leftTail.length > 0 && leftTail === rightTail;
}

function contextLengthFor(modelId: string): number {
  return useSettingsStore.getState().getModelSettings(modelId).contextLength;
}

async function loadDirect(modelId: string, contextLength = contextLengthFor(modelId)): Promise<void> {
  const id = modelId.trim();
  if (!id) return;
  const result = await loadLmStudioModelDirect(id, { contextLength });
  if (!result.success) throw new Error(result.message);
  loadedModelId = id;
  loadedContextLength = contextLength;
  loadedInstanceId = result.instanceId ?? id;
}

async function unloadDirect(instanceId: string): Promise<void> {
  const id = instanceId.trim();
  if (!id) return;
  const result = await unloadLmStudioModelDirect(id);
  if (!result.success) throw new Error(result.message);
  loadedModelId = null;
  loadedContextLength = null;
  loadedInstanceId = null;
}

/**
 * Unload every model instance without acquiring the exclusive lock. Only call
 * from code that already holds the lock (or from the locked wrapper below) —
 * otherwise two unloads could race each other.
 */
async function unloadAllLmStudioModelsDirect(): Promise<void> {
  const instances = await fetchActualLoadedModelInstances();
  for (const instance of instances) {
    try {
      await unloadDirect(instance.instanceId);
    } catch (err) {
      console.warn(
        "[LM Studio] Unload failed on shutdown:",
        err instanceof Error ? err.message : err,
      );
    }
  }
  loadedModelId = null;
  loadedContextLength = null;
  loadedInstanceId = null;
}

/** Unload every model instance Veyra (or LM Studio) has in memory. */
export async function unloadAllLmStudioModels(): Promise<void> {
  return runLmStudioExclusive(unloadAllLmStudioModelsDirect);
}

async function fetchActualLoadedModelInstances(): Promise<LoadedLmStudioModelInstance[]> {
  try {
    return await fetchLoadedLmStudioModelInstancesDirect();
  } catch {
    return [];
  }
}

/** Ensure the given model is the only one loaded in LM Studio. */
export async function ensureLmStudioModel(
  modelId: string,
  signal?: AbortSignal,
  onProgress?: (phase: string, percent?: number) => void,
  options?: { forceReload?: boolean; contextLength?: number },
): Promise<void> {
  return runLmStudioExclusive(async () => {
    if (signal?.aborted) return;
    const next = modelId.trim();
    if (!next) return;

    let actualLoadedInstances = await fetchActualLoadedModelInstances();
    const targetInstances = actualLoadedInstances.filter((instance) =>
      sameLmStudioModel(instance.modelId, next),
    );

    if (signal?.aborted) return;
    // Prefer LM Studio's live configuration over the last load Veyra recorded.
    const warmInstance = targetInstances.find((instance) => {
      const fallback = instance.instanceId === loadedInstanceId && loadedModelId === next
        ? loadedContextLength
        : null;
      return options?.contextLength != null && (instance.contextLength ?? fallback) === options.contextLength;
    });

    if (options?.forceReload && warmInstance) {
      for (const instance of actualLoadedInstances) {
        if (instance.instanceId === warmInstance.instanceId) continue;
        if (signal?.aborted) return;
        onProgress?.("unloading");
        await unloadDirect(instance.instanceId);
      }
      loadedModelId = next;
      loadedInstanceId = warmInstance.instanceId;
      loadedContextLength = options.contextLength ?? null;
      onProgress?.("ready");
      return;
    }

    const soleTargetLoaded =
      !options?.forceReload &&
      targetInstances.length > 0 &&
      actualLoadedInstances.length === targetInstances.length;

    if (soleTargetLoaded) {
      loadedModelId = next;
      const instance = targetInstances[0];
      if (loadedInstanceId !== instance.instanceId || instance.contextLength !== undefined) {
        loadedContextLength = instance.contextLength ?? null;
      }
      loadedInstanceId = instance.instanceId;
      onProgress?.("ready");
      return;
    }

    const unloadInstances = options?.forceReload
      ? targetInstances.length > 0
        ? targetInstances
        : actualLoadedInstances
      : actualLoadedInstances;

    if (unloadInstances.length > 0) {
      onProgress?.("unloading");
      for (const instance of unloadInstances) {
        if (signal?.aborted) return;
        await unloadDirect(instance.instanceId);
      }
    } else if (
      loadedModelId &&
      (options?.forceReload || !sameLmStudioModel(loadedModelId, next))
    ) {
      onProgress?.("unloading");
      try {
        await unloadDirect(loadedModelId);
      } catch {
        // Already inside the exclusive operation — clean up directly, since
        // queueing another exclusive operation here would deadlock until the
        // request timeout.
        await unloadAllLmStudioModelsDirect();
      }
    }

    if (signal?.aborted) return;
    actualLoadedInstances = await fetchActualLoadedModelInstances();
    const remaining = actualLoadedInstances.filter(
      (instance) => options?.forceReload
        ? sameLmStudioModel(instance.modelId, next)
        : !sameLmStudioModel(instance.modelId, next),
    );
    if (remaining.length > 0) {
      onProgress?.("unloading");
      for (const instance of remaining) {
        if (signal?.aborted) return;
        await unloadDirect(instance.instanceId);
      }
    }

    const needsLoad = options?.forceReload || targetInstances.length === 0;
    if (signal?.aborted) return;
    if (needsLoad) {
      onProgress?.("loading");
      await loadDirect(next, options?.contextLength);
    }

    loadedModelId = next;
    onProgress?.("ready");
  });
}

/** Before agent chat: reuse a compatible instance or load the requested context length. */
export async function prepareAgentLmStudioModel(
  chatModel: string,
  contextLength: number,
  signal?: AbortSignal,
  onProgress?: (phase: string, percent?: number) => void,
): Promise<void> {
  await ensureLmStudioModel(chatModel, signal, onProgress, {
    forceReload: true,
    contextLength,
  });
}

export type PostChatPipelineOptions = {
  chatModel: string;
  titleModel: string;
  summaryModel: string;
  /** Provider the chat ran on; background prep must follow it (cloud models must not touch LM Studio). */
  providerId?: string;
  willTitle: boolean;
  willSummarize: boolean;
  signal?: AbortSignal;
  runTitle: () => Promise<{ prompt?: string; output?: string } | string | void>;
  runSummary: () => Promise<{ prompt?: string; output?: string } | string | void>;
};

/**
 * Prepare a background pipeline model through the provider that owns it.
 * Falls back to direct LM Studio preparation when no provider is given.
 */
async function preparePipelineModel(
  providerId: string | undefined,
  modelId: string,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  if (providerId) {
    const { prepareProviderModel } = await import("@/lib/providers");
    await prepareProviderModel(providerId, modelId, { signal });
    return;
  }
  await ensureLmStudioModel(modelId, signal);
}

let localBackgroundJobs: Promise<unknown> = Promise.resolve();

/** Serialize local model swaps across background jobs. */
export function runPostChatModelPipeline(options: PostChatPipelineOptions) {
  if (options.providerId && options.providerId !== "lm-studio") return executePostChatModelPipeline(options);
  const job = localBackgroundJobs.then(() => executePostChatModelPipeline(options));
  localBackgroundJobs = job.catch(() => undefined);
  return job;
}

async function executePostChatModelPipeline(
  options: PostChatPipelineOptions,
): Promise<{ prompt?: string; output?: string } | void> {
  const {
    chatModel,
    titleModel,
    summaryModel,
    providerId,
    willTitle,
    willSummarize,
    signal,
    runTitle,
    runSummary,
  } = options;

  if (signal?.aborted) return;

  const prompts: string[] = [];
  const outputs: string[] = [];

  if (willTitle) {
    const result = await runWithPipelineModel(providerId, titleModel, runTitle, signal);
    if (result) {
      if (typeof result === "object") {
        if (result.prompt) prompts.push(`[Title]\n${result.prompt}`);
        if (result.output) outputs.push(`Title: ${result.output}`);
      } else {
        outputs.push(`Title: ${result}`);
      }
    }
  }

  if (willSummarize) {
    const result = await runWithPipelineModel(providerId, summaryModel, runSummary, signal);
    if (result) {
      if (typeof result === "object") {
        if (result.prompt) prompts.push(`[Summary]\n${result.prompt}`);
        if (result.output) outputs.push(`Summary: ${result.output.slice(0, 120)}${result.output.length > 120 ? "..." : ""}`);
      } else {
        outputs.push(`Summary: ${result.slice(0, 120)}${result.length > 120 ? "..." : ""}`);
      }
    }
  }

  if (!signal?.aborted) {
    await preparePipelineModel(providerId, chatModel, signal);
  }

  const prompt = prompts.length > 0 ? prompts.join("\n\n---\n\n") : undefined;
  const output = outputs.length > 0 ? outputs.join("\n") : undefined;
  return prompt || output ? { prompt, output } : undefined;
}

async function runWithPipelineModel(
  providerId: string | undefined,
  modelId: string,
  run: () => Promise<{ prompt?: string; output?: string } | string | void>,
  signal?: AbortSignal,
): Promise<{ prompt?: string; output?: string } | string | void> {
  if (signal?.aborted) return;
  await preparePipelineModel(providerId, modelId, signal);
  if (!signal?.aborted) return run();
}
