import { describe, expect, it } from "vitest";
import { buildAgentChatTurns, createAgentTranscriptProjection, reuseAgentChatTurns } from "@/modules/agents/agent-chat-turns";
import type { AgentEvent } from "@/modules/agents/agent-types";

describe("stable agent turns", () => {
  it("updates the live tail and rebuilds when an earlier event changes", () => {
    const project = createAgentTranscriptProjection();
    const prompt: AgentEvent = { id: "u", type: "status", title: "Prompt", detail: "Question", at: 1 };
    const reasoning: AgentEvent = { id: "r", type: "reasoning", title: "Reasoning", detail: "Thinking", at: 2 };
    const reply: AgentEvent = { id: "a", type: "output", title: "Pi stream", detail: "Hello", at: 3 };
    const first = project([prompt, reasoning, reply], "model");
    const updated = { ...reply, detail: "Hello world" };
    const next = project([prompt, reasoning, updated], "model");
    expect(next[0]).toBe(first[0]);
    expect(next[1]).toMatchObject({ id: "r", content: "Hello world", reasoning: "Thinking" });
    expect(first[1].content).toBe("Hello");
    const edited = [prompt, { ...reasoning, detail: "Reviewed" }, updated];
    expect(project(edited, "model")).toEqual(buildAgentChatTurns(edited, "model"));
  });

  it("reuses completed turns while replacing changed output", () => {
    const events: AgentEvent[] = [
      { id: "u", type: "status", title: "Prompt", detail: "Question", at: 1 },
      { id: "a", type: "output", title: "Pi stream", detail: "Hello", at: 2 },
    ];
    const previous = buildAgentChatTurns(events, "model");
    const next = reuseAgentChatTurns(buildAgentChatTurns([
      events[0], { ...events[1], detail: "Hello world" },
    ], "model"), previous);
    expect(next[0]).toBe(previous[0]);
    expect(next[1]).not.toBe(previous[1]);
    expect(next[1].content).toBe("Hello world");
    expect(previous[1].content).toBe("Hello");
  });
  it("invalidates changed metadata and removed fields", () => {
    const previous = [{ id: "a", role: "assistant" as const, content: "Text", model: "old" }];
    expect(reuseAgentChatTurns([{ ...previous[0], model: "new" }], previous)[0]).not.toBe(previous[0]);
    expect(reuseAgentChatTurns([{ id: "a", role: "assistant", content: "Text" }], previous)[0]).not.toBe(previous[0]);
  });
});
