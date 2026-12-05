import type { AgentEvent } from "@/modules/agents/agent-types";

export type AgentChatTurnModel = {
  id: string;
  role: "user" | "assistant" | "error";
  content: string;
  reasoning?: string;
  title?: string;
  kind?: "reasoning" | "tool" | "step";
  pending?: boolean;
  toolStatus?: AgentEvent["toolStatus"];
  toolArgs?: AgentEvent["toolArgs"];
  /** When the tool started, for the timestamp on compact activity rows. */
  at?: number;
  animate?: boolean;
  averageTokensPerSecond?: number;
  /** Provider-qualified model id (e.g. "lmstudio/qwen2.5-7b"). */
  model?: string;
  attachments?: AgentEvent["attachments"];
  /** Skills this request used, shown as chips on the user turn. */
  skillInvocations?: AgentEvent["skillInvocations"];
  artifact?: AgentEvent["artifact"];
  htmlPreview?: AgentEvent["htmlPreview"];
  interactiveAnswer?: AgentEvent["interactiveAnswer"];
};

function isAssistantReplyTurn(turn: AgentChatTurnModel | undefined): turn is AgentChatTurnModel {
  return (
    turn?.role === "assistant" &&
    !turn.kind &&
    !turn.artifact &&
    !turn.htmlPreview &&
    !turn.interactiveAnswer
  );
}

export function shouldAnimateAgentText(event: AgentEvent) {
  return Date.now() - event.at < 60_000;
}

export function buildAgentChatTurns(
  events: AgentEvent[],
  model?: string,
): AgentChatTurnModel[] {
  return projectAgentChatTurns(events, model).turns;
}

function projectAgentChatTurns(
  events: AgentEvent[],
  model?: string,
  prefix: AgentChatTurnModel[] = [],
  previousEventType: AgentEvent["type"] | null = null,
) {
  const turns = prefix.slice();
  const toolTurnIndexByCallId = new Map<string, number>();

  for (const evt of events) {
    if (evt.htmlPreview) {
      turns.push({ id: evt.id, role: "assistant", content: "", htmlPreview: evt.htmlPreview, model, averageTokensPerSecond: evt.averageTokensPerSecond });
      previousEventType = evt.type;
      continue;
    }
    if (evt.artifact || evt.interactiveAnswer) {
      turns.push({ id: evt.id, role: "assistant", content: evt.detail ?? "", artifact: evt.artifact, interactiveAnswer: evt.interactiveAnswer, model, averageTokensPerSecond: evt.averageTokensPerSecond });
      previousEventType = evt.type;
      continue;
    }
    if (evt.type === "status" && evt.title === "Prompt" && evt.detail?.trim()) {
      toolTurnIndexByCallId.clear();
      turns.push({ id: evt.id, role: "user", content: evt.detail.trim(), attachments: evt.attachments, skillInvocations: evt.skillInvocations });
      previousEventType = evt.type;
      continue;
    }

    if (evt.type === "output" && (evt.title === "Pi" || evt.title === "Pi stream")) {
      const content = evt.detail?.trim();
      if (!content) continue;
      const last = turns.at(-1);
      if (
        isAssistantReplyTurn(last) &&
        (previousEventType === "output" || previousEventType === "reasoning")
      ) {
        turns[turns.length - 1] = {
          ...last,
          content: previousEventType === "output" ? [last.content, content].filter(Boolean).join("\n\n") : content,
          animate: last.animate || shouldAnimateAgentText(evt),
          averageTokensPerSecond: evt.averageTokensPerSecond ?? last.averageTokensPerSecond,
        };
      } else {
        turns.push({
          id: evt.id,
          role: "assistant",
          content,
          animate: shouldAnimateAgentText(evt),
          averageTokensPerSecond: evt.averageTokensPerSecond,
          model,
        });
      }
      previousEventType = evt.type;
      continue;
    }

    if (evt.type === "token_update") {
      const last = turns.at(-1);
      if (isAssistantReplyTurn(last) && (previousEventType === "output" || previousEventType === "reasoning")) {
        turns[turns.length - 1] = { ...last, averageTokensPerSecond: evt.averageTokensPerSecond };
      }
      previousEventType = evt.type;
      continue;
    }

    if (evt.type === "error") {
      turns.push({
        id: evt.id,
        role: "error",
        title: evt.title,
        content: evt.detail?.trim() || "Pi failed.",
      });
      previousEventType = evt.type;
      continue;
    }

    if (evt.type === "reasoning") {
      const chunk = evt.detail?.trim() || "";
      const last = turns.at(-1);
      if (isAssistantReplyTurn(last) && previousEventType === "reasoning") {
        if (chunk) {
          turns[turns.length - 1] = {
            ...last,
            reasoning: [last.reasoning, chunk].filter(Boolean).join("\n\n"),
          };
        }
      } else {
        turns.push({
          id: evt.id,
          role: "assistant",
          content: "",
          reasoning: chunk || undefined,
          model,
        });
      }
      previousEventType = evt.type;
      continue;
    }

    if (evt.type === "tool") {
      const content = evt.detail?.trim() || "";
      const existingIndex = evt.toolCallId ? toolTurnIndexByCallId.get(evt.toolCallId) : undefined;
      if (existingIndex != null) {
        const current = turns[existingIndex];
        turns[existingIndex] = {
          ...current,
          title: evt.title || current.title,
          toolStatus: evt.toolStatus ?? current.toolStatus,
          toolArgs: current.toolArgs ?? evt.toolArgs,
          at: current.at ?? evt.at,
          content: content || current.content || "Running tool",
        };
      } else {
        turns.push({
          id: evt.id,
          toolStatus: evt.toolStatus,
          toolArgs: evt.toolArgs,
          at: evt.at,
          role: "assistant",
          kind: "tool",
          title: evt.title,
          content: content || "Running tool",
        });
        if (evt.toolCallId) {
          toolTurnIndexByCallId.set(evt.toolCallId, turns.length - 1);
        }
      }
      previousEventType = evt.type;
      continue;
    }

    if (
      evt.type === "status" &&
      evt.title !== "Prompt" &&
      evt.title !== "Message sent" &&
      !evt.title.startsWith("Session")
    ) {
      turns.push({
        id: evt.id,
        role: "assistant",
        kind: "step",
        title: evt.title,
        content: evt.detail?.trim() || "",
      });
      previousEventType = evt.type;
    }
  }

  return { turns, previousEventType };
}

/** Cache the immutable prefix while the store rewrites the live text event. */
export function createAgentTranscriptProjection() {
  let previousEvents: AgentEvent[] = [];
  let previousModel: string | undefined;
  let prefix: AgentChatTurnModel[] = [];
  let previousEventType: AgentEvent["type"] | null = null;
  let turns: AgentChatTurnModel[] = [];
  return (events: AgentEvent[], model?: string) => {
    if (events === previousEvents && model === previousModel) return turns;
    const tail = events.at(-1);
    const isLiveTail = tail && ((tail.type === "output" && tail.title === "Pi stream") || tail.type === "reasoning");
    if (isLiveTail) {
      const samePrefix = model === previousModel && events.length === previousEvents.length &&
        events.every((event, index) => index === events.length - 1 || event === previousEvents[index]);
      const previousTail = previousEvents.at(-1);
      const reusePrefix = samePrefix && previousTail &&
        ((previousTail.type === "output" && previousTail.title === "Pi stream") || previousTail.type === "reasoning");
      if (!reusePrefix) {
        const history = projectAgentChatTurns(events.slice(0, -1), model);
        prefix = reuseAgentChatTurns(history.turns, turns);
        previousEventType = history.previousEventType;
      }
      turns = projectAgentChatTurns([tail], model, prefix, previousEventType).turns;
    } else {
      turns = reuseAgentChatTurns(buildAgentChatTurns(events, model), turns);
    }
    previousEvents = events;
    previousModel = model;
    return turns;
  };
}

/**
 * Reuse immutable completed turns so streaming does not invalidate every row.
 *
 * Array fields are compared element-by-element by reference: a user turn's
 * `skillInvocations` is often rebuilt as a fresh array around the same records,
 * and treating that as a change would re-render the whole transcript on every
 * streamed token.
 */
export function reuseAgentChatTurns(next: AgentChatTurnModel[], previous: AgentChatTurnModel[]): AgentChatTurnModel[] {
  const byId = new Map(previous.map((turn) => [turn.id, turn]));
  return next.map((turn) => {
    const old = byId.get(turn.id);
    if (!old) return turn;
    return (Object.keys({ ...old, ...turn }) as (keyof AgentChatTurnModel)[])
      .every((key) => isSameTurnField(old[key], turn[key])) ? old : turn;
  });
}

function isSameTurnField(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!Array.isArray(left) || !Array.isArray(right)) return false;
  return left.length === right.length && left.every((item, index) => item === right[index]);
}
