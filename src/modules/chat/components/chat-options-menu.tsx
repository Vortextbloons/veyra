import { useState, type ReactNode } from "react";
import { Globe, Terminal, X } from "lucide-react";
import { DialogSurface } from "@/components/dialog-surface";
import { Toggle } from "@/components/toggle";
import { SettingRow } from "@/components/settings/settings-ui";
import { ChatExtensionsSettings } from "@/modules/extensions/components/chat-extensions-settings";
import { usePermissionStore } from "@/modules/permissions/permission-store";
import { useSettingsStore } from "@/stores/settings-store";
import { TOGGLEABLE_NATIVE_TOOLS } from "@/modules/permissions/permission-policy";

/** Copy for the built-in tools a chat can switch on and off. */
const CHAT_TOOL_LABEL: Record<string, string> = {
  bash: "Bash commands",
};

const CHAT_OPTION_PAGES = [
  { id: "tools", label: "Tools" },
  { id: "extensions", label: "MCP & skills" },
] as const;

const CHAT_TOOL_DESCRIPTION: Record<string, string> = {
  bash: "Run shell commands in this project",
};

export type ChatOptionsMenuProps = {
  open: boolean;
  onClose: () => void;
  /** Chat whose per-chat switches this menu edits; null before a chat exists. */
  sessionId?: string | null;
  streaming?: boolean;
  webSearchEnabled?: boolean;
  onWebSearchChange?: (on: boolean) => void;
  webSearchDisabled?: boolean;
  webSearchDisabledReason?: string;
};

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <p className="px-2 pb-1 pt-2 text-[10.5px] font-medium text-[var(--color-text-dim)]">
      {children}
    </p>
  );
}

export function ChatOptionsMenu({
  open,
  onClose,
  sessionId = null,
  streaming = false,
  webSearchEnabled = false,
  onWebSearchChange,
  webSearchDisabled = false,
  webSearchDisabledReason,
}: ChatOptionsMenuProps) {
  const globallyDisabledTools = useSettingsStore((s) => s.disabledNativeToolIds);
  const openGlobalSettings = useSettingsStore((s) => s.openSettings);
  // Subscribing to the maps keeps an open menu in sync with the composer control.
  const chatDisabledTools = usePermissionStore((s) => s.chatDisabledNativeTools);
  const setChatNativeToolEnabled = usePermissionStore((s) => s.setChatNativeToolEnabled);
  const webSearchOn = webSearchEnabled && !webSearchDisabled;
  const [page, setPage] = useState<(typeof CHAT_OPTION_PAGES)[number]["id"]>("tools");

  return (
    <DialogSurface
      open={open}
      onClose={onClose}
      ariaLabel="This chat"
      panelClassName="flex max-h-[80vh] w-[380px] max-w-[90vw] flex-col overflow-hidden rounded-xl border border-[var(--color-border-strong)] bg-[var(--color-panel)] shadow-2xl"
    >
      <header className="flex items-start justify-between border-b border-white/10 px-4 py-3">
        <div className="min-w-0">
          <h3 className="text-[13px] font-semibold text-white">This chat</h3>
          <p className="mt-0.5 text-[10.5px] text-[var(--color-text-dim)]">
            Only changes for this conversation
          </p>
        </div>
        <button
          type="button"
          aria-label="Close chat settings"
          onClick={onClose}
          className="grid size-6 shrink-0 place-items-center rounded-md text-[var(--color-text-dim)] hover:bg-white/5 hover:text-white"
        >
          <X className="size-4" />
        </button>
      </header>

      <nav aria-label="Conversation settings" className="flex gap-1 border-b border-white/10 px-3 pt-1">
        {CHAT_OPTION_PAGES.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-current={page === id ? "page" : undefined}
            onClick={() => setPage(id)}
            className="min-h-9 border-b-2 border-transparent px-3 text-xs font-medium text-[var(--color-text-dim)] hover:text-white focus-visible:outline-2 focus-visible:outline-[var(--color-focus)] aria-[current=page]:border-[var(--color-accent)] aria-[current=page]:text-white"
          >
            {label}
          </button>
        ))}
      </nav>

      <div className="min-h-0 flex-1 overflow-y-auto p-2 scrollbar-thin">
        <section hidden={page !== "tools"} aria-label="Tools">
          {streaming && (
            <p className="px-2 py-1 text-[11px] text-[var(--color-text-dim)]">
              Turning Bash off blocks further calls. Changes to tools apply to the next message.
            </p>
          )}

          <button
            type="button"
            onClick={() => {
              openGlobalSettings("chat");
              onClose();
            }}
            className="px-2 pb-1 pt-1 text-left text-[10px] leading-relaxed text-[var(--color-focus)] hover:underline"
          >
            Answers with choices, previews, and new-chat defaults: open Chat defaults
          </button>

          {onWebSearchChange && (
            <>
              <SectionLabel>Search</SectionLabel>
              <SettingRow
                icon={<Globe className="size-4" />}
                label="Web search"
                description="Search the web when needed"
                iconClassName={webSearchOn ? "text-emerald-300" : undefined}
                title={webSearchDisabled ? webSearchDisabledReason : undefined}
                compact
              >
                <Toggle on={webSearchOn} onChange={onWebSearchChange} ariaLabel="Web search" disabled={webSearchDisabled} size="sm" />
              </SettingRow>
            </>
          )}

          <SectionLabel>Tools</SectionLabel>
          {TOGGLEABLE_NATIVE_TOOLS.map((toolId) => {
            const globallyOff = globallyDisabledTools.includes(toolId);
            // Read from the subscribed maps so toggling one surface updates the other.
            const chatOff = Boolean(sessionId && (chatDisabledTools[sessionId] ?? []).includes(toolId));
            const on = !globallyOff && !chatOff;
            return (
              <SettingRow
                key={toolId}
                icon={<Terminal className="size-4" />}
                label={CHAT_TOOL_LABEL[toolId] ?? toolId}
                description={globallyOff
                  ? "Off for every chat in Settings → Tools & access"
                  : CHAT_TOOL_DESCRIPTION[toolId] ?? ""}
                iconClassName={on ? "text-emerald-300" : undefined}
                compact
              >
                <Toggle
                  on={on}
                  onChange={(next) => {
                    if (sessionId) setChatNativeToolEnabled(sessionId, toolId, next);
                  }}
                  ariaLabel={CHAT_TOOL_LABEL[toolId] ?? toolId}
                  disabled={!sessionId || globallyOff}
                  size="sm"
                />
              </SettingRow>
            );
          })}
          <button
            type="button"
            onClick={() => {
              openGlobalSettings("tools");
              onClose();
            }}
            className="px-2 pb-1 pt-1 text-left text-[10px] leading-relaxed text-[var(--color-focus)] hover:underline"
          >
            Other tools and approval rules: open Settings → Tools & access
          </button>
        </section>
        {page === "extensions" && (
          <section aria-label="MCP and skills">
            <SectionLabel>Skills</SectionLabel>
            <ChatExtensionsSettings />
          </section>
        )}
      </div>
    </DialogSurface>
  );
}
