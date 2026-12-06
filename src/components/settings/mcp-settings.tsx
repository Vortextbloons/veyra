import { Toggle } from "@/components/toggle";
import { McpServerSettings } from "@/modules/extensions/components/mcp-server-settings";
import { useExtensionsStore } from "@/modules/extensions/extensions-store";
import { MCP_PROTECTED_CAPABILITY_ID } from "@/modules/permissions/permission-policy";
import { useSettingsStore } from "@/stores/settings-store";
import {
  SettingRow,
  SettingsCard,
  SettingsCheckbox,
  SettingsPanel,
  SettingsRows,
  SettingsSectionPane,
} from "./settings-ui";

const TRANSPORT_FLAGS = [
  ["stdio", "Local MCP servers", "Veyra starts these servers on this machine."],
  ["streamableHttp", "Remote MCP servers", "Veyra connects to these servers over HTTP."],
] as const;

export function McpSettings({ active }: { active: boolean }) {
  const grants = useExtensionsStore((state) => state.grants);
  const featureFlags = useExtensionsStore((state) => state.featureFlags);
  const setFeatureFlag = useExtensionsStore((state) => state.setFeatureFlag);
  const askFirst = useSettingsStore((state) => state.protectedToolIds.includes(MCP_PROTECTED_CAPABILITY_ID));
  const activeGrants = grants.filter((grant) => !grant.revokedAt && grant.decision === "allow").length;

  const setAskFirst = (enabled: boolean) => {
    const { protectedToolIds, setProtectedToolIds } = useSettingsStore.getState();
    const otherIds = protectedToolIds.filter((id) => id !== MCP_PROTECTED_CAPABILITY_ID);
    setProtectedToolIds(enabled ? [...otherIds, MCP_PROTECTED_CAPABILITY_ID] : otherIds);
  };

  return (
    <SettingsSectionPane id="mcp" idPrefix="skills" active={active}>
      <McpServerSettings />
      <SettingsPanel
        title="MCP access"
        description="Choose which servers a chat can use. Inspect a server to approve individual capabilities."
        actions={
          <span className="rounded-full border border-[var(--color-border)] px-3 py-1 text-[12px] text-[var(--color-text-dim)]">
            {activeGrants} active {activeGrants === 1 ? "approval" : "approvals"}
          </span>
        }
      >
        <SettingsCard>
          <SettingsRows>
            <SettingRow label="MCP tools" description="Allow chats to call approved tools from connected MCP servers.">
              <div className="flex flex-wrap items-center justify-end gap-x-5 gap-y-2 text-[12px] text-[var(--color-text-dim)]">
                <div className="flex items-center gap-2">
                  <span>Available</span>
                  <Toggle ariaLabel="Allow MCP tools" on={featureFlags.mcp} onChange={(on) => setFeatureFlag("mcp", on)} />
                </div>
                <div className="flex items-center gap-2">
                  <span>Ask first</span>
                  <SettingsCheckbox label="Ask first: MCP tools" checked={askFirst} disabled={!featureFlags.mcp} onChange={setAskFirst} />
                </div>
              </div>
            </SettingRow>
            {TRANSPORT_FLAGS.map(([flag, label, description]) => (
              <SettingRow key={flag} label={label} description={description}>
                <SettingsCheckbox label={label} checked={featureFlags[flag]} onChange={(on) => setFeatureFlag(flag, on)} />
              </SettingRow>
            ))}
          </SettingsRows>
        </SettingsCard>
      </SettingsPanel>
    </SettingsSectionPane>
  );
}
