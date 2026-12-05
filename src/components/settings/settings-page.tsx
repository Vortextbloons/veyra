import { useState } from "react";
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

type SettingsTab = "app" | "models" | "chat" | "tools" | "privacy";

const TABS: { id: SettingsTab; label: string; blurb: string; icon: LucideIcon }[] = [
  { id: "app", label: "App", blurb: "Interface scale and updates", icon: Settings },
  { id: "models", label: "Models", blurb: "Connections and advanced model settings", icon: Cpu },
  { id: "chat", label: "Chat defaults", blurb: "Instructions and new-chat behavior", icon: MessageCircle },
  { id: "tools", label: "Tools & access", blurb: "Built-in tools, web search, and connected tools", icon: Wrench },
  { id: "privacy", label: "Privacy & data", blurb: "Connectivity, memory, and saved facts", icon: Shield },
];

export function SettingsPage({
  section = "main",
  onClose,
}: {
  section?: SettingsSection;
  onClose?: () => void;
}) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(
    section === "tools" ? "tools" : section === "chat" ? "chat" : "app",
  );
  const openSettings = useSettingsStore((s) => s.openSettings);

  return (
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
              {TABS.map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-current={selected ? "page" : undefined}
                    aria-label={tab.label}
                    title={tab.blurb}
                    onClick={() => setActiveTab(tab.id)}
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
          <div className="w-full px-8 pb-16 pt-7 max-[900px]:px-5">
            {section === "skills" ? (
              <SkillsLibrarySettings />
            ) : (
              <>
                {activeTab === "app" && <AppSettings />}
                {activeTab === "models" && <ModelsSettings />}
                {activeTab === "chat" && <ChatSettings />}
                {activeTab === "tools" && <ToolsAndAccessSettings />}
                {activeTab === "privacy" && <PrivacyDataSettings />}
              </>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

export default SettingsPage;
