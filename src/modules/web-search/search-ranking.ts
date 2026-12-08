import type { SearchInput, SearchResult } from "./types";
import { canonicalUrlKey, isLikelyDuplicateResult } from "./url-utils";

const STOPWORDS = new Set(
  "a an and are as at be by can could do does find for from had has have how i in is it me of on or please search so that the their them there these they this those to up was were what when where which who will with would you your".split(" "),
);
const GENERIC_TERMS = new Set(
  "annual average change chart compare current data dataset doc docs documentation download excel export figure file historic historical latest national official release result score statistic stat table trend value".split(" "),
);
const OPERATOR = /(^|\s)((?:-?[a-z]+:)(?:"[^"]+"|[^\s]+))/gi;
const DATA_REQUEST = /\b(?:datasets?|csv|tsv|xlsx|time series|machine.readable|(?:download|export) (?:the )?data|data (?:api|downloads?|exports?|tables?))\b/i;
const DATA_PATH = /\.(?:csv|tsv|xlsx?|json|jsonl|ndjson)$/i;
const DATA_HOST = /(?:^|\.)(?:data|datasets?|statistics|stats)\./i;
const GOVERNMENT_HOST = /(?:^|\.)(?:gov|gouv)(?:\.[a-z]{2})?$/i;
const DOCUMENT_PATH = /\.(?:csv|tsv|xlsx?|json|jsonl|ndjson|pdf|docx?|pptx?|epub|zip)$/i;

function tokenize(value: string): string[] {
  return (value.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "")
    .match(/[\p{L}\p{N}]{2,}|\p{N}/gu) ?? [])
    .filter((word) => !STOPWORDS.has(word))
    .map((word) => /^[a-z]{5,}s$/.test(word) ? word.slice(0, -1) : word);
}

function siteScope(value: string): URL | undefined {
  try {
    const site = value.replace(/^https?:\/\//i, "");
    const scope = new URL(`https://${site.replace(/^\*?\./, "")}`);
    if ((scope.hostname.includes(".") || /^(?:\*?\.)[a-z]+$/i.test(site)) &&
        !scope.username && !scope.password && !scope.port &&
        !scope.search && !scope.hash) return scope;
  } catch {
    // Unrecognized syntax is left to the upstream engine.
  }
}

function hostMatches(host: string, scope: string): boolean {
  return host === scope || host.endsWith(`.${scope}`);
}

function matchesScope(url: URL, scope: URL): boolean {
  const path = scope.pathname.replace(/\/+$/, "");
  return hostMatches(url.hostname.replace(/^www\./, ""), scope.hostname.replace(/^www\./, "")) &&
    (!path || url.pathname === path || url.pathname.startsWith(`${path}/`));
}

export function isInSearchScope(url: URL, { scopes, excludedScopes }: { scopes: URL[]; excludedScopes: URL[] }): boolean {
  return !excludedScopes.some((scope) => matchesScope(url, scope)) &&
    (scopes.length === 0 || scopes.some((scope) => matchesScope(url, scope)));
}

export function analyzeSearch(query: string, intent?: SearchInput["intent"]) {
  const scopes: URL[] = [];
  const excludedScopes: URL[] = [];
  const plain = query.replace(OPERATOR, (_, space: string, operator: string) => {
    const site = /^(-?)site:(.+)$/i.exec(operator);
    const scope = site && siteScope(site[2].replace(/^"|"$/g, ""));
    if (scope) (site[1] ? excludedScopes : scopes).push(scope);
    return space;
  }).replace(/(^|\s)-(?:"[^"]+"|\S+)/g, "$1");
  const terms = [...new Set(tokenize(plain))];
  const anchors = terms.filter((term) => !GENERIC_TERMS.has(term) && /\p{L}/u.test(term));
  const data = intent === "data" || DATA_REQUEST.test(plain);
  const fresh = intent === "news" || /\b(?:latest|current|today|newest|breaking)\b/i.test(plain);
  const publisherNames = new Set<string>();
  if (data || intent === "documentation" || /\b(?:official|docs|documentation)\b/i.test(plain)) {
    for (let i = 0; i < terms.length; i++) {
      if (!anchors.includes(terms[i])) continue;
      let name = "";
      for (const term of terms.slice(i, i + 3)) {
        if (!anchors.includes(term)) break;
        name += term;
        if (name.length >= 4) publisherNames.add(name);
      }
    }
  }
  // Disable the lexical cutoff for scripts where whitespace tokenization is
  // unreliable. Those queries still benefit from scope enforcement and rank.
  const canFilter = anchors.length >= 2 && !/[\p{Script=Han}\p{Script=Thai}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Khmer}\p{Script=Lao}\p{Script=Myanmar}]/u.test(plain);
  return { scopes, excludedScopes, terms, anchors, data, fresh, canFilter, publisherNames };
}

export function broadenSearch(query: string, data: boolean): string | undefined {
  if (/\b(?:AND|OR|NOT)\b/.test(query)) return undefined;
  // Keep operators and their quoted arguments intact while loosening organic text.
  const operators: string[] = [];
  const organic = query.replace(OPERATOR, (_, space: string, operator: string) => {
    operators.push(operator);
    return space;
  }).replace(/(^|\s)-(?:"[^"]+"|\S+)/g, (operator) => {
    operators.push(operator.trim());
    return " ";
  });
  const simplified = organic
    .replace(/["“”]/g, "")
    .replace(/^(?:please\s+)?(?:can you |could you )?(?:find|look up|search for|tell me about)\s+/i, "")
    .replace(/[?!,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (tokenize(simplified).length < 2) return undefined;
  const extra = data && !DATA_REQUEST.test(simplified) ? " data download" : "";
  const variant = [simplified + extra, ...operators].join(" ");
  return variant === query.trim() ? undefined : variant;
}

function plausibleIndexDate(date: string | undefined, now: number): number | undefined {
  if (!date || !/^\d{4}-\d{2}-\d{2}(?:T\S+)?$/.test(date)) return undefined;
  const day = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  const timestamp = Date.parse(date);
  if (Number.isFinite(timestamp) && Number.isFinite(day.getTime()) && timestamp <= now &&
      day.toISOString().slice(0, 10) === date.slice(0, 10)) return timestamp;
}

export function rankSearchResults(
  results: SearchResult[],
  profile: ReturnType<typeof analyzeSearch>,
  now = Date.now(),
) {
  const { scopes, terms, anchors, data, fresh, canFilter, publisherNames } = profile;
  const minimumOverlap = anchors.length >= 5 ? 2 : 1;
  const providerPositions = new Map<string, number>();
  const scored = results.flatMap((result) => {
    const position = (providerPositions.get(result.providerId) ?? 0) + 1;
    providerPositions.set(result.providerId, position);
    let url: URL;
    try {
      url = new URL(result.url);
    } catch {
      return [];
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        !isInSearchScope(url, profile)) return [];

    const lead = new Set(tokenize(`${result.title} ${url.hostname} ${url.pathname}`));
    const snippet = new Set(tokenize(result.snippet ?? ""));
    const overlap = anchors.filter((term) => lead.has(term) || snippet.has(term)).length;
    if (canFilter && overlap < minimumOverlap) return [];

    let matched = 0;
    let available = 0;
    for (const term of terms) {
      const weight = anchors.includes(term) ? 1 : /^\p{N}+$/u.test(term) ? 0.65 : 0.25;
      available += weight;
      if (lead.has(term)) matched += weight;
      else if (snippet.has(term)) matched += weight * 0.65;
    }
    const relevance = available ? matched / available : 0;
    const dataAsset = DATA_PATH.test(url.pathname);
    const dataSource = data || scopes.length > 0;
    const formatBoost = dataSource && relevance > 0
      ? Number(dataAsset) * 0.22 + Number(GOVERNMENT_HOST.test(url.hostname) || DATA_HOST.test(url.hostname)) * 0.08
      : 0;
    // A named publisher matching the host is a ranking signal. The content
    // still has to match the other query terms and be opened for evidence.
    const publisherMatch = url.hostname.split(".").slice(0, -1).some((label) => {
      const normalized = label.replace(/-/g, "");
      return publisherNames.has(normalized) || publisherNames.has(normalized.replace(/(?:lang|docs)$/, ""));
    });
    const publisherBoost = publisherMatch && overlap >= Math.min(2, anchors.length) ? 0.31 : 0;
    const timestamp = fresh ? plausibleIndexDate(result.publishedAt, now) : undefined;
    const recency = timestamp === undefined ? 0 :
      0.08 * Math.max(0, 1 - (now - timestamp) / (365 * 24 * 60 * 60 * 1000));
    // Provider scores use unrelated scales. Position is a bounded tie-breaker.
    const score = relevance + formatBoost + publisherBoost + recency + 0.14 / (1 + (position - 1) * 0.25);
    return [{
      result, relevance, score, dataAsset,
      host: url.hostname.replace(/^(?:www|m)\./, ""),
      format: url.pathname.match(DOCUMENT_PATH)?.[0].toLowerCase(),
      date: timestamp === undefined ? undefined : result.publishedAt,
      recent: recency > 0,
    }];
  }).sort((a, b) => b.score - a.score);

  const seen = new Set<string>();
  const unique: typeof scored = [];
  for (const candidate of scored) {
    const key = data || candidate.format
      ? candidate.result.url.split("#", 1)[0]
      : canonicalUrlKey(candidate.result.url);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!data && !candidate.format && unique.some(({ result, host, format }) =>
      !format && host === candidate.host && isLikelyDuplicateResult(result, candidate.result)
    )) continue;
    unique.push(candidate);
  }
  return unique;
}
