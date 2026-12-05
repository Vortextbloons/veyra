/**
 * Tracks in-flight chat/agent dispatches so the composer, shutdown, and project
 * locking can cancel work before it reaches the Pi runtime.
 */
export type AgentRunScope = {
  projectId?: string | null;
  projectPath: string;
  sessionId?: string | null;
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

export function sameAgentRunScope(left: AgentRunScope, right: AgentRunScope): boolean {
  return scopeKey(left) === scopeKey(right) && (left.sessionId ?? null) === (right.sessionId ?? null);
}

/** True when the same chat or new-chat draft already has a dispatch in flight. */
export function isAgentRunActive(scope: AgentRunScope): boolean {
  for (const run of runs.values()) {
    if (sameAgentRunScope(run.scope, scope)) return true;
  }
  return false;
}

/**
 * Runs one dispatch. Different chats can overlap; a second dispatch for
 * the same scope is ignored so a duplicate send cannot start a second session.
 */
export async function runAgentSend(
  scope: AgentRunScope,
  task: (signal: AbortSignal, bindSession: (sessionId: string) => void) => Promise<void>,
): Promise<void> {
  if (isAgentRunActive(scope)) return;
  const id = ++nextId;
  const controller = new AbortController();
  const run = { id, scope: { ...scope }, controller };
  runs.set(id, run);
  publish();
  try {
    await task(controller.signal, (sessionId) => {
      run.scope.sessionId = sessionId;
      publish();
    });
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
