import { describe, expect, it } from "vitest";
import { buildAgentChatTurns, type AgentChatTurnModel } from "@/modules/agents/agent-chat-turns";
import type { AgentEvent } from "@/modules/agents/agent-types";
import { describeToolCall, describeToolGroup, hasRunningTool } from "@/modules/agents/tool-activity";
import { mcpProviderToolName } from "@/modules/extensions/mcp-tool-adapter";
import type { McpServerRecord } from "@/modules/extensions/extension-types";

it("reports tool activity only while the current run has unfinished calls", () => {
  const previous: AgentEvent = { id: "old", at: 0, type: "tool", title: "read", toolStatus: "running" };
  const dispatch: AgentEvent = { id: "dispatch", at: 1, type: "status", title: "Message sent" };
  const first: AgentEvent = { id: "first", at: 2, type: "tool", title: "read", toolCallId: "a", toolStatus: "running" };
  const second: AgentEvent = { ...first, id: "second", toolCallId: "b" };
  const steer: AgentEvent = { id: "steer", at: 3, type: "status", title: "Prompt" };
  const events = [previous, dispatch];
  expect(hasRunningTool({ status: "running", events })).toBe(false);
  events.push(first, second, steer, { ...second, id: "completed", toolStatus: "completed" });
  expect(hasRunningTool({ status: "running", events })).toBe(true);
  expect(hasRunningTool({ status: "stopped", events })).toBe(false);
  events.push({ ...first, id: "failed", toolStatus: "failed" });
  expect(hasRunningTool({ status: "running", events })).toBe(false);
});

describe("tool activity labels", () => {
  it("shows the MCP operation and configured server name", () => {
    const server: McpServerRecord = {
      id: "mcp.41583d2a-8723-4fa5-aa26-9094e8cf701d",
      type: "mcp_server",
      name: "Browser",
      description: "",
      version: "1",
      enabled: true,
      provenance: "manual",
      installedAt: "",
      updatedAt: "",
      health: "ready",
      transport: "stdio",
      timeoutMs: 1000,
      projectIds: [],
      capabilityCount: { tools: 1, resources: 0, prompts: 0 },
      capabilities: { tools: [{ name: "list_tabs" }], resources: [], prompts: [] },
    };
    const name = mcpProviderToolName(server.id, "list_tabs");
    expect(describeToolCall(name, undefined, undefined, [server])).toBe("List tabs · Browser");
    expect(describeToolCall(name)).toBe("List tabs · MCP");
    expect(describeToolCall(mcpProviderToolName(server.id, "tabs"))).toBe("Tabs · MCP");
  });

  it("formats unfamiliar tool identifiers as readable labels", () => {
    expect(describeToolCall("fetchPage_content")).toBe("Fetch Page content");
    expect(describeToolCall(undefined)).toBe("Tool call");
  });

  it("describes a code search with its pattern and path", () => {
    expect(describeToolCall(
      "grep",
      { pattern: "activeNav|setActiveNav|isChatMode", path: "src" },
      "activeNav|setActiveNav|isChatMode\nsrc",
    )).toBe("Searched activeNav|setActiveNav|isChatMode in src");
  });

  it("falls back to flattened detail for older saved sessions", () => {
    expect(describeToolCall("read", undefined, "Veyra/src/app/App.tsx\nfile contents"))
      .toBe("Read Veyra/src/app/App.tsx");
  });

  it("describes web searches and shell commands", () => {
    expect(describeToolCall("web_search", { query: "tauri window blur" }))
      .toBe("Searched the web for tauri window blur");
    expect(describeToolCall("bash", { command: "npm test" })).toBe("Ran npm test");
  });

  it("summarizes a run of consecutive tool calls", () => {
    const turns: AgentChatTurnModel[] = ["grep", "read", "read"].map((title, index) => ({
      id: `tool-${index}`,
      role: "assistant",
      content: "",
      kind: "tool",
      title,
    }));
    expect(describeToolGroup(turns)).toBe("Searched code 1 time and read 2 files");
  });

  it("keeps the original args and start time when tool events merge", () => {
    const events: AgentEvent[] = [
      { id: "start", type: "tool", title: "grep", detail: "activeNav", at: 123, toolCallId: "call-1", toolStatus: "running", toolArgs: { pattern: "activeNav", path: "src" } },
      { id: "end", type: "tool", title: "grep", detail: "1 match", at: 456, toolCallId: "call-1", toolStatus: "completed" },
    ];
    const [turn] = buildAgentChatTurns(events);
    expect(turn.at).toBe(123);
    expect(turn.toolArgs).toEqual({ pattern: "activeNav", path: "src" });
    expect(turn.toolStatus).toBe("completed");
  });
});
