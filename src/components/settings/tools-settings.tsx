import { useEffect, useMemo, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Toggle } from "@/components/toggle";
import { getProviderAdapter } from "@/lib/providers";
import { useProviderStore } from "@/stores/provider-store";
import { useSettingsStore } from "@/stores/settings-store";
import { usePermissionStore } from "@/modules/permissions/permission-store";
import { useExtensionsStore } from "@/modules/extensions/extensions-store";
import { McpServerSettings } from "@/modules/extensions/components/mcp-server-settings";
import {
  MCP_PROTECTED_CAPABILITY_ID,
  PROJECT_FILE_TOOLS,
  permissionModeDescription,
  permissionModeLabel,
} from "@/modules/permissions/permission-policy";
import type { PermissionMode } from "@/stores/slices/permissions-slice";
import { WebSearchSettings } from "./web-search-settings";
import {
  SettingRow,
  SettingsCallout,
  SettingsCard,
  SettingsCheckbox,
  SettingsHeader,
  SettingsPanel,
  SettingsRows,
  SettingsSectionPane,
  settingsButtonClass,
  settingsInputClass,
} from "./settings-ui";

const MODE_ORDER: PermissionMode[] = ["ask", "auto", "full"];

const TRANSPORT_FLAGS = [
  ["stdio", "Local MCP servers", "Servers Veyra starts as a child process on this machine."],
  ["streamableHttp", "Remote MCP servers", "Servers reached over HTTP from a remote host."],
] as const;

function ToolGroupRow({
  label,
  description,
  switchLabel,
  available,
  onAvailabilityChange,
  approvalIds,
  protectedToolIds,
  onApprovalChange,
}: {
  label: string;
  description: string;
  switchLabel: string;
  available: boolean;
  onAvailabilityChange: (on: boolean) => void;
  approvalIds?: readonly string[];
  protectedToolIds: string[];
  onApprovalChange: (ids: readonly string[], on: boolean) => void;
}) {
  const approved = approvalIds !== undefined && approvalIds.length > 0
    && approvalIds.every((id) => protectedToolIds.includes(id));
  return (
    <SettingRow label={label} description={description} className="py-3.5">
      <div className="flex flex-wrap items-center justify-end gap-x-5 gap-y-2">
        <div className="flex items-center gap-2 text-[12px] text-[var(--color-text-dim)]">
          <span>Available</span>
          <Toggle ariaLabel={switchLabel} on={available} onChange={onAvailabilityChange} />
        </div>
        {approvalIds?.length ? (
          <div className="flex items-center gap-2 text-[12px] text-[var(--color-text-dim)]">
            <span>Ask first</span>
            <SettingsCheckbox
              label={`Ask first: ${label}`}
              checked={approved}
              disabled={!available}
              onChange={(on) => onApprovalChange(approvalIds, on)}
            />
          </div>
        ) : (
          <span className="text-[11.5px] text-[var(--color-text-dim)]">No approval needed</span>
        )}
      </div>
    </SettingRow>
  );
}

/** Availability and approval for tool groups, plus connected tools and access rules. */
export function ToolsAndAccessSettings({ activeSection = "tools" }: { activeSection?: string }) {
  const permissionMode = useSettingsStore((state) => state.permissionMode);
  const setPermissionMode = useSettingsStore((state) => state.setPermissionMode);
  const protectedToolIds = useSettingsStore((state) => state.protectedToolIds);
  const setProtectedToolIds = useSettingsStore((state) => state.setProtectedToolIds);
  const disabledNativeToolIds = useSettingsStore((state) => state.disabledNativeToolIds);
  const setNativeToolEnabled = useSettingsStore((state) => state.setNativeToolEnabled);
  const setNativeToolsEnabled = useSettingsStore((state) => state.setNativeToolsEnabled);
  const codeExecutionEnabled = useSettingsStore((state) => state.codeExecutionEnabled);
  const setCodeExecutionEnabled = useSettingsStore((state) => state.setCodeExecutionEnabled);
  const defaultWebSearchEnabled = useSettingsStore((state) => state.defaultWebSearchEnabled);
  const setDefaultWebSearchEnabled = useSettingsStore((state) => state.setDefaultWebSearchEnabled);
  const artifactsEnabled = useSettingsStore((state) => state.artifactsEnabled);
  const setArtifactsEnabled = useSettingsStore((state) => state.setArtifactsEnabled);
  const interactiveAnswersEnabled = useSettingsStore((state) => state.interactiveAnswersEnabled);
  const setInteractiveAnswersEnabled = useSettingsStore((state) => state.setInteractiveAnswersEnabled);

  const history = usePermissionStore((state) => state.history);
  const clearHistory = usePermissionStore((state) => state.clearHistory);
  const lastDecisions = useMemo(() => history.slice(0, 8), [history]);

  const grants = useExtensionsStore((state) => state.grants);
  const featureFlags = useExtensionsStore((state) => state.featureFlags);
  const setFeatureFlag = useExtensionsStore((state) => state.setFeatureFlag);
  const activeGrants = grants.filter((grant) => !grant.revokedAt && grant.decision === "allow").length;

  const filesAvailable = PROJECT_FILE_TOOLS.every((id) => !disabledNativeToolIds.includes(id));
  const bashAvailable = !disabledNativeToolIds.includes("bash");

  const setApproval = (ids: readonly string[], on: boolean) => {
    const next = on
      ? [...new Set([...protectedToolIds, ...ids])]
      : protectedToolIds.filter((id) => !ids.includes(id));
    setProtectedToolIds(next);
  };

  return (
    <div className="space-y-8">
      <SettingsHeader
        description="Turn whole tool groups on or off, choose which ones ask first, and connect external servers."
        actions={
          <span className="rounded-full border border-[var(--color-border)] px-3 py-1 text-[12px] text-[var(--color-text-dim)]">
            {activeGrants} active {activeGrants === 1 ? "approval" : "approvals"}
          </span>
        }
      />

      <SettingsSectionPane id="tools" idPrefix="tools" active={activeSection === "tools"}>
      <SettingsPanel
        title="Tools"
        description="One switch controls a whole group. “Ask first” puts that group behind the permission gate. Off wins everywhere, including per-chat switches."
      >
        <SettingsCard>
          <SettingsRows>
            <ToolGroupRow
              label="Web search"
              description="Search current web results when the model needs information it does not have."
              switchLabel="Allow web search"
              available={defaultWebSearchEnabled}
              onAvailabilityChange={setDefaultWebSearchEnabled}
              approvalIds={["web_search"]}
              protectedToolIds={protectedToolIds}
              onApprovalChange={setApproval}
            />
            <ToolGroupRow
              label="Project files"
              description="Read, edit, write, search, and list files inside an attached project."
              switchLabel="Allow project file tools"
              available={filesAvailable}
              onAvailabilityChange={(on) => setNativeToolsEnabled(PROJECT_FILE_TOOLS, on)}
              approvalIds={PROJECT_FILE_TOOLS}
              protectedToolIds={protectedToolIds}
              onApprovalChange={setApproval}
            />
            <ToolGroupRow
              label="Bash commands"
              description="Run shell commands inside an attached project."
              switchLabel="Allow Bash in project chats"
              available={bashAvailable}
              onAvailabilityChange={(on) => setNativeToolEnabled("bash", on)}
              approvalIds={["bash"]}
              protectedToolIds={protectedToolIds}
              onApprovalChange={setApproval}
            />
            <ToolGroupRow
              label="Code execution"
              description="Run JavaScript in an isolated sandbox to calculate results and transform supplied text or file contents. File changes use the project file tools and their permissions."
              switchLabel="Allow code execution"
              available={codeExecutionEnabled}
              onAvailabilityChange={setCodeExecutionEnabled}
              approvalIds={["code_execution"]}
              protectedToolIds={protectedToolIds}
              onApprovalChange={setApproval}
            />
            <ToolGroupRow
              label="Create files and previews"
              description="Deliver self-contained pages, documents, and code as downloadable artifacts."
              switchLabel="Allow creating files and previews"
              available={artifactsEnabled}
              onAvailabilityChange={setArtifactsEnabled}
              approvalIds={["create_artifact"]}
              protectedToolIds={protectedToolIds}
              onApprovalChange={setApproval}
            />
            <ToolGroupRow
              label="Ask with choices"
              description="Ask multiple-choice questions inside chat when a decision would change the outcome."
              switchLabel="Allow asking with choices"
              available={interactiveAnswersEnabled}
              onAvailabilityChange={setInteractiveAnswersEnabled}
              protectedToolIds={protectedToolIds}
              onApprovalChange={setApproval}
            />
            <ToolGroupRow
              label="MCP tools"
              description="Tools exposed by connected MCP servers. Each server's own approvals are managed under Connected tools."
              switchLabel="Allow MCP tools"
              available={featureFlags.mcp}
              onAvailabilityChange={(on) => setFeatureFlag("mcp", on)}
              approvalIds={[MCP_PROTECTED_CAPABILITY_ID]}
              protectedToolIds={protectedToolIds}
              onApprovalChange={setApproval}
            />
          </SettingsRows>
        </SettingsCard>
        {!filesAvailable && (
          <div className="mt-3">
            <SettingsCallout tone="warning" title="Project files are off everywhere">
              The assistant cannot read or change project files in any chat. Re-enable the group above to
              restore file access.
            </SettingsCallout>
          </div>
        )}
        {!bashAvailable && (
          <div className="mt-3">
            <SettingsCallout tone="warning" title="Bash is off everywhere">
              The assistant will not offer shell commands in any chat. Re-enable the group above to let it
              run commands in a project.
            </SettingsCallout>
          </div>
        )}
      </SettingsPanel>
      </SettingsSectionPane>

      <SettingsSectionPane id="mode" idPrefix="tools" active={activeSection === "mode"}>
      <SettingsPanel
        title="Default mode"
        description="Applies to new chats. Each chat can switch modes next to its composer."
      >
        <SettingsCard>
          <SettingsRows>
            {MODE_ORDER.map((mode) => {
              const selected = mode === permissionMode;
              return (
                <SettingRow key={mode} label={permissionModeLabel(mode)} description={permissionModeDescription(mode)}>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-[var(--color-text-dim)]">
                    <input
                      type="radio"
                      name="default-permission-mode"
                      value={mode}
                      checked={selected}
                      onChange={() => setPermissionMode(mode)}
                      className="size-3.5 accent-[var(--color-accent)]"
                    />
                    <span>{selected ? "Selected" : "Use"}</span>
                  </label>
                </SettingRow>
              );
            })}
          </SettingsRows>
        </SettingsCard>
        {permissionMode === "full" && (
          <div className="mt-3">
            <SettingsCallout tone="warning" title="Full access runs protected tools immediately">
              Disabled tools and MCP capability approvals still apply, so this does not grant a capability
              you turned off. Approval requests already waiting in a chat are cleared when you switch it to
              Full access.
            </SettingsCallout>
          </div>
        )}
        {permissionMode === "auto" && <AutoReviewerSettings />}
      </SettingsPanel>
      </SettingsSectionPane>

      <SettingsSectionPane id="web-search" idPrefix="tools" active={activeSection === "web-search"}>
        <WebSearchSettings />
      </SettingsSectionPane>

      <SettingsSectionPane id="connected" idPrefix="tools" active={activeSection === "connected"}>
      <SettingsPanel
        title="Connected tools"
        description="MCP servers add tools a chat can call. Inspect a server to manage its approvals and read its diagnostics."
      >
        <SettingsCard>
          <div className="border-b border-[var(--color-border)] px-5 py-3">
            <p className="text-[13px] font-medium text-white">Server transports</p>
            <p className="mt-0.5 text-[12px] leading-relaxed text-[var(--color-text-dim)]">
              Turning a transport off removes it from new chat tool snapshots immediately.
            </p>
          </div>
          <SettingsRows>
            {TRANSPORT_FLAGS.map(([flag, label, description]) => (
              <SettingRow key={flag} label={label} description={description} className="py-3.5">
                <SettingsCheckbox
                  label={label}
                  checked={featureFlags[flag]}
                  onChange={(next) => setFeatureFlag(flag, next)}
                />
              </SettingRow>
            ))}
          </SettingsRows>
        </SettingsCard>
        <div className="mt-4">
          <McpServerSettings />
        </div>
        <div className="mt-3">
          <SettingsCallout tone="info">
            MCP servers connect through the local host service. Tools from a server only reach a chat
            after you approve that capability.
          </SettingsCallout>
        </div>
      </SettingsPanel>
      </SettingsSectionPane>

      <SettingsSectionPane id="decisions" idPrefix="tools" active={activeSection === "decisions"}>
      <SettingsPanel
        title="Recent decisions"
        description="A local record of what was allowed or denied. Command text and tool arguments are never stored here."
        actions={history.length > 0 ? (
          <button type="button" className={settingsButtonClass} onClick={clearHistory}>Clear</button>
        ) : undefined}
      >
        <SettingsCard>
          {lastDecisions.length === 0 ? (
            <p className="px-5 py-6 text-center text-[12px] text-[var(--color-text-dim)]">
              No decisions yet. Protected calls appear here after a chat asks for one.
            </p>
          ) : (
            <SettingsRows>
              {lastDecisions.map((decision) => (
                <div key={decision.id} className="flex items-start gap-3 px-5 py-3">
                  <ShieldCheck
                    aria-hidden
                    className={`mt-0.5 size-3.5 shrink-0 ${
                      decision.outcome === "allow" ? "text-emerald-300" : "text-rose-300"
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-[12.5px] text-white">
                      {decision.outcome === "allow" ? "Allowed" : "Denied"} {" "}
                      <span className="font-mono text-[11.5px] text-[var(--color-text-dim)]">{decision.toolName}</span>
                      {" · "}
                      <span className="text-[11.5px] text-[var(--color-text-dim)]">{decision.source}</span>
                    </p>
                    {decision.reason && (
                      <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-[var(--color-text-dim)]">
                        {decision.reason}
                      </p>
                    )}
                    <p className="mt-0.5 font-mono text-[10px] text-[var(--color-text-dim)]/70">
                      {new Date(decision.at).toLocaleString()}
                    </p>
                  </div>
                </div>
              ))}
            </SettingsRows>
          )}
        </SettingsCard>
      </SettingsPanel>
      </SettingsSectionPane>
    </div>
  );
}

/** Shown only when Auto is selected, so the reviewer setup appears where it matters. */
function AutoReviewerSettings() {
  const autoReviewProviderId = useSettingsStore((state) => state.autoReviewProviderId);
  const autoReviewModelId = useSettingsStore((state) => state.autoReviewModelId);
  const setAutoReviewReviewer = useSettingsStore((state) => state.setAutoReviewReviewer);
  const providers = useProviderStore((state) => state.providers);
  const selectedProvider = useProviderStore((state) => state.selectedProvider);
  const selectedModel = useProviderStore((state) => state.selectedModel);
  const models = useProviderStore((state) => state.models);

  const [loadedReviewer, setLoadedReviewer] = useState<{
    providerId: string;
    models: string[];
    error: string | null;
  }>({ providerId: "", models: [], error: null });

  const reviewerProviderReady = Boolean(autoReviewProviderId) && Boolean(getProviderAdapter(autoReviewProviderId));
  const useChatModels = reviewerProviderReady
    && useProviderStore.getState().selectedProvider === autoReviewProviderId;

  useEffect(() => {
    if (!reviewerProviderReady || useChatModels) return;
    const adapter = getProviderAdapter(autoReviewProviderId);
    if (!adapter) return;
    let cancelled = false;
    adapter.fetchModels()
      .then((fetched) => {
        if (cancelled) return;
        setLoadedReviewer({ providerId: autoReviewProviderId, models: fetched.map((model) => model.id), error: null });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadedReviewer({
          providerId: autoReviewProviderId,
          models: [],
          error: error instanceof Error ? error.message : "Could not list models for this provider.",
        });
      });
    return () => { cancelled = true; };
  }, [autoReviewProviderId, reviewerProviderReady, useChatModels]);

  const reviewerModels = useChatModels
    ? models.map((model) => model.id)
    : loadedReviewer.providerId === autoReviewProviderId
      ? loadedReviewer.models
      : [];
  const reviewerError = !autoReviewProviderId
    ? null
    : !reviewerProviderReady
      ? "This provider is no longer configured."
      : useChatModels
        ? null
        : loadedReviewer.providerId === autoReviewProviderId
          ? loadedReviewer.error
          : null;
  const loadingModels = reviewerProviderReady && !useChatModels
    && loadedReviewer.providerId !== autoReviewProviderId;
  const reviewerReady = Boolean(autoReviewProviderId && autoReviewModelId);

  return (
    <div className="mt-4 space-y-3">
      <SettingsPanel
        title="Auto reviewer"
        description="Auto asks a separate model to allow or deny each protected call. The reviewer gets only the tool name, its exact arguments, and the working directory."
      >
        <SettingsCard>
          <SettingsRows>
            <SettingRow label="Reviewer provider" description="Uses Veyra's existing provider configuration." stack>
              <select
                aria-label="Reviewer provider"
                value={autoReviewProviderId}
                onChange={(event) => setAutoReviewReviewer(event.target.value, "")}
                className={settingsInputClass}
              >
                <option value="">Not configured — Auto asks you instead</option>
                {providers.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.name}
                    {provider.status === "connected" ? "" : " (disconnected)"}
                  </option>
                ))}
              </select>
            </SettingRow>
            <SettingRow label="Reviewer model" description="A small, reliable model is usually enough for single calls." stack>
              {reviewerModels.length > 0 ? (
                <select
                  aria-label="Reviewer model"
                  value={autoReviewModelId}
                  onChange={(event) => setAutoReviewReviewer(autoReviewProviderId, event.target.value)}
                  className={settingsInputClass}
                >
                  <option value="">Choose a model</option>
                  {reviewerModels.map((model) => (
                    <option key={model} value={model}>{model}</option>
                  ))}
                </select>
              ) : (
                <input
                  aria-label="Reviewer model"
                  value={autoReviewModelId}
                  placeholder={loadingModels ? "Loading models…" : "Model id"}
                  onChange={(event) => setAutoReviewReviewer(autoReviewProviderId, event.target.value)}
                  className={settingsInputClass}
                />
              )}
            </SettingRow>
          </SettingsRows>
        </SettingsCard>

        {reviewerError && (
          <SettingsCallout tone="warning" title="Reviewer models unavailable">{reviewerError}</SettingsCallout>
        )}

        {!reviewerReady && (
          <SettingsCallout tone="warning" title="Auto has no reviewer yet">
            Until a reviewer is chosen, every Auto call waits for your decision. It never runs unreviewed.
          </SettingsCallout>
        )}

        <div className="mt-3 rounded-lg border border-[var(--color-border)] bg-white/[0.02] px-4 py-3">
          <p className="text-[12px] font-medium text-white">What the reviewer sees</p>
          <p className="mt-1 text-[11.5px] leading-relaxed text-[var(--color-text-dim)]">
            A fixed review policy, the tool name, the exact arguments or command, and the execution
            metadata (working directory, and the shell for Bash). It never receives conversation history,
            your messages, the assistant's reasoning, earlier tool output, project files, Skills, or memory.
            It has no tools and cannot execute anything, and its output must be a structured decision with
            one short reason. Command text is treated as untrusted data.
          </p>
          {selectedProvider && autoReviewProviderId === selectedProvider && (
            <p className="mt-2 text-[11px] text-[var(--color-text-dim)]/80">
              The reviewer is a separate request from your chat. Using {getProviderAdapter(selectedProvider)?.name ?? selectedProvider} here means
              the command details leave this machine exactly as they would from the chat itself.
            </p>
          )}
          {autoReviewProviderId && autoReviewProviderId !== "lm-studio" && (
            <p className="mt-2 text-[11px] leading-relaxed text-amber-200/85">
              Command text and arguments are sent to {getProviderAdapter(autoReviewProviderId)?.name ?? autoReviewProviderId} for this decision.
              Choose LM Studio to keep the review on this machine.
            </p>
          )}
          {!autoReviewProviderId && selectedModel && (
            <button
              type="button"
              className={`mt-2 ${settingsButtonClass}`}
              onClick={() => setAutoReviewReviewer(selectedProvider, selectedModel)}
            >
              Use the chat's current provider and model
            </button>
          )}
        </div>
      </SettingsPanel>
    </div>
  );
}
