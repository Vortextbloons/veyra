import type { StateCreator } from "zustand";
import { useProviderStore } from "@/stores/provider-store";
import type { ReasoningLevel } from "@/lib/reasoning-capabilities";

export type ModelSettings = {
  temperature?: number;
  contextLength?: number;
  maxTokens?: number;
  topP?: number;
  repetitionPenalty?: number;
  stopSequences?: string[];
  reservedOutputTokens?: number;
  systemPrompt?: string;
};

export type ResolvedModelSettings = {
  temperature: number;
  contextLength: number;
  maxTokens: number;
  topP: number;
  repetitionPenalty: number;
  stopSequences: string[];
  reservedOutputTokens: number;
  systemPrompt: string;
};

export type ModelSliceState = {
  favoriteModels: string[];
  defaultTemperature: number;
  defaultContextLength: number;
  defaultMaxTokens: number;
  defaultTopP: number;
  defaultRepetitionPenalty: number;
  defaultStopSequences: string[];
  defaultReservedOutputTokens: number;
  defaultSystemPrompt: string;
  /** Send `defaultSystemPrompt` as the only system prompt, replacing Veyra's defaults. */
  systemPromptReplacesDefault: boolean;
  modelOverrides: Record<string, ModelSettings>;
  reasoningEnabled: boolean;
  /** Global fallback effort used when a model has no explicit choice. */
  reasoningLevel: ReasoningLevel;
  /** Per provider/model/endpoint reasoning level (see reasoningModelKey). */
  reasoningLevelByModel: Record<string, ReasoningLevel>;
  backgroundJobsEnabled: boolean;
  backgroundProviderId: string;
  backgroundModelId: string;
};

export type ModelSliceActions = {
  toggleFavoriteModel: (modelId: string) => void;
  setDefaultTemperature: (n: number) => void;
  setDefaultContextLength: (n: number) => void;
  setDefaultMaxTokens: (n: number) => void;
  setDefaultTopP: (n: number) => void;
  setDefaultRepetitionPenalty: (n: number) => void;
  setDefaultStopSequences: (s: string[]) => void;
  setDefaultReservedOutputTokens: (n: number) => void;
  setDefaultSystemPrompt: (s: string) => void;
  setSystemPromptReplacesDefault: (enabled: boolean) => void;
  setModelOverride: (modelId: string, settings: ModelSettings) => void;
  clearModelOverride: (modelId: string) => void;
  getModelSettings: (modelId: string) => ResolvedModelSettings;
  setModelReasoningLevel: (key: string, level: ReasoningLevel) => void;
  setBackgroundJobsEnabled: (enabled: boolean) => void;
  setBackgroundProviderId: (providerId: string) => void;
  setBackgroundModelId: (modelId: string) => void;
};

export const DEFAULT_MODEL_STATE: ModelSliceState = {
  favoriteModels: [],
  defaultTemperature: 0.7,
  defaultContextLength: 0,
  defaultMaxTokens: 32768,
  defaultTopP: 1.0,
  defaultRepetitionPenalty: 1.0,
  defaultStopSequences: [],
  defaultReservedOutputTokens: 8192,
  defaultSystemPrompt: "",
  systemPromptReplacesDefault: false,
  modelOverrides: {},
  reasoningEnabled: true,
  reasoningLevel: "medium",
  reasoningLevelByModel: {},
  backgroundJobsEnabled: true,
  backgroundProviderId: "",
  backgroundModelId: "",
};

export type ModelSlice = ModelSliceState & ModelSliceActions;

export const createModelSlice: StateCreator<ModelSlice, [], [], ModelSlice> = (set, get) => ({
  ...DEFAULT_MODEL_STATE,
  toggleFavoriteModel: (modelId: string) => {
    const current = get().favoriteModels;
    const next = current.includes(modelId)
      ? current.filter((id) => id !== modelId)
      : [...current, modelId];
    set({ favoriteModels: next });
  },
  setDefaultTemperature: (defaultTemperature) => set({ defaultTemperature }),
  setDefaultContextLength: (defaultContextLength) => set({ defaultContextLength }),
  setDefaultMaxTokens: (defaultMaxTokens) => set({ defaultMaxTokens }),
  setDefaultTopP: (defaultTopP) => set({ defaultTopP }),
  setDefaultRepetitionPenalty: (defaultRepetitionPenalty) => set({ defaultRepetitionPenalty }),
  setDefaultStopSequences: (defaultStopSequences) => set({ defaultStopSequences }),
  setDefaultReservedOutputTokens: (defaultReservedOutputTokens) =>
    set({ defaultReservedOutputTokens }),
  setDefaultSystemPrompt: (defaultSystemPrompt) => set({ defaultSystemPrompt }),
  setSystemPromptReplacesDefault: (systemPromptReplacesDefault) =>
    set({ systemPromptReplacesDefault }),
  setModelOverride: (modelId: string, settings: ModelSettings) => {
    const current = get().modelOverrides;
    set({ modelOverrides: { ...current, [modelId]: settings } });
  },
  clearModelOverride: (modelId: string) => {
    const current = get().modelOverrides;
    const next = { ...current };
    delete next[modelId];
    set({ modelOverrides: next });
  },
  getModelSettings: (modelId: string): ResolvedModelSettings => {
    const state = get();
    const override = state.modelOverrides[modelId];
    return {
      temperature: override?.temperature ?? state.defaultTemperature,
      contextLength: override?.contextLength ?? (state.defaultContextLength || useProviderStore.getState().models.find((model) => model.id === modelId)?.contextWindow || 8192),
      maxTokens: override?.maxTokens ?? state.defaultMaxTokens,
      topP: override?.topP ?? state.defaultTopP,
      repetitionPenalty: override?.repetitionPenalty ?? state.defaultRepetitionPenalty,
      stopSequences: override?.stopSequences ?? state.defaultStopSequences,
      reservedOutputTokens:
        override?.reservedOutputTokens ?? state.defaultReservedOutputTokens,
      systemPrompt: override?.systemPrompt ?? state.defaultSystemPrompt,
    };
  },
  setModelReasoningLevel: (key, level) => set((state) => ({
    reasoningLevelByModel: { ...state.reasoningLevelByModel, [key]: level },
  })),
  setBackgroundJobsEnabled: (backgroundJobsEnabled) => set({ backgroundJobsEnabled }),
  setBackgroundProviderId: (backgroundProviderId) => set({ backgroundProviderId, backgroundModelId: "" }),
  setBackgroundModelId: (backgroundModelId) => set({ backgroundModelId }),
});
