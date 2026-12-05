import { describe, expect, it, vi } from "vitest";
import {
  abortAgentRuns,
  getAgentRunSnapshot,
  isAgentRunActive,
  runAgentSend,
  scopeKey,
  waitForAgentRunsIdle,
} from "@/lib/agent-run-control";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("agent run control", () => {
  it("ignores a second dispatch for the same project/workspace", async () => {
    const first = deferred();
    const task = vi.fn(() => first.promise);
    const scope = { projectId: null, projectPath: "/workspace" };

    void runAgentSend(scope, task);
    expect(isAgentRunActive(scope)).toBe(true);
    expect(getAgentRunSnapshot().scopes).toEqual([scope]);

    void runAgentSend({ projectId: null, projectPath: "/workspace" }, vi.fn());
    expect(task).toHaveBeenCalledOnce();

    first.resolve();
    await waitForAgentRunsIdle();
    expect(isAgentRunActive(scope)).toBe(false);
    expect(getAgentRunSnapshot().scopes).toEqual([]);
  });

  it("aborts only matching runs and resolves idle waiters", async () => {
    const gate = deferred();
    let signal: AbortSignal | null = null;
    void runAgentSend({ projectId: "project", projectPath: "/project" }, async (candidate) => {
      signal = candidate;
      await gate.promise;
    });
    expect(signal).not.toBeNull();

    abortAgentRuns((scope) => scopeKey(scope) === "other-project");
    expect(signal?.aborted).toBe(false);

    abortAgentRuns((scope) => scopeKey(scope) === "project");
    expect(signal?.aborted).toBe(true);

    const idle = waitForAgentRunsIdle();
    gate.resolve();
    await idle;
    expect(getAgentRunSnapshot().scopes).toEqual([]);
  });

  it("does not wait when no dispatch is in flight", async () => {
    await expect(waitForAgentRunsIdle()).resolves.toBeUndefined();
  });
});
