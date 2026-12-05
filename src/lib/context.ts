import type { ChatMessage, ContextStats } from "@/modules/chat/chat-types";
import {
  buildSummaryContextBlock,
  composeMainSystemPrompt,
  composeReferenceContext,
  VEYRA_CORE_SYSTEM,
} from "@/lib/prompts";

const DEFAULT_CONTEXT_LIMIT = 8192;
const DEFAULT_RESERVED_OUTPUT_TOKENS = 1024;
const TOKENS_PER_IMAGE = 512; // rough vision patch budget
const CHARS_PER_TOKEN = 4;
// CJK, Hangul, emoji and similar scripts pack far fewer characters into a token
// than Latin text. Budget them conservatively so non-Latin conversations do not
// silently overflow the real model context.
const NON_LATIN_CHARS_PER_TOKEN = 1.5;
const NON_LATIN_CHARACTER =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Thai}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}]/gu;

/**
 * Options for buildChatContext.
 */
export interface BuildChatContextOptions {
  /** Rolling summary of older messages (auto-summarize). */
  conversationSummary?: string | null;
  /** How many leading messages are represented by the summary. */
  summaryCoversMessageCount?: number;
  /** Tool reference block injected as non-system context. */
  toolsBlock?: string | null;
  /** Web search evidence injected as non-system context after a search. */
  webSearchContextBlock?: string | null;
  /** Context anchoring block for first message (date/time, platform). */
  contextAnchoringBlock?: string | null;
  /** Project-level instructions and context. */
  projectPromptBlock?: string | null;
  /** Retrieved local memory, injected as bounded non-authoritative context. */
  memoryContextBlock?: string | null;
  /** One explicitly selected local Skill. */
  skillContextBlock?: string | null;
  /** Custom user preferences block appended after the core prompt. */
  userPrompt?: string | null;
  availableToolNames?: string[];
  /** Number of tokens reserved for the model's response. */
  reservedOutputTokens?: number;
  /** Active model display name — injected into the system prompt so the
   *  model knows its own identity for this turn. */
  modelName?: string | null;
  /** Active provider display name — paired with `modelName`. */
  providerName?: string | null;
}

/**
 * Estimates the number of tokens in a string using a character-based heuristic.
 * Non-Latin text (CJK, emoji, etc.) is charged at a deliberately conservative
 * rate; this is an upper-bound style estimate, not an exact tokenizer.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const nonLatin = text.match(NON_LATIN_CHARACTER)?.length ?? 0;
  const codePoints = Array.from(text).length;
  const latin = Math.max(0, codePoints - nonLatin);
  return Math.ceil(latin / CHARS_PER_TOKEN + nonLatin / NON_LATIN_CHARS_PER_TOKEN);
}

function estimateMessageTokens(message: ChatMessage): number {
  const textTokens = estimateTokens(message.content);
  const imageCount =
    message.attachments?.filter((a) => a.fileType === "image").length ?? 0;
  const fileTextTokens =
    message.attachments
      ?.filter((a) => a.fileType !== "image" && a.textContent)
      .reduce((sum, a) => sum + estimateTokens(a.textContent ?? ""), 0) ?? 0;
  return textTokens + imageCount * TOKENS_PER_IMAGE + fileTextTokens;
}

function buildContextContents(options: BuildChatContextOptions): {
  systemContent: string;
  referenceContent: string;
  nonMemoryReferenceContent: string;
  memoryContent: string | undefined;
} {
  const summaryText = options.conversationSummary?.trim() ?? "";
  const summaryCovers = Math.max(0, options.summaryCoversMessageCount ?? 0);
  const summaryBlock =
    summaryText.length > 0 && summaryCovers > 0
      ? buildSummaryContextBlock(summaryText)
      : undefined;

  const webSearchBlock = options.webSearchContextBlock?.trim()
    || options.toolsBlock?.trim()
    || undefined;

  const contextAnchoringBlock = options.contextAnchoringBlock?.trim() || undefined;
  const projectPromptBlock = options.projectPromptBlock?.trim() || undefined;
  const skillContextBlock = options.skillContextBlock?.trim() || undefined;
  const userPrompt = options.userPrompt?.trim() || undefined;
  const memoryContent = options.memoryContextBlock?.trim() || undefined;

  const systemContent = composeMainSystemPrompt({
    userPrompt,
    availableToolNames: options.availableToolNames,
    projectPromptBlock,
    skillContextBlock,
    contextAnchoringBlock,
    modelName: options.modelName ?? undefined,
    providerName: options.providerName ?? undefined,
  });
  const nonMemoryReferenceContent = composeReferenceContext({
    summaryBlock,
    toolsBlock: webSearchBlock,
  });
  const referenceContent = composeReferenceContext({
    summaryBlock,
    memoryBlock: memoryContent,
    toolsBlock: webSearchBlock,
  });
  return { systemContent, referenceContent, nonMemoryReferenceContent, memoryContent };
}

/**
 * Builds the final request messages for the LM Studio chat.
 * Always starts with a single composed system message, then includes as many
 * recent messages as fit within the token budget (context limit minus reserved
 * output tokens).
 *
 * Conversation summaries and web evidence are sent as non-system
 * reference context when they fit after the authoritative instructions and
 * active conversation. The latest conversation turn is always preserved.
 */
export function buildChatContext(
  messages: ChatMessage[],
  options: BuildChatContextOptions = {},
  contextLimit?: number,
): ChatMessage[] {
  const {
    systemContent,
    referenceContent,
    nonMemoryReferenceContent,
    memoryContent,
  } = buildContextContents(options);
  const systemMessage: ChatMessage = {
    id: "system",
    role: "system",
    content: systemContent,
    timestamp: 0,
  };

  const summaryCovers = Math.max(0, options.summaryCoversMessageCount ?? 0);
  const hasSummary =
    (options.conversationSummary?.trim().length ?? 0) > 0 && summaryCovers > 0;

  const activeMessages =
    hasSummary && summaryCovers > 0
      ? messages.slice(Math.min(summaryCovers, messages.length))
      : messages;

  const limit = contextLimit ?? DEFAULT_CONTEXT_LIMIT;
  const reserved = options.reservedOutputTokens ?? DEFAULT_RESERVED_OUTPUT_TOKENS;
  const budget = limit - reserved;
  let remaining = budget - estimateTokens(systemMessage.content);

  const included: ChatMessage[] = [];

  for (let i = activeMessages.length - 1; i >= 0; i--) {
    const msg = activeMessages[i];
    const tokens = estimateMessageTokens(msg);

    if (i === activeMessages.length - 1 || tokens <= remaining) {
      included.push(msg);
      remaining -= tokens;
    } else {
      break;
    }
  }

  included.reverse();

  const referenceMessage: ChatMessage | undefined = (() => {
    // Prefer the complete reference when it fits. If memory makes the combined
    // block overflow, keep the pre-existing summary/tool evidence first and
    // only fall back to memory alone when no evidence fits at all.
    for (const content of [referenceContent, nonMemoryReferenceContent, memoryContent]) {
      if (content && estimateTokens(content) <= remaining) {
        return {
          id: "veyra-reference-context",
          role: "user",
          content,
          timestamp: 0,
        };
      }
    }
    return undefined;
  })();

  return referenceMessage
    ? [systemMessage, referenceMessage, ...included]
    : [systemMessage, ...included];
}

/**
 * Calculates context usage statistics for the current conversation.
 * This is an estimate of the raw conversation length.
 */
export function getContextStats(
  messages: ChatMessage[],
  contextLimit?: number,
  reservedOutputTokens?: number,
): ContextStats | undefined {
  if (messages.length === 0) return undefined;

  const limit = contextLimit ?? DEFAULT_CONTEXT_LIMIT;
  const reserved = reservedOutputTokens ?? DEFAULT_RESERVED_OUTPUT_TOKENS;
  const systemTokens = estimateTokens(VEYRA_CORE_SYSTEM);
  const totalMessageTokens = messages.reduce(
    (sum, msg) => sum + estimateMessageTokens(msg),
    0,
  );
  const estimatedTokens = systemTokens + totalMessageTokens;
  const percentUsed = Math.round((estimatedTokens / limit) * 100);

  let includedMessages = messages.length;
  let droppedMessages = 0;
  if (percentUsed >= 50 || estimatedTokens > limit * 0.5) {
    const built = buildChatContext(messages, { reservedOutputTokens: reserved }, limit);
    includedMessages = built.length - 1;
    droppedMessages = messages.length - includedMessages;
  }

  return {
    estimatedTokens,
    contextLimit: limit,
    percentUsed,
    includedMessages,
    droppedMessages,
    reservedOutputTokens: reserved,
  };
}
