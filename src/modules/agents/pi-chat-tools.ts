import { runJavaScript } from "@/lib/code-execution/runner";
import type { ProviderToolCall } from "@/lib/providers/types";
import { buildProviderTools, buildUseSkillTool, USE_SKILL_TOOL_NAME, WEB_OPEN_TOOL_NAME, WEB_SEARCH_TOOL_NAME } from "@/lib/tool-registry";
import { runSearch, openSearchSource, canOpenSearchSource, buildSearchContextBlock, resolveSearchContextTokenLimit } from "@/modules/web-search/orchestrator/SearchOrchestrator";
import { useConnectivityStore } from "@/stores/connectivity-store";
import { useExtensionsStore, findCapabilityGrant } from "@/modules/extensions/extensions-store";
import { buildMcpProviderTools, invokeMcpTool, mcpCapabilityId, resolveMcpTool } from "@/modules/extensions/mcp-tool-adapter";
import { normalizeArtifact } from "@/modules/chat/artifact";
import { HTML_PREVIEW_TOOL_NAME, normalizeHtmlPreview } from "@/modules/chat/html-preview";
import { SEARCH_INTENTS, type SearchIntent } from "@/modules/web-search/types";
import type { AgentEvent } from "./agent-types";
import { askPiQuestion } from "./pi-questions";
import { useSettingsStore } from "@/stores/settings-store";
import { useSkillsStore } from "@/modules/extensions/skills-store";
import type { SkillInvocation, SkillRecord } from "@/modules/extensions/extension-types";
import { buildSkillPromptBlock, isModelInvocable, modelInvocableSkills } from "@/modules/extensions/skill-runtime";
import { usePermissionStore } from "@/modules/permissions/permission-store";
import { PERMISSION_REQUEST_TITLE } from "./permission-request";

const VALID_SEARCH_INTENTS = new Set<string>(SEARCH_INTENTS);

/**
 * Answer a native-tool permission question from Pi.
 *
 * Pi is blocked inside `tool_call` until this returns, so every path produces
 * a JSON decision. Anything unparsable is a denial: the safe direction when the
 * host cannot describe what is being asked.
 */
async function respondToPermissionRequest(
  request: Record<string, unknown>,
  context: { sessionId: string; cwd?: string; signal: AbortSignal },
): Promise<string> {
  let payload: { id?: unknown; name?: unknown; arguments?: unknown; cwd?: unknown } = {};
  try {
    payload = JSON.parse(String(request.placeholder ?? "{}")) as typeof payload;
  } catch {
    return JSON.stringify({ outcome: "deny", reason: "Veyra could not read the command details." });
  }
  const toolName = typeof payload.name === "string" ? payload.name : "";
  const toolCallId = typeof payload.id === "string" ? payload.id : "";
  const args = payload.arguments && typeof payload.arguments === "object" && !Array.isArray(payload.arguments)
    ? payload.arguments as Record<string, unknown>
    : null;
  if (!toolName || !toolCallId || !args) {
    return JSON.stringify({ outcome: "deny", reason: "Veyra could not read the command details." });
  }
  if (context.signal.aborted) {
    return JSON.stringify({ outcome: "deny", reason: "The request was cancelled." });
  }

  const decision = await usePermissionStore.getState().authorize(
    {
      sessionId: context.sessionId,
      toolCallId,
      toolName,
      args,
      cwd: typeof payload.cwd === "string" && payload.cwd ? payload.cwd : context.cwd ?? "",
      bridge: "native",
    },
    context.signal,
  );
  return decision.outcome === "allow"
    ? JSON.stringify({ outcome: "allow" })
    : JSON.stringify({ outcome: "deny", reason: decision.reason });
}

/**
 * Gate a Veyra-bridged tool. Returns the text the model should see when the
 * call was denied, or undefined when execution may continue.
 */
async function authorizeHostTool(input: {
  sessionId: string;
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  cwd: string;
  signal: AbortSignal;
}): Promise<string | undefined> {
  const decision = await usePermissionStore.getState().authorize(
    {
      sessionId: input.sessionId,
      toolCallId: input.toolCallId,
      toolName: input.toolName,
      args: input.args,
      cwd: input.cwd,
      bridge: "host",
    },
    input.signal,
  );
  if (decision.outcome === "allow") return undefined;
  // A denial is normal tool feedback: the assistant can explain it and continue.
  return `Tool failed: ${decision.reason}`;
}

/**
 * Skills the model may load on its own for this request.
 *
 * Two things must hold: Skills are enabled, and the Skill is model-invocable
 * under the current default and any per-Skill override. A Skill that fails the
 * model check is still usable by the user from the composer.
 */
export function loadableSkills(_projectId?: string): SkillRecord[] {
  const state = useSkillsStore.getState();
  if (!state.skillsEnabled) return [];
  return modelInvocableSkills(state.skills, state.modelInvocationDefault).sort((a, b) =>
    a.slug < b.slug ? -1 : Number(a.slug > b.slug),
  );
}

export function createPiChatTools(options: {
  sessionId: string;
  scopeId: string;
  projectId?: string;
  webSearchEnabled: boolean;
  signal: AbortSignal;
  onOutput: (event: AgentEvent) => void;
  /** Working directory Pi reported for this run; the gate binds approvals to it. */
  cwd?: string;
  /** Called when the model loads a Skill, so the request can record it. */
  onSkillUsed?: (invocation: SkillInvocation) => void;
}) {
  const { sessionId, scopeId, projectId, signal, onOutput } = options;
  // Captured once per request: the model sees the catalogue it can actually load.
  const skills = loadableSkills(projectId);
  const skillsBySlug = new Map(skills.map((skill) => [skill.slug, skill]));
  const useSkillTool = buildUseSkillTool(skills);
  let snapshot: {
    extensions: ReturnType<typeof useExtensionsStore.getState>;
    settings: ReturnType<typeof useSettingsStore.getState>;
    webSearchEnabled: boolean;
    webOpenEnabled: boolean;
    tools: ReturnType<typeof buildProviderTools>;
  } | undefined;
  const toolsNow = () => {
    const extensions = useExtensionsStore.getState();
    const settings = useSettingsStore.getState();
    const webSearchEnabled = options.webSearchEnabled && useConnectivityStore.getState().effectiveConnectivity === "online";
    const webOpenEnabled = webSearchEnabled && canOpenSearchSource(projectId);
    if (snapshot?.extensions === extensions && snapshot.settings === settings && snapshot.webSearchEnabled === webSearchEnabled && snapshot.webOpenEnabled === webOpenEnabled) {
      return snapshot.tools;
    }
    const servers = extensions.mcpServers.filter((server) => !server.projectIds.length || Boolean(projectId && server.projectIds.includes(projectId)));
    const tools = [...buildProviderTools({ webSearchEnabled, webOpenEnabled, codeExecutionEnabled: settings.codeExecutionEnabled, enhancedMode: true, interactiveAnswersEnabled: settings.interactiveAnswersEnabled, artifactsEnabled: settings.artifactsEnabled }).filter((tool) => tool.function.name !== "scratchpad_write"),
      ...(useSkillTool ? [useSkillTool] : []),
      ...buildMcpProviderTools(servers, projectId, extensions.featureFlags, extensions.chatDisabledMcpServerIds[scopeId], extensions.chatEnabledMcpServerIds[scopeId])];
    snapshot = { extensions, settings, webSearchEnabled, webOpenEnabled, tools };
    return tools;
  };
  // The catalogue advertised to the model is fixed for this request, but
  // enablement is re-checked per call so live toggles apply immediately.
  // Discovery order can vary when MCP servers refresh. Keep the schema prefix
  // in the same order whenever the available capabilities are unchanged.
  const tools = toolsNow().sort((a, b) => {
    const left = a.function.name;
    const right = b.function.name;
    return left < right ? -1 : Number(left > right);
  });
  const advertisedNames = new Set(tools.map((tool) => tool.function.name));
  const requireEnabled = (name: string) => {
    if (!advertisedNames.has(name) || !toolsNow().some((tool) => tool.function.name === name)) {
      throw new Error("This tool is no longer enabled.");
    }
  };
  return { tools, async handle(request: Record<string, unknown>): Promise<string | undefined> {
    if (signal.aborted) return undefined;

    // A native Pi tool reached the permission boundary. Pi blocks execution
    // until this answer arrives, so the reply must always be a decision.
    if (request.title === PERMISSION_REQUEST_TITLE) {
      return respondToPermissionRequest(request, { sessionId, cwd: options.cwd, signal });
    }

    if (request.title !== "veyra_tool") {
      return askPiQuestion(sessionId, String(request.title ?? "Question"), request.method === "confirm" ? ["true", "false"] : Array.isArray(request.options) ? request.options.map(String) : undefined, signal);
    }
    try {
      const call = JSON.parse(String(request.placeholder)) as Partial<ProviderToolCall> | null;
      if (!call || typeof call.id !== "string" || !call.id || typeof call.name !== "string" || !call.name) {
        throw new Error("Invalid tool request");
      }
      if (!call.arguments || typeof call.arguments !== "object" || Array.isArray(call.arguments)) {
        throw new Error("Invalid tool arguments");
      }
      requireEnabled(call.name);
      // Enablement above stays authoritative: Full access in the permission
      // gate never turns on a tool the user disabled.
      const gate = await authorizeHostTool({ sessionId, toolCallId: call.id, toolName: call.name, args: call.arguments, cwd: options.cwd ?? "", signal });
      if (gate) return gate;
      if (signal.aborted) return undefined;
      requireEnabled(call.name);
      if (call.name === "code_execution") {
        if (!useSettingsStore.getState().codeExecutionEnabled) throw new Error("Code execution is no longer enabled.");
        return JSON.stringify(await runJavaScript(call.arguments, signal));
      }
      if (call.name === USE_SKILL_TOOL_NAME) {
        const slug = String(call.arguments.name ?? "").trim();
        const skill = skillsBySlug.get(slug);
        if (!skill) throw new Error(`Unknown Skill: ${slug || "(none given)"}`);
        // Re-check access: the user may have disabled the Skill or revoked model
        // access while this request was running.
        const current = useSkillsStore.getState();
        const live = current.skills.find((item) => item.id === skill.id);
        if (!live?.enabled) throw new Error(`The Skill “${skill.name}” is disabled.`);
        if (!isModelInvocable(live, current.modelInvocationDefault)) {
          throw new Error(`The Skill “${skill.name}” is set to manual use only. Ask the user to apply it.`);
        }
        const invocation = {
          id: live.id,
          name: live.name,
          slug: live.slug,
          contentHash: live.contentHash,
          instructions: live.instructions,
          scope: "turn" as const,
        };
        options.onSkillUsed?.(invocation);
        // The block carries the same framing an explicitly applied Skill gets, so
        // a loaded Skill cannot gain authority it would not otherwise have.
        return buildSkillPromptBlock([invocation]);
      }
      if (call.name === WEB_SEARCH_TOOL_NAME) {
        const query = String(call.arguments.query ?? "").trim();
        if (!query) throw new Error("A search query is required");
        const rawIntent = call.arguments.intent;
        const intent =
          typeof rawIntent === "string" && VALID_SEARCH_INTENTS.has(rawIntent)
            ? (rawIntent as SearchIntent)
            : undefined;
        const bundle = await runSearch(query, {
          projectId,
          signal,
          request: { query, ...(intent ? { intent } : {}) },
        });
        return buildSearchContextBlock(bundle, { tokenLimit: resolveSearchContextTokenLimit({ projectId }) });
      }
      if (call.name === WEB_OPEN_TOOL_NAME) {
        const { url, query } = call.arguments;
        if (typeof url !== "string") throw new Error("A source URL is required");
        return await openSearchSource(url, { projectId, signal, query: typeof query === "string" ? query : undefined });
      }
      if (call.name === "ask_question") {
        const questions = Array.isArray(call.arguments.questions) ? call.arguments.questions.slice(0, 5) : [];
        const answers: string[] = [];
        for (const question of questions) {
          if (!question || typeof question.text !== "string") continue;
          const answer = await askPiQuestion(sessionId, question.text, Array.isArray(question.options) ? question.options.map(String) : undefined, signal);
          if (signal.aborted) return undefined;
          answers.push(`${question.text}: ${answer ?? "Skipped"}`);
        }
        return answers.join("\n") || "No valid questions provided";
      }
      if (call.name === HTML_PREVIEW_TOOL_NAME) {
        if (signal.aborted) return undefined;
        if (!useSettingsStore.getState().artifactsEnabled) throw new Error("HTML previews are no longer enabled.");
        const id = crypto.randomUUID();
        const htmlPreview = normalizeHtmlPreview(call.arguments, id);
        onOutput({ id, type: "output", title: "HTML preview", at: Date.now(), htmlPreview });
        return "Preview displayed inline. Continue with any useful takeaway without repeating the preview source.";
      }
      if (call.name === "create_artifact" || call.name === "generate_interactive_answer") {
        const id = crypto.randomUUID();
        const artifact = call.name === "create_artifact" ? normalizeArtifact(call.arguments, id) : null;
        const interactive =
          call.name === "generate_interactive_answer"
            ? (await import("@/modules/chat/interactive-answer")).normalizeInteractiveAnswer(call.arguments, id)
            : null;
        if (artifact && !artifact.ok) throw new Error(artifact.error);
        if (interactive && !interactive.ok) throw new Error(interactive.error);
        onOutput({ id, type: "output", title: "Rich output", at: Date.now(), ...(artifact?.ok ? { artifact: artifact.artifact } : {}), ...(interactive?.ok ? { interactiveAnswer: interactive.answer } : {}) });
        return "Output attached to the conversation. Respond briefly without repeating it.";
      }
      const state = useExtensionsStore.getState();
      const resolved = resolveMcpTool(state.mcpServers, call.name);
      if (!resolved) throw new Error("Unknown tool");
      const capabilityId = mcpCapabilityId(resolved.server.id, resolved.toolName);
      const grant = findCapabilityGrant(state.grants, { serverId: resolved.server.id, capabilityId, projectId, chatId: scopeId, capabilityFingerprint: resolved.server.capabilityFingerprint });
      if (!grant) throw new Error("MCP permission required. Allow this capability in Settings → Skills & MCP → MCP servers before retrying.");
      if (grant.usesRemaining !== undefined) state.consumeGrant(grant.id);
      const result = await invokeMcpTool(resolved.server, resolved.toolName, call.arguments, sessionId);
      if (signal.aborted) return undefined;
      const serialized = JSON.stringify(result) ?? "null";
      if (serialized.length <= 60_000) return serialized;
      const marker = "\n[Tool output truncated]";
      return serialized.slice(0, 60_000 - marker.length) + marker;
    } catch (error) { return `Tool failed: ${error instanceof Error ? error.message : String(error)}`; }
  } };
}
