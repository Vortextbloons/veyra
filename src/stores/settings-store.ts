import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

import { createUiLayoutSlice, DEFAULT_UI_LAYOUT_STATE } from "./slices/ui-layout-slice";
import { createModelSlice, DEFAULT_MODEL_STATE } from "./slices/model-slice";
import { createWebSearchSlice, DEFAULT_WEB_SEARCH_STATE } from "./slices/web-search-slice";
import { createConnectivitySlice, DEFAULT_CONNECTIVITY_STATE } from "./slices/connectivity-slice";
import { createChatSlice, DEFAULT_CHAT_STATE } from "./slices/chat-slice";
import { createUpdateSlice, DEFAULT_UPDATE_STATE } from "./slices/update-slice";
import { createPermissionsSlice, DEFAULT_PERMISSIONS_STATE, isPermissionMode } from "./slices/permissions-slice";

export type { ModelSettings, ResolvedModelSettings } from "./slices/model-slice";
export type { PermissionMode } from "./slices/permissions-slice";

const SETTINGS_STORAGE_KEY = "veyra.settings.v1";

// ── Combined types ──────────────────────────────────────────────────────────
// These mirror the old flat types so existing consumers don't need to change.

type SettingsStoreState = UiLayoutSliceState
  & ModelSliceState
  & WebSearchSliceState
  & ConnectivitySliceState
  & ChatSliceState
  & PermissionsSliceState
  & UpdateSliceState;

type SettingsStore = SettingsStoreState
  & UiLayoutSliceActions
  & ModelSliceActions
  & WebSearchSliceActions
  & ConnectivitySliceActions
  & ChatSliceActions
  & PermissionsSliceActions
  & UpdateSliceActions;

// Re-import state types for the combined type above.
import type { UiLayoutSliceState, UiLayoutSliceActions } from "./slices/ui-layout-slice";
import type { ModelSliceState, ModelSliceActions } from "./slices/model-slice";
import type { WebSearchSliceState, WebSearchSliceActions } from "./slices/web-search-slice";
import type { ConnectivitySliceState, ConnectivitySliceActions } from "./slices/connectivity-slice";
import type { ChatSliceState, ChatSliceActions } from "./slices/chat-slice";
import type { PermissionsSliceState, PermissionsSliceActions } from "./slices/permissions-slice";
import type { UpdateSliceState, UpdateSliceActions } from "./slices/update-slice";

// ── Defaults (for merge) ────────────────────────────────────────────────────

const DEFAULT_STATE: SettingsStoreState = {
  ...DEFAULT_UI_LAYOUT_STATE,
  ...DEFAULT_MODEL_STATE,
  ...DEFAULT_WEB_SEARCH_STATE,
  ...DEFAULT_CONNECTIVITY_STATE,
  ...DEFAULT_CHAT_STATE,
  ...DEFAULT_PERMISSIONS_STATE,
  ...DEFAULT_UPDATE_STATE,
};

// ── Partialize ──────────────────────────────────────────────────────────────

/**
 * Persist every state field without maintaining an allowlist. The only two
 * transient fields are navigation: they are forced here (and again in `merge`)
 * so a settings overlay or deep link never survives a restart. Action
 * functions in `rest` are dropped by the JSON storage serializer.
 */
function partializeSettings(state: SettingsStore): SettingsStore {
  const { activeNav: _activeNav, settingsSection: _settingsSection, ...rest } = state;
  return { activeNav: "chat", settingsSection: "main", ...rest };
}

// ── Hydration ───────────────────────────────────────────────────────────────

let settingsHydrated = false;

export async function ensureSettingsHydrated(): Promise<void> {
  if (settingsHydrated) return;
  await useSettingsStore.persist.rehydrate();
  settingsHydrated = true;
}

// ── Store ───────────────────────────────────────────────────────────────────

export const useSettingsStore = create<SettingsStore>()(
  persist(
    (...a) => ({
      ...createUiLayoutSlice(...a),
      ...createModelSlice(...a),
      ...createWebSearchSlice(...a),
      ...createConnectivitySlice(...a),
      ...createChatSlice(...a),
      ...createPermissionsSlice(...a),
      ...createUpdateSlice(...a),
    }),
    {
      name: SETTINGS_STORAGE_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => partializeSettings(state),
      merge: (persisted, current) => {
        const parsed = persisted as Partial<SettingsStoreState> & { webSearchEnabled?: boolean };
        const migrated: Partial<SettingsStoreState> = { ...parsed };
        // Upgrade former defaults while preserving custom values and model overrides.
        if (parsed.defaultMaxTokens === 0) migrated.defaultMaxTokens = 32768;
        if (parsed.defaultReservedOutputTokens === 1024) migrated.defaultReservedOutputTokens = 8192;
        if (parsed.defaultContextLength === 8192) migrated.defaultContextLength = 0;
        // Neutralize any previously persisted nav (including "settings") so the
        // app always lands on chat after a restart. Deep links are transient too.
        migrated.activeNav = "chat";
        migrated.settingsSection = "main";
        if (
          parsed.webSearchEnabled !== undefined &&
          parsed.defaultWebSearchEnabled === undefined
        ) {
          migrated.defaultWebSearchEnabled = parsed.webSearchEnabled;
        }
        if (parsed.reasoningLevel === undefined) {
          migrated.reasoningLevel = parsed.reasoningEnabled === false ? "off" : "medium";
        }
        if (parsed.reasoningLevelByModel === undefined) {
          migrated.reasoningLevelByModel = {};
        }
        // The search reader clamps these internally; keep the saved values in
        // the same range so the sliders show what actually runs.
        if (parsed.webSearchFetchCount !== undefined) {
          migrated.webSearchFetchCount = Math.min(3, Math.max(1, parsed.webSearchFetchCount));
        }
        if (parsed.webSearchPerPageTimeoutSecs !== undefined) {
          migrated.webSearchPerPageTimeoutSecs = Math.min(4, Math.max(2, parsed.webSearchPerPageTimeoutSecs));
        }
        // A persisted mode outside the supported set must never widen access.
        if (parsed.permissionMode !== undefined && !isPermissionMode(parsed.permissionMode)) {
          migrated.permissionMode = DEFAULT_PERMISSIONS_STATE.permissionMode;
        }
        if (parsed.protectedToolIds !== undefined) {
          migrated.protectedToolIds = Array.isArray(parsed.protectedToolIds)
            ? [...new Set(parsed.protectedToolIds.filter((id): id is string => typeof id === "string" && Boolean(id)))]
            : DEFAULT_PERMISSIONS_STATE.protectedToolIds;
        }
        if (parsed.disabledNativeToolIds !== undefined) {
          migrated.disabledNativeToolIds = Array.isArray(parsed.disabledNativeToolIds)
            ? [...new Set(parsed.disabledNativeToolIds.filter((id): id is string => typeof id === "string" && Boolean(id)))]
            : DEFAULT_PERMISSIONS_STATE.disabledNativeToolIds;
        }
        return { ...current, ...DEFAULT_STATE, ...migrated };
      },
    },
  ),
);
