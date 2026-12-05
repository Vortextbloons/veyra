/** Canonical URL keys and light near-duplicate detection for merged results. */

const TRACKING_PREFIXES = ["utm_", "ga_", "pk_", "mc_", "at_"];
const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "gbraid", "wbraid", "msclkid", "dclid", "igshid",
  "spm", "yclid", "ttclid", "twclid", "vero_id", "vero_conversion",
  "_ga", "_gl", "ref", "ref_src", "ref_url", "source", "src", "campaign",
]);

function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  if (TRACKING_PREFIXES.some((prefix) => lower.startsWith(prefix))) return true;
  return TRACKING_PARAMS.has(lower);
}

function normalizePath(pathname: string): string {
  let path: string;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    path = pathname;
  }
  path = path.replace(/\/{2,}/g, "/").replace(/\/amp(?=\/|$)/gi, "");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  return path || "/";
}

/**
 * A stable key for the same document regardless of tracking parameters, AMP
 * paths, `www`/`m` subdomains, fragments or parameter order. The original URL
 * is never rewritten — this is only a comparison key.
 */
export function canonicalUrlKey(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    try {
      url = new URL(trimmed, "https://placeholder.invalid");
    } catch {
      return trimmed.toLowerCase();
    }
  }

  const host = url.hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/^m\./, "");

  const params: string[] = [];
  for (const [key, value] of url.searchParams.entries()) {
    if (isTrackingParam(key)) continue;
    if (key.toLowerCase() === "amp" && value === "1") continue;
    if (key.toLowerCase().startsWith("amp_")) continue;
    const lowerKey = key.toLowerCase();
    params.push(`${encodeURIComponent(lowerKey)}=${encodeURIComponent(value)}`);
  }
  params.sort();

  const search = params.join("&");
  return `${host}${normalizePath(url.pathname)}${search ? `?${search}` : ""}`;
}

function normalizedText(value: string | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(value: string): Set<string> {
  return new Set(value.match(/[\p{L}\p{N}]{2,}/gu) ?? []);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared++;
  return shared / (a.size + b.size - shared);
}

/**
 * Light similarity check for syndicated copies that use different URLs but the
 * same (or nearly the same) title/snippet. Deliberately conservative: short or
 * generic titles and unrelated snippets never collapse distinct results.
 */
export function isLikelyDuplicateResult(
  a: { title?: string; snippet?: string },
  b: { title?: string; snippet?: string },
): boolean {
  const titleA = normalizedText(a.title);
  const titleB = normalizedText(b.title);
  if (titleA.length < 10 || titleB.length < 10) return false;
  if (titleA === titleB) return true;

  const snippetA = normalizedText(a.snippet);
  const snippetB = normalizedText(b.snippet);
  if (!snippetA || !snippetB) return false;
  const titleSimilarity = jaccard(tokens(titleA), tokens(titleB));
  const snippetSimilarity = jaccard(tokens(snippetA), tokens(snippetB));
  return (
    (titleSimilarity >= 0.8 && snippetSimilarity >= 0.7) ||
    (titleSimilarity >= 0.6 && snippetSimilarity >= 0.85)
  );
}
