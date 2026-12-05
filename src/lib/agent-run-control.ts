/**
 * Tracks in-flight chat/agent dispatches so the composer, shutdown, and project
 * locking can cancel work before it reaches the Pi runtime.
 */
export type AgentRunScope = {
  projectId?: string | null;
  projectPath: string;
};

export type AgentRunSnapshot = {
  scopes: AgentRunScope[];
};

type AgentRun = {
  id: number;
  scope: AgentRunScope;
  controller: AbortController;
};

const IDLE_SNAPSHOT: AgentRunSnapshot = { scopes: [] };
const runs = new Map<number, AgentRun>();
const listeners = new Set<() => void>();
let nextId = 0;
let snapshot: AgentRunSnapshot = IDLE_SNAPSHOT;

export function scopeKey(scope: AgentRunScope): string {
  return scope.projectId ?? scope.projectPath.trim();
}

function publish(): void {
  snapshot = runs.size === 0
    ? IDLE_SNAPSHOT
    : { scopes: [...runs.values()].map((run) => ({ ...run.scope })) };
  for (const listener of listeners) listener();
}

export function getAgentRunSnapshot(): AgentRunSnapshot {
  return snapshot;
}

export function subscribeToAgentRuns(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** True when a dispatch for the same project/workspace is already in flight. */
export function isAgentRunActive(scope: AgentRunScope): boolean {
  const key = scopeKey(scope);
  for (const run of runs.values()) {
    if (scopeKey(run.scope) === key) return true;
  }
  return false;
}

/**
 * Runs one dispatch. Different workspaces can overlap; a second dispatch for
 * the same scope is ignored so a duplicate send cannot start a second session.
 */
export async function runAgentSend(
  scope: AgentRunScope,
  task: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  if (isAgentRunActive(scope)) return;
  const id = ++nextId;
  const controller = new AbortController();
  runs.set(id, { id, scope: { ...scope }, controller });
  publish();
  try {
    await task(controller.signal);
  } catch {
    // Dispatches are fire-and-forget; failures (including cancellation) show up
    // in the session state instead of becoming unhandled promise rejections.
  } finally {
    if (runs.delete(id)) publish();
  }
}

/** Aborts in-flight dispatches, optionally limited to a set of scopes. */
export function abortAgentRuns(matches?: (scope: AgentRunScope) => boolean): void {
  for (const run of [...runs.values()]) {
    if (!matches || matches(run.scope)) run.controller.abort();
  }
}

/** Resolves once no chat/agent dispatch is in flight. */
export function waitForAgentRunsIdle(): Promise<void> {
  if (runs.size === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = subscribeToAgentRuns(() => {
      if (runs.size === 0) {
        unsubscribe();
        resolve();
      }
    });
  });
}
