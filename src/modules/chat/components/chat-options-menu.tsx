import type { ReactNode } from "react";
import { Globe, Terminal, X } from "lucide-react";
import { DialogSurface } from "@/components/dialog-surface";
import { ChatExtensionsSettings } from "@/modules/extensions/components/chat-extensions-settings";
import { usePermissionStore } from "@/modules/permissions/permission-store";
import { useSettingsStore } from "@/stores/settings-store";
import { TOGGLEABLE_NATIVE_TOOLS } from "@/modules/permissions/permission-policy";

/** Copy for the built-in tools a chat can switch on and off. */
const CHAT_TOOL_LABEL: Record<string, string> = {
  bash: "Bash commands",
};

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

function SettingSwitch({ active, muted = false }: { active: boolean; muted?: boolean }) {
  const on = active && !muted;
  return (
    <span
      aria-hidden
      className={`h-4 w-7 shrink-0 rounded-full p-0.5 transition-colors ${
        on ? "bg-[var(--color-accent)]" : "bg-white/10"
      }`}
    >
      <span
        className={`block size-3 rounded-full bg-white shadow-sm transition-transform ${
          on ? "translate-x-3" : ""
        }`}
      />
    </span>
  );
}

function SettingRow({
  icon,
  label,
  description,
  active,
  onToggle,
  iconActiveClass = "text-sky-300",
  disabled = false,
  disabledReason,
  title,
}: {
  icon: ReactNode;
  label: string;
  description: string;
  active: boolean;
  onToggle: (on: boolean) => void;
  iconActiveClass?: string;
  disabled?: boolean;
  disabledReason?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={active}
      aria-disabled={disabled}
      disabled={disabled}
      title={disabled ? disabledReason : title}
      onClick={() => {
        if (!disabled) onToggle(!active);
      }}
      className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors ${
        disabled ? "cursor-not-allowed opacity-45" : "hover:bg-white/[0.05]"
      }`}
    >
      <span
        className={`shrink-0 transition-colors ${
          active && !disabled ? iconActiveClass : "text-[var(--color-text-dim)]"
        }`}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[12px] font-medium text-white">{label}</span>
        <span className="block truncate text-[10.5px] text-[var(--color-text-dim)]">
          {description}
        </span>
      </span>
      <SettingSwitch active={active} muted={disabled} />
    </button>
  );
}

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

      <div className="min-h-0 flex-1 overflow-y-auto p-2 scrollbar-thin">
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
              active={webSearchOn}
              onToggle={onWebSearchChange}
              iconActiveClass="text-emerald-300"
              disabled={webSearchDisabled}
              disabledReason={webSearchDisabledReason}
            />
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
              active={on}
              onToggle={(next) => {
                if (sessionId) setChatNativeToolEnabled(sessionId, toolId, next);
              }}
              iconActiveClass="text-emerald-300"
              disabled={!sessionId || globallyOff}
              disabledReason="Turned off in Settings → Tools & access"
            />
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

        <SectionLabel>Skills</SectionLabel>
        <ChatExtensionsSettings />
      </div>
    </DialogSurface>
  );
}
