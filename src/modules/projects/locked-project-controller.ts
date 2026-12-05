import { useChatStore } from "@/stores/chat-store";
import { useAgentStore } from "@/modules/agents/agent-store";
import { useMemoryStore } from "@/modules/memory/memory-store";
import { abortAgentRuns, scopeKey } from "@/lib/agent-run-control";
import { abortActiveMemoryExtractions } from "@/modules/memory/memory-service";
import { saveConversationIndex, flushConversationSave } from "@/lib/conversation-storage";
import { useVaultSessionStore } from "@/modules/projects/vault-session-store";
import {
  flushLockedConversationSaves,
  saveLockedConversations,
  saveLockedMemories,
} from "@/modules/projects/locked-project-storage";
import { flushPiConversations } from "@/modules/agents/pi-conversation-storage";
import type { Conversation } from "@/modules/chat/chat-types";

/**
 * Single owner of the lock transition.
 *
 * Locking is a sequence, not a flag:
 *   1. Conceal the project immediately so no render can keep showing content.
 *   2. Prevent further operations: abort streams, agents, queued jobs.
 *   3. Persist the encrypted writes that are still valid.
 *   4. Clear frontend caches and drop the Rust key.
 *
 * Every step is idempotent and safe to run when the project is already locked,
 * because lock triggers (navigation, blur, suspend, quit) can overlap.
 */

export type LockReason =
  | "navigation"
  | "user"
  | "manual"
  | "idle"
  | "blur"
  | "suspend"
  | "os-lock"
  | "quit"
  | "restart";

const inFlightLocks = new Map<string, Promise<void>>();

function projectConversations(projectId: string): Conversation[] {
  return Object.values(useChatStore.getState().loadedConversations).filter(
    (conversation) => conversation.projectId === projectId,
  );
}

function projectMemories(projectId: string) {
  return useMemoryStore.getState().records.filter((record) => record.projectId === projectId);
}

/** Aborts work that belongs to a project so nothing streams into a locked view. */
function abortProjectWork(projectId: string): void {
  // Stop agent sessions scoped to this project.
  const agent = useAgentStore.getState();
  for (const session of agent.sessions) {
    if (session.status === "running" && session.projectId === projectId) {
      agent.stopSession(session.id);
    }
  }

  // Abort any chat dispatch and memory extraction that still belongs to this
  // project so nothing can write into the view after the key is dropped.
  const conversationIds = new Set([
    ...projectConversations(projectId).flatMap((conversation) => [
      conversation.id,
      conversation.agentSession?.id ?? "",
    ]).filter(Boolean),
  ]);
  abortAgentRuns((scope) => scope.projectId === projectId || conversationIds.has(scopeKey(scope)));
  abortActiveMemoryExtractions(conversationIds);
}

async function persistBeforeLock(projectId: string): Promise<void> {
  flushPiConversations();
  const conversations = projectConversations(projectId);
  const memories = projectMemories(projectId);
  const generation = useVaultSessionStore.getState().generationFor(projectId);
  if (generation == null) return;

  // Encrypted writes that belong to the project, then wait for them so a crash
  // during/after locking still leaves a consistent vault.
  if (conversations.length > 0) {
    await saveLockedConversations(projectId, conversations);
  }
  if (memories.length > 0) {
    await saveLockedMemories(projectId, memories);
  }
  await flushLockedConversationSaves();
}

/**
 * Clears every in-memory copy of the project's content and asks the backend to
 * drop the key. The shared snapshot is also rewritten so the conversations that
 * were just removed from the store cannot survive in `conversations.enc`.
 */
function clearProjectFromFrontend(projectId: string): void {
  const chat = useChatStore.getState();
  const remaining = chat.conversations.filter(
    (entry) => entry.projectId !== projectId,
  );
  const activeRemoved = remaining.length !== chat.conversations.length
    && !remaining.some((entry) => entry.id === chat.activeConversationId);
  const nextLoaded = { ...chat.loadedConversations };
  let loadedChanged = false;
  for (const [id, conv] of Object.entries(nextLoaded)) {
    if (conv.projectId === projectId) {
      delete nextLoaded[id];
      loadedChanged = true;
    }
  }
  if (remaining.length !== chat.conversations.length || loadedChanged) {
    useChatStore.setState({
      conversations: remaining,
      loadedConversations: nextLoaded,
      activeConversationId: activeRemoved ? remaining[0]?.id ?? null : chat.activeConversationId,
    });
  }

  useAgentStore.setState((state) => {
    const sessions = state.sessions.filter((session) => session.projectId !== projectId);
    if (sessions.length === state.sessions.length) return state;
    const activeRemoved = !sessions.some((session) => session.id === state.activeSessionId);
    return { sessions, activeSessionId: activeRemoved ? null : state.activeSessionId };
  });

  useMemoryStore.getState().dropLockedMemories(projectId);
}

export async function lockProjectAndConceal(
  projectId: string,
  _reason: LockReason,
): Promise<void> {
  const existing = inFlightLocks.get(projectId);
  if (existing) return existing;

  const run = (async () => {
    const sessionStore = useVaultSessionStore.getState();
    if (sessionStore.generationFor(projectId) == null) {
      // Already locked (or never unlocked). Still make sure nothing stale is on
      // screen, then stop.
      clearProjectFromFrontend(projectId);
      return;
    }

    sessionStore.setPhase(projectId, "locking");
    // 1. Stop new work and abort what is running.
    abortProjectWork(projectId);

    try {
      // 2. Commit encrypted writes while the key still exists.
      await persistBeforeLock(projectId);
    } catch (error) {
      // A failed save must not be reported as a clean lock, and the good
      // ciphertext on disk must not be overwritten with a partial state. The
      // error is surfaced through the vault session store for the UI banner.
      useVaultSessionStore.getState().setError(
        projectId,
        `Could not save this project before locking: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    // 3. Clear content and drop the key. This runs even when the save failed so
    //    no plaintext remains in the window.
    clearProjectFromFrontend(projectId);
    const { useProjectStore } = await import("./project-store");
    useProjectStore.setState((state) => ({
      projects: state.projects.map((project) => project.id === projectId ? {
        ...project, name: "", description: "", systemPrompt: "", settings: {},
        kind: "general", color: "", icon: "",
      } : project),
    }));
    try {
      await sessionStore.lock(projectId);
    } finally {
      // Rewrite the shared index without the project's conversations so the
      // removed content does not linger in `conversations/index.json`.
      void saveConversationIndex(useChatStore.getState().conversations);
      await flushConversationSave();
    }
  })().finally(() => {
    inFlightLocks.delete(projectId);
  });

  inFlightLocks.set(projectId, run);
  return run;
}

/** Locks every unlocked project. Used on OS lock/suspend and app quit. */
export async function lockAllProjectsAndConceal(reason: LockReason): Promise<void> {
  const ids = Object.keys(useVaultSessionStore.getState().sessions);
  await Promise.all(ids.map((id) => lockProjectAndConceal(id, reason)));
  await useVaultSessionStore.getState().lockAll();
}
