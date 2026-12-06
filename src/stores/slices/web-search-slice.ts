import type { StateCreator } from "zustand";

export type WebSearchSpeedPreset = "normal" | "fast" | "first-page";

export type WebSearchSliceState = {
  defaultWebSearchEnabled: boolean;
  webSearchMaxResults: number;
  webSearchContextTokenLimit: number;
  webSearchFetchEnabled: boolean;
  webSearchFetchCount: number;
  webSearchPerPageTimeoutSecs: number;
  webSearchFetchMaxCharsPerSource: number;
  webSearchSpeedPreset: WebSearchSpeedPreset;
  advancedSearchBundleEnabled: boolean;
  bundleArxivSearch: boolean;
  bundleWikipediaSearch: boolean;
};

export type WebSearchSliceActions = {
  setDefaultWebSearchEnabled: (enabled: boolean) => void;
  setWebSearchMaxResults: (n: number) => void;
  setWebSearchContextTokenLimit: (n: number) => void;
  setWebSearchFetchEnabled: (enabled: boolean) => void;
  setWebSearchFetchCount: (n: number) => void;
  setWebSearchPerPageTimeoutSecs: (secs: number) => void;
  setWebSearchFetchMaxCharsPerSource: (n: number) => void;
  setWebSearchSpeedPreset: (preset: WebSearchSpeedPreset) => void;
  setAdvancedSearchBundleEnabled: (enabled: boolean) => void;
  setBundleArxivSearch: (enabled: boolean) => void;
  setBundleWikipediaSearch: (enabled: boolean) => void;
};

export const DEFAULT_WEB_SEARCH_STATE: WebSearchSliceState = {
  defaultWebSearchEnabled: false,
  webSearchMaxResults: 8,
  webSearchContextTokenLimit: 4000,
  webSearchFetchEnabled: true,
  webSearchFetchCount: 5,
  webSearchPerPageTimeoutSecs: 8,
  webSearchFetchMaxCharsPerSource: 8000,
  webSearchSpeedPreset: "normal",
  advancedSearchBundleEnabled: true,
  bundleArxivSearch: true,
  bundleWikipediaSearch: true,
};

export type WebSearchSlice = WebSearchSliceState & WebSearchSliceActions;

export const createWebSearchSlice: StateCreator<WebSearchSlice, [], [], WebSearchSlice> = (set) => ({
  ...DEFAULT_WEB_SEARCH_STATE,
  setDefaultWebSearchEnabled: (defaultWebSearchEnabled) => set({ defaultWebSearchEnabled }),
  setWebSearchMaxResults: (webSearchMaxResults) => set({ webSearchMaxResults }),
  setWebSearchContextTokenLimit: (webSearchContextTokenLimit) =>
    set({ webSearchContextTokenLimit }),
  setWebSearchFetchEnabled: (webSearchFetchEnabled) => set({ webSearchFetchEnabled }),
  setWebSearchFetchCount: (webSearchFetchCount) => set({ webSearchFetchCount }),
  setWebSearchPerPageTimeoutSecs: (webSearchPerPageTimeoutSecs) =>
    set({ webSearchPerPageTimeoutSecs }),
  setWebSearchFetchMaxCharsPerSource: (webSearchFetchMaxCharsPerSource) =>
    set({ webSearchFetchMaxCharsPerSource }),
  setWebSearchSpeedPreset: (webSearchSpeedPreset) => set({ webSearchSpeedPreset }),
  setAdvancedSearchBundleEnabled: (advancedSearchBundleEnabled) =>
    set({ advancedSearchBundleEnabled }),
  setBundleArxivSearch: (bundleArxivSearch) => set({ bundleArxivSearch }),
  setBundleWikipediaSearch: (bundleWikipediaSearch) => set({ bundleWikipediaSearch }),
});
