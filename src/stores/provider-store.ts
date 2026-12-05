import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import type { ModelInfo, ProviderInfo } from "@/modules/chat/chat-types";
import { isProviderAllowedForConnectivity } from "@/lib/connectivity/provider-connectivity";
import { configureCloudProviderAdapters, getInitialProviders, getProviderAdapter } from "@/lib/providers";
import { defaultCloudProviders, mergeCloudProviderPresets, type CloudProviderConfig } from "@/lib/providers/cloud-config";

export type ProviderConnectionPhase = "idle" | "connecting" | "error";

const PROVIDER_STORAGE_KEY = "veyra.provider.v1";
const MODEL_CACHE_KEY = "veyra.models.cache.v1";
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;

type ProviderStore = {
  selectedProvider: string;
  selectedModelByProvider: Record<string, string>;
  providers: ProviderInfo[];
  models: ModelInfo[];
  selectedModel: string;
  connectionPhase: ProviderConnectionPhase;
  connectionError: string | null;
  cloudProviders: CloudProviderConfig[];
  initializeProvider: () => void;
  ensureProviderReady: (refresh?: boolean) => Promise<void>;
  connectProvidersOnStartup: () => Promise<void>;
  selectProvider: (providerId: string) => Promise<void>;
  reconnectProvider: (providerId?: string) => Promise<void>;
  startProviderServer: (providerId?: string) => Promise<void>;
  setSelectedModel: (modelId: string) => void;
  upsertCloudProvider: (config: CloudProviderConfig) => void;
  removeCloudProvider: (providerId: string) => void;
};

type ModelCacheEntry = {
  providerId: string;
  models: ModelInfo[];
  cachedAt: number;
};

const DEFAULT_PROVIDER = "lm-studio";

function loadCachedModels(providerId: string): ModelInfo[] | null {
  try {
    const raw = localStorage.getItem(MODEL_CACHE_KEY);
    if (!raw) return null;
    const entries = JSON.parse(raw) as ModelCacheEntry[];
    const entry = entries.find((item) => item.providerId === providerId);
    if (!entry) return null;
    if (Date.now() - entry.cachedAt > MODEL_CACHE_TTL_MS) return null;
    return entry.models;
  } catch {
    return null;
  }
}

function saveCachedModels(providerId: string, models: ModelInfo[]): void {
  try {
    const raw = localStorage.getItem(MODEL_CACHE_KEY);
    const entries = raw ? (JSON.parse(raw) as ModelCacheEntry[]) : [];
    const next = entries.filter((item) => item.providerId !== providerId);
    next.push({ providerId, models, cachedAt: Date.now() });
    localStorage.setItem(MODEL_CACHE_KEY, JSON.stringify(next));
  } catch {
    // storage unavailable
  }
}

function resolveModelId(models: ModelInfo[], preferredId: string): string {
  if (preferredId && models.some((model) => model.id === preferredId)) {
    return preferredId;
  }
  return models[0]?.id ?? "";
}

/** Single source of truth for the model selected for a provider. */
export const selectSelectedModel = (
  state: Pick<ProviderStore, "selectedProvider" | "selectedModelByProvider">,
): string => state.selectedModelByProvider[state.selectedProvider] ?? "";

function preferredModelForProvider(state: ProviderStore, providerId: string): string {
  return selectSelectedModel({
    selectedProvider: providerId,
    selectedModelByProvider: state.selectedModelByProvider,
  });
}

function persistModelChoice(
  set: (partial: Partial<ProviderStore>) => void,
  get: () => ProviderStore,
  providerId: string,
  modelId: string,
): void {
  if (!modelId) return;
  const selectedModelByProvider = {
    ...get().selectedModelByProvider,
    [providerId]: modelId,
  };
  set({
    selectedProvider: providerId,
    selectedModelByProvider,
    selectedModel: selectSelectedModel({ selectedProvider: providerId, selectedModelByProvider }),
  });
}

/**
 * Applies the model cache to a store snapshot. Rehydration and the post-hydration
 * initializer used to repeat this, with subtly different fallbacks.
 */
function applyCachedModels(
  state: ProviderStore,
  cached = loadCachedModels(state.selectedProvider),
): Partial<ProviderStore> {
  if (!cached?.length) return { selectedModel: selectSelectedModel(state) };
  const preferred = selectSelectedModel(state) || state.selectedModel;
  return { models: cached, selectedModel: resolveModelId(cached, preferred) };
}

let providerRequestSeq = 0;
let providerReadyPromise: Promise<void> | null = null;

async function syncProviderConnection(
  providerId: string,
  options: { startServer?: boolean },
): Promise<{ available: boolean; message?: string }> {
  const adapter = getProviderAdapter(providerId);
  if (!adapter) return { available: false, message: "Unknown provider." };

  if (options.startServer && adapter.startServer) {
    const result = await adapter.startServer();
    return { available: result.success, message: result.message };
  }

  if (adapter.reconnect) {
    const result = await adapter.reconnect();
    return { available: result.success, message: result.message };
  }

  const available = await adapter.isAvailable();
  return {
    available,
    message: available ? undefined : `${adapter.name} is not available.`,
  };
}

function applyFetchedModels(
  get: () => ProviderStore,
  set: (partial: Partial<ProviderStore>) => void,
  providerId: string,
  models: ModelInfo[],
  currentModelId: string,
): string {
  const preferred = currentModelId || preferredModelForProvider(get(), providerId);
  const selectedModel = resolveModelId(models, preferred);
  persistModelChoice(set, get, providerId, selectedModel);
  saveCachedModels(providerId, models);
  return selectedModel;
}

async function fetchProviderModels(
  get: () => ProviderStore,
  set: (partial: Partial<ProviderStore>) => void,
  providerId: string,
  currentModelId: string,
): Promise<void> {
  const requestId = ++providerRequestSeq;
  const preferred = preferredModelForProvider(get(), providerId);

  set({
    selectedProvider: providerId,
    selectedModel: preferred || currentModelId,
    connectionPhase: "idle",
    connectionError: null,
  });

  const { available } = await syncProviderConnection(providerId, {});
  const adapter = getProviderAdapter(providerId);
  if (requestId !== providerRequestSeq || get().selectedProvider !== providerId) {
    return;
  }

  set({
    providers: get().providers.map((provider) =>
      provider.id === providerId
        ? { ...provider, status: available ? "connected" : "disconnected" }
        : provider,
    ),
  });

  if (!available || !adapter) return;

  const models = await adapter.fetchModels();
  if (requestId !== providerRequestSeq || get().selectedProvider !== providerId) {
    return;
  }
  const selectedModel = applyFetchedModels(get, set, providerId, models, get().selectedModel);
  set({ models, selectedModel });
}

function applyProviderConnectionResult(
  set: (fn: (state: ProviderStore) => Partial<ProviderStore>) => void,
  id: string,
  available: boolean,
  errorMessage: string,
) {
  set((state) => ({
    providers: state.providers.map((provider) =>
      provider.id === id
        ? { ...provider, status: available ? "connected" : "disconnected" }
        : provider,
    ),
    connectionPhase: available ? "idle" : "error",
    connectionError: available ? null : errorMessage,
    ...(id === state.selectedProvider && !available
      ? { models: [], selectedModel: preferredModelForProvider(state, id) }
      : {}),
  }));
}

async function loadProviderModelsIfSelected(
  id: string,
  requestId: number,
  get: () => ProviderStore,
  set: (partial: Partial<ProviderStore>) => void,
) {
  if (requestId !== providerRequestSeq || id !== get().selectedProvider) return;
  const adapter = getProviderAdapter(id);
  if (!adapter) return;
  const models = await adapter.fetchModels();
  if (requestId !== providerRequestSeq || id !== get().selectedProvider) return;
  if (id === get().selectedProvider) {
    const selectedModel = applyFetchedModels(get, set, id, models, get().selectedModel);
    set({ models, selectedModel });
  }
}

export const useProviderStore = create<ProviderStore>()(
  persist(
    (set, get) => ({
      selectedProvider: DEFAULT_PROVIDER,
      selectedModelByProvider: {},
      providers: getInitialProviders(),
      models: [],
      selectedModel: "",
      connectionPhase: "idle",
      connectionError: null,
      cloudProviders: defaultCloudProviders(),

      initializeProvider: () => {
        const patch = applyCachedModels(get());
        if (patch.models) set(patch);
      },

      ensureProviderReady: async (refresh = false) => {
        const providerId = get().selectedProvider;
        const cached = loadCachedModels(providerId);
        if (!isProviderAllowedForConnectivity(providerId)) return;
        if (cached?.length && !refresh) {
          set(applyCachedModels(get(), cached));
          return;
        }

        if (providerReadyPromise) {
          await providerReadyPromise;
          return;
        }

        providerReadyPromise = fetchProviderModels(get, set, providerId, get().selectedModel).finally(
          () => {
            providerReadyPromise = null;
          },
        );
        await providerReadyPromise;
      },

      connectProvidersOnStartup: async () => {
        const selectedId = get().selectedProvider;
        const others = get().providers.filter((provider) =>
          provider.id !== selectedId && isProviderAllowedForConnectivity(provider.id),
        );
        await Promise.allSettled(others.map(async (provider) => {
          const { available } = await syncProviderConnection(provider.id, {});
          set((state) => ({
            providers: state.providers.map((item) => item.id === provider.id
              ? { ...item, status: available ? "connected" : "disconnected" }
              : item),
          }));
        }));
      },

      selectProvider: async (providerId) => {
        if (!isProviderAllowedForConnectivity(providerId)) {
          return;
        }

        providerRequestSeq += 1;
        const cached = loadCachedModels(providerId);
        const preferred = preferredModelForProvider(get(), providerId);
        set({
          selectedProvider: providerId,
          selectedModel: preferred,
          models: cached ?? [],
          connectionPhase: "idle",
          connectionError: null,
        });
        providerReadyPromise = fetchProviderModels(get, set, providerId, preferred).finally(() => {
          providerReadyPromise = null;
        });
        await providerReadyPromise;
      },

      reconnectProvider: async (providerId) => {
        const requestId = ++providerRequestSeq;
        const id = providerId ?? get().selectedProvider;
        const adapter = getProviderAdapter(id);
        if (!adapter) return;

        set({ connectionPhase: "connecting", connectionError: null });

        const { available, message } = await syncProviderConnection(id, {});
        if (requestId !== providerRequestSeq) return;

        applyProviderConnectionResult(
          set,
          id,
          available,
          message ?? `${adapter.name} could not be reached.`,
        );
        if (!available) return;

        await loadProviderModelsIfSelected(id, requestId, get, set);
      },

      startProviderServer: async (providerId) => {
        const requestId = ++providerRequestSeq;
        const id = providerId ?? get().selectedProvider;
        const adapter = getProviderAdapter(id);
        if (!adapter) return;

        if (!adapter.startServer) {
          await get().reconnectProvider(id);
          return;
        }

        set({ connectionPhase: "connecting", connectionError: null });

        const { available, message } = await syncProviderConnection(id, { startServer: true });
        if (requestId !== providerRequestSeq) return;

        applyProviderConnectionResult(
          set,
          id,
          available,
          message ?? `Could not start ${adapter.name}.`,
        );
        if (!available) return;

        await loadProviderModelsIfSelected(id, requestId, get, set);
      },

      setSelectedModel: (modelId) => {
        persistModelChoice(set, get, get().selectedProvider, modelId);
      },

      upsertCloudProvider: (config) => {
        const cloudProviders = [
          ...get().cloudProviders.filter((provider) => provider.id !== config.id),
          config,
        ];
        configureCloudProviderAdapters(cloudProviders);
        const existingStatus = new Map(get().providers.map((provider) => [provider.id, provider.status]));
        set({
          cloudProviders,
          providers: getInitialProviders().map((provider) => ({
            ...provider,
            status: existingStatus.get(provider.id) ?? "disconnected",
          })),
        });
      },

      removeCloudProvider: (providerId) => {
        const cloudProviders = get().cloudProviders.filter((provider) => provider.id !== providerId);
        configureCloudProviderAdapters(cloudProviders);
        const selectedProvider = get().selectedProvider === providerId ? DEFAULT_PROVIDER : get().selectedProvider;
        // getInitialProviders() always reports "disconnected"; keep the live
        // statuses of every provider that survives the removal.
        const statuses = new Map(get().providers.map((provider) => [provider.id, provider.status]));
        set({
          cloudProviders,
          selectedProvider,
          selectedModel: selectedProvider === DEFAULT_PROVIDER
            ? selectSelectedModel({
              selectedProvider: DEFAULT_PROVIDER,
              selectedModelByProvider: get().selectedModelByProvider,
            })
            : get().selectedModel,
          providers: getInitialProviders().map((provider) => ({
            ...provider,
            status: statuses.get(provider.id) ?? provider.status,
          })),
          models: selectedProvider === DEFAULT_PROVIDER ? loadCachedModels(DEFAULT_PROVIDER) ?? [] : get().models,
        });
      },
    }),
    {
      name: PROVIDER_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        selectedProvider: state.selectedProvider,
        selectedModelByProvider: state.selectedModelByProvider,
        cloudProviders: state.cloudProviders,
      }),
      merge: (persisted, current) => {
        const saved = persisted as Partial<ProviderStore>;
        const cloudProviders = saved.cloudProviders?.length
          ? mergeCloudProviderPresets(saved.cloudProviders)
          : current.cloudProviders;
        configureCloudProviderAdapters(cloudProviders);
        return {
          ...current,
          ...saved,
          cloudProviders,
          providers: getInitialProviders(),
          models: current.models,
          selectedModel:
            saved.selectedModelByProvider?.[saved.selectedProvider ?? DEFAULT_PROVIDER] ?? current.selectedModel,
        };
      },
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        Object.assign(state, applyCachedModels(state));
      },
    },
  ),
);
