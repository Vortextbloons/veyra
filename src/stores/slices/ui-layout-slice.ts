import type { StateCreator } from "zustand";

export type SettingsSection = "main" | "skills" | "mcp" | "tools" | "chat";

export type UiLayoutSliceState = {
  activeNav: string;
  recentChatsCollapsed: boolean;
  /** Transient deep link into a settings view; never persisted. */
  settingsSection: SettingsSection;
};

export type UiLayoutSliceActions = {
  setActiveNav: (id: string) => void;
  setRecentChatsCollapsed: (collapsed: boolean) => void;
  openSettings: (section?: SettingsSection) => void;
  closeSettings: () => void;
};

export const DEFAULT_UI_LAYOUT_STATE: UiLayoutSliceState = {
  activeNav: "chat",
  recentChatsCollapsed: false,
  settingsSection: "main",
};

export type UiLayoutSlice = UiLayoutSliceState & UiLayoutSliceActions;

export const createUiLayoutSlice: StateCreator<UiLayoutSlice, [], [], UiLayoutSlice> = (set) => ({
  ...DEFAULT_UI_LAYOUT_STATE,
  setActiveNav: (activeNav) => set({ activeNav }),
  setRecentChatsCollapsed: (recentChatsCollapsed) => set({ recentChatsCollapsed }),
  openSettings: (settingsSection = "main") => set({ activeNav: "settings", settingsSection }),
  closeSettings: () => set({ activeNav: "chat", settingsSection: "main" }),
});
