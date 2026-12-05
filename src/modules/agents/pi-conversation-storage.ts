import { useAgentStore } from "./agent-store";
import { useChatStore } from "@/stores/chat-store";
import { buildAgentChatTurns } from "./agent-chat-turns";
import type { ChatMessage, Conversation } from "@/modules/chat/chat-types";
import type { AgentSession } from "./agent-types";

let initialized = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let savedSessions: AgentSession[] = [];

function sessionToConversation(
  session: AgentSession,
  existing: Conversation | undefined,
  previousSession: AgentSession | undefined,
): Conversation {
  const id = session.sourceConversationId ?? session.id;
  // Live checkpoints update the transcript without rewriting the sidebar index.
  const updatedAt = session.endedAt ??
    (session.status === "running" && previousSession?.status === "running" ? existing?.updatedAt : undefined) ??
    Date.now();
  const existingMessages = new Map(existing?.messages.map((message) => [message.id, message]));
  const eventTimes = new Map(session.events.map((event) => [event.id, event.at]));
  const messages: ChatMessage[] =
    existing &&
    existing.messages.length > 0 &&
    previousSession?.events === session.events &&
    previousSession.model === session.model
      ? existing.messages
      : buildAgentChatTurns(session.events, session.model)
          .filter((turn) => !turn.kind)
          .map((turn) => ({
            ...existingMessages.get(turn.id),
            id: turn.id,
            role: turn.role === "user" ? "user" : "assistant",
            content: turn.content,
            reasoning: turn.reasoning,
            timestamp: eventTimes.get(turn.id) ?? session.startedAt,
            modelId: turn.model,
            attachments: turn.attachments,
            skillInvocations: turn.skillInvocations,
            artifact: turn.artifact,
            htmlPreview: turn.htmlPreview,
            interactiveAnswer: turn.interactiveAnswer,
          }));
  return {
    ...existing,
    id,
    title: session.title,
    messages,
    createdAt: existing?.createdAt ?? session.startedAt,
    updatedAt,
    projectId: session.projectId,
    agentSession: {
      ...session,
      status: session.status === "running" ? "stopped" : session.status,
    },
  };
}

export function flushPiConversations(): void {
  if (!initialized) return;
  if (timer) clearTimeout(timer);
  timer = undefined;
  const sessions = useAgentStore.getState().sessions;
  if (sessions === savedSessions) return;

  const previousById = new Map(
    savedSessions.map((session) => [session.sourceConversationId ?? session.id, session]),
  );
  const currentIds = new Set(sessions.map((session) => session.sourceConversationId ?? session.id));
  const chat = useChatStore.getState();

  for (const prevId of previousById.keys()) {
    if (!currentIds.has(prevId) && chat.conversations.some((entry) => entry.id === prevId)) {
      chat.deleteConversation(prevId);
    }
  }

  for (const session of sessions) {
    if (savedSessions.includes(session)) continue;
    const id = session.sourceConversationId ?? session.id;
    const existing = chat.loadedConversations[id];
    const previousSession = previousById.get(id);
    const conversation = sessionToConversation(session, existing, previousSession);
    chat.upsertConversation(conversation);
  }

  savedSessions = sessions;
}

/**
 * Called once after the lightweight conversation index has hydrated.
 * Loads only the active conversation transcript (if any) rather than
 * decrypting and restoring every session at startup.
 */
export function initializePiConversations(): void {
  if (initialized) return;
  const agentState = useAgentStore.getState();
  const chatState = useChatStore.getState();
  const existing = agentState.sessions;

  // Preserve any sessions already in memory (e.g., created before init).
  savedSessions = existing;
  initialized = true;

  const targetId =
    agentState.activeSessionId ??
    chatState.activeConversationId ??
    chatState.conversations[0]?.id ??
    null;

  if (targetId && !existing.some((s) => s.id === targetId || s.sourceConversationId === targetId)) {
    void chatState.loadConversation(targetId).then((conversation) => {
      if (!conversation?.agentSession) return;
      const restored = conversation.agentSession;
      useAgentStore.setState((state) => {
        if (state.sessions.some((s) => s.id === restored.id)) return state;
        const sessions = [restored, ...state.sessions];
        savedSessions = sessions;
        return {
          sessions,
          activeSessionId: state.activeSessionId ?? restored.id,
        };
      });
    });
  }

  useAgentStore.subscribe((state, previous) => {
    if (state.sessions === previous.sessions) return;
    const terminalChange =
      state.sessions.length !== previous.sessions.length ||
      state.sessions.some((session) => session.status !== "running" && !previous.sessions.includes(session));
    if (terminalChange) flushPiConversations();
    else if (!timer) timer = setTimeout(flushPiConversations, 2000);
  });
}
