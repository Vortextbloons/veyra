import { describe, expect, it } from "vitest";
import { buildAgentChatTurns, type AgentChatTurnModel } from "@/modules/agents/agent-chat-turns";
import type { AgentEvent } from "@/modules/agents/agent-types";
import { describeToolCall, describeToolGroup } from "@/modules/agents/tool-activity";

describe("tool activity labels", () => {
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
