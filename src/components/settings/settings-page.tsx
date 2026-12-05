/* eslint-disable react-refresh/only-export-components */
import { useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Cpu,
  Globe2,
  MessageCircle,
  Settings,
  Shield,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { useSettingsStore } from "@/stores/settings-store";
import type { SettingsSection } from "@/stores/slices/ui-layout-slice";
import { AppSettings } from "./general-settings";
import { PrivacyDataSettings } from "./privacy-connectivity-settings";
import { ChatSettings } from "./chat-settings";
import { ModelsSettings } from "./models-settings";
import { ToolsAndAccessSettings } from "./tools-settings";
import { SkillsLibrarySettings } from "./skills-library-settings";
import {
  SettingsSectionTabs,
  type SettingsSectionItem,
} from "./settings-ui";
import { SettingsActionsContext } from "./settings-actions-context";

type SettingsTab = "app" | "models" | "chat" | "tools" | "privacy";
type PageId = SettingsTab | "skills";

type PageMeta = {
  label: string;
  blurb: string;
  icon: LucideIcon;
  sections: SettingsSectionItem[];
};

/** Page name in the top bar, with the sections available inside that page. */
export const PAGES: Record<PageId, PageMeta> = {
  app: {
    label: "App",
    blurb: "Interface scale and application updates",
    icon: Settings,
    sections: [
      { id: "appearance", label: "Appearance" },
      { id: "updates", label: "Updates" },
    ],
  },
  models: {
    label: "Models",
    blurb: "Connections and advanced model settings",
    icon: Cpu,
    sections: [
      { id: "local", label: "Local connection" },
      { id: "cloud", label: "Cloud providers" },
      { id: "advanced", label: "Advanced" },
    ],
  },
  chat: {
    label: "Chat defaults",
    blurb: "Instructions and new-chat behavior",
    icon: MessageCircle,
    sections: [
      { id: "instructions", label: "Instructions" },
      { id: "new-chats", label: "New chats" },
    ],
  },
  tools: {
    label: "Tools & access",
    blurb: "Built-in tools, web search, and connected tools",
    icon: Wrench,
    sections: [
      { id: "tools", label: "Tools" },
      { id: "mode", label: "Default mode" },
      { id: "web-search", label: "Web search" },
      { id: "connected", label: "Connected tools" },
      { id: "decisions", label: "Recent decisions" },
    ],
  },
  privacy: {
    label: "Privacy & data",
    blurb: "Connectivity, memory, and saved facts",
    icon: Shield,
    sections: [
      { id: "connectivity", label: "Connectivity" },
      { id: "modes", label: "Modes" },
      { id: "memory", label: "Memory" },
      { id: "data", label: "Where data lives" },
    ],
  },
  skills: {
    label: "Manage skills",
    blurb: "Reusable instructions you can apply to a message or pin to a chat",
    icon: Settings,
    sections: [
      { id: "library", label: "Library" },
      { id: "access", label: "Access" },
    ],
  },
};

const TABS: SettingsTab[] = ["app", "models", "chat", "tools", "privacy"];

/** Which tab a deep link opens on, including the standalone skills page. */
const INITIAL_TAB_BY_SECTION: Record<SettingsSection, SettingsTab> = {
  main: "app",
  skills: "app",
  tools: "tools",
  chat: "chat",
};

export function SettingsPage({
  section = "main",
  onClose,
}: {
  section?: SettingsSection;
  onClose?: () => void;
}) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(INITIAL_TAB_BY_SECTION[section]);
  // Keep the last section chosen on each page so switching pages and back does
  // not drop the user at the top of a long page.
  const [activeSections, setActiveSections] = useState<Record<string, string>>({});
  const [pageActions, setPageActions] = useState<ReactNode>(null);
  const openSettings = useSettingsStore((s) => s.openSettings);

  const pageId: PageId = section === "skills" ? "skills" : activeTab;
  const page = PAGES[pageId];
  const activeSection = activeSections[pageId] ?? page.sections[0].id;

  return (
    <SettingsActionsContext.Provider value={setPageActions}>
    <main className="flex h-full min-w-0 flex-1 flex-col bg-[var(--color-bg)]">
      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="Settings sections"
          className="flex w-[228px] shrink-0 flex-col border-r border-[var(--color-border)] px-3 py-5 max-[900px]:w-[68px]"
        >
          <div className="mb-4 flex items-center justify-between gap-2 px-2 max-[900px]:flex-col max-[900px]:items-center max-[900px]:px-0">
            <p className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-white max-[900px]:justify-center">
              <Globe2 className="hidden size-4 text-[var(--color-text-dim)] max-[900px]:block" />
              <span className="max-[900px]:hidden">Settings</span>
            </p>
            {onClose && (
              <button
                type="button"
                aria-label="Close settings"
                title="Close settings"
                onClick={onClose}
                className="grid size-8 shrink-0 place-items-center rounded-lg text-[var(--color-text-dim)] transition-colors hover:bg-white/[0.06] hover:text-white"
              >
                <X className="size-4" />
              </button>
            )}
          </div>
          {section === "skills" ? (
            <button
              type="button"
              onClick={() => openSettings("main")}
              className="flex min-h-10 w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-[13.5px] text-[var(--color-text-dim)] transition-colors hover:bg-white/[0.04] hover:text-white max-[900px]:justify-center max-[900px]:px-2"
            >
              <ArrowLeft className="size-[17px] shrink-0" />
              <span className="min-w-0 flex-1 truncate max-[900px]:hidden">All settings</span>
            </button>
          ) : (
            <div className="space-y-1">
              {TABS.map((tabId) => {
                const tab = PAGES[tabId];
                const selected = activeTab === tabId;
                return (
                  <button
                    key={tabId}
                    type="button"
                    aria-current={selected ? "page" : undefined}
                    aria-label={tab.label}
                    title={tab.blurb}
                    onClick={() => setActiveTab(tabId)}
                    className={`flex min-h-10 w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-[13.5px] transition-colors max-[900px]:justify-center max-[900px]:px-2 ${
                      selected
                        ? "bg-[var(--color-accent-soft)] font-medium text-white"
                        : "text-[var(--color-text-dim)] hover:bg-white/[0.04] hover:text-white"
                    }`}
                  >
                    <tab.icon
                      className={`size-[17px] shrink-0 ${
                        selected ? "text-[var(--color-accent)]" : "text-[var(--color-text-dim)]"
                      }`}
                    />
                    <span className="min-w-0 flex-1 truncate max-[900px]:hidden">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          )}
          <p className="mt-auto hidden px-2.5 text-[11.5px] leading-relaxed text-[var(--color-text-dim)]/70 max-[900px]:hidden">
            Changes save automatically.
          </p>
        </nav>

        <div className="settings-content min-w-0 flex-1 overflow-y-auto">
          <div className="settings-topbar sticky top-0 z-10 border-b border-[var(--color-border)] bg-[var(--color-bg)]/95 px-8 pt-7 backdrop-blur max-[900px]:px-5">
            <div className="flex min-w-0 flex-wrap items-end justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-[21px] font-semibold tracking-tight text-white">{page.label}</h1>
                <p className="mt-1 max-w-[70ch] text-[13px] leading-relaxed text-[var(--color-text-dim)]">
                  {page.blurb}
                </p>
              </div>
              {pageActions && <div className="flex shrink-0 items-center gap-2">{pageActions}</div>}
            </div>
            <SettingsSectionTabs
              sections={page.sections}
              activeId={activeSection}
              idPrefix={pageId}
              label={`${page.label} sections`}
              onSelect={(id) => setActiveSections((current) => ({ ...current, [pageId]: id }))}
            />
          </div>
          <div className="w-full px-8 pb-16 pt-6 max-[900px]:px-5">
            {pageId === "skills" ? (
              <SkillsLibrarySettings activeSection={activeSection} />
            ) : (
              <>
                {activeTab === "app" && <AppSettings activeSection={activeSection} />}
                {activeTab === "models" && <ModelsSettings activeSection={activeSection} />}
                {activeTab === "chat" && <ChatSettings activeSection={activeSection} />}
                {activeTab === "tools" && <ToolsAndAccessSettings activeSection={activeSection} />}
                {activeTab === "privacy" && <PrivacyDataSettings activeSection={activeSection} />}
              </>
            )}
          </div>
        </div>
      </div>
    </main>
    </SettingsActionsContext.Provider>
  );
}

export default SettingsPage;
