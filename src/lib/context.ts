const CHARS_PER_TOKEN = 4;
// CJK, Hangul, emoji and similar scripts pack far fewer characters into a token
// than Latin text. Budget them conservatively so non-Latin conversations do not
// silently overflow the real model context.
const NON_LATIN_CHARS_PER_TOKEN = 1.5;
const NON_LATIN_CHARACTER =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Thai}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}]/gu;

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

