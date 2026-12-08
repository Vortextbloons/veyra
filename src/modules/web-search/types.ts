export type FetchStatus =
  | "ok"
  | "timeout"
  | "http"
  | "extraction"
  | "network"
  | "ssrf_blocked"
  | "too_large"
  | "unsupported"
  | "invalid_url";

export const SEARCH_INTENTS = [
  "general",
  "news",
  "academic",
  "code",
  "documentation",
  "local",
  "discussion",
  "data",
] as const;

export type SearchIntent = (typeof SEARCH_INTENTS)[number];

export interface SearchProvider {
  id: string;
  name: string;
  type: "donsetch" | "brave" | "custom" | "direct_source";
  search(input: SearchInput): Promise<SearchResult[]>;
}

export type SearchInput = {
  query: string;
  limit?: number;
  intent?: SearchIntent;
  deadlineMs?: number;
};

export type SearchResult = {
  id: string;
  title: string;
  url: string;
  displayUrl?: string;
  snippet?: string;
  providerId: string;
  engine?: string;
  publishedAt?: string;
  fetchedAt?: string;
  score?: number;
  rank?: number;
  sourceType?: "webpage" | "docs" | "news" | "github" | "wikipedia" | "pdf" | "forum" | "package" | "arxiv" | "epub" | "docx" | "pptx" | "xlsx";
};

export type FetchedPageSummary = {
  url: string;
  status: FetchStatus | string;
  title: string | null;
  content: string | null;
  error_reason: string | null;
  source_type?: string | null;
  extraction_method?: string | null;
  final_url?: string;
  data_links?: Array<{ url: string; label: string }>;
  truncated?: boolean;
};

/** Metadata about how a search source was fetched/extracted. */
export type SourceFetch = {
  status: FetchStatus | string;
  error_reason?: string;
  extraction_method?: string;
  source_type?: string;
};

export type SearchSource = {
  id: string;
  title: string;
  url: string;
  snippet: string;
  providerId?: string;
  engine?: string;
  sourceType?: SearchResult["sourceType"];
  publishedAt?: string;
  score?: number;
  rank?: number;
  rankScore?: number;
  rankReason?: string;
  queryLane?: string;
  passages?: SearchPassage[];
  fetch?: SourceFetch;
};

export type SearchContextBundle = {
  query: string;
  summary: string;
  sources: SearchSource[];
  tokenCount: number;
  /** Pre-built context block matching the run's tokenLimit, avoiding duplicate work. */
  contextBlock?: string;
  contextTokenLimit?: number;
  fetchedPages?: FetchedPageSummary[];
  dataSearch?: boolean;
  diagnostics?: {
    queries: Array<{ query: string; lane: string }>;
    providerResultCounts: Record<string, number>;
    fused: boolean;
    fallbackUsed: boolean;
    degraded?: boolean;
    /** Bounded, human-readable notes about degraded paths taken during this run. */
    degradationNotes?: string[];
  };
};

export type SearchPassage = {
  sourceId: string;
  heading?: string;
  text: string;
  startOffset?: number;
  endOffset?: number;
  lexicalScore: number;
  finalScore: number;
};
