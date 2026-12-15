import { createHash } from "node:crypto";

const API = "https://api.github.com";

export type GhErrorKind = "auth" | "not_found" | "rate_limit" | "validation" | "conflict" | "other";

export class GitHubError extends Error {
  constructor(
    public status: number,
    public kind: GhErrorKind,
    message: string,
  ) {
    super(message);
  }
}

function baseHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "jarvis-backend",
  };
}

async function toError(res: Response): Promise<GitHubError> {
  let detail = "";
  try {
    const json = (await res.json()) as { message?: string };
    detail = json.message ?? "";
  } catch {
    // no JSON body
  }
  const s = res.status;
  const limited = res.headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(detail);
  if (s === 401) return new GitHubError(s, "auth", "GitHub rejected the stored authorization. Reconnect GitHub in the app.");
  if (s === 403 && limited) return new GitHubError(s, "rate_limit", "GitHub rate limit reached. Try again in a few minutes.");
  if (s === 403) return new GitHubError(s, "auth", `GitHub denied access: ${detail || "insufficient permission"}. Reconnect GitHub if this persists.`);
  if (s === 404) return new GitHubError(s, "not_found", "Not found, or your GitHub account has no access to it.");
  if (s === 409) return new GitHubError(s, "conflict", detail || "Conflict with the current state of the repository.");
  if (s === 422) return new GitHubError(s, "validation", detail || "GitHub rejected the request.");
  if (s === 429) return new GitHubError(s, "rate_limit", "GitHub rate limit reached. Try again in a few minutes.");
  console.error(`[github] ${s}: ${detail}`);
  return new GitHubError(s, "other", "GitHub is unavailable right now. Try again.");
}

// ETag cache: a 304 response does not count against GitHub's rate limit and saves bandwidth.
// Best effort and per server instance. The key includes a token hash, so users never share entries.
const cache = new Map<string, { etag: string; data: unknown }>();
const MAX_CACHE = 200;

function tokenId(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 12);
}

export interface GhOptions {
  method?: string;
  body?: unknown;
  query?: Record<string, string | number | undefined>;
}

export async function gh<T>(token: string, path: string, opts: GhOptions = {}): Promise<T> {
  const method = opts.method ?? "GET";
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  }

  const headers = baseHeaders(token);
  let cacheKey: string | undefined;
  if (method === "GET") {
    cacheKey = `${tokenId(token)}:${url.pathname}${url.search}`;
    const hit = cache.get(cacheKey);
    if (hit) headers["If-None-Match"] = hit.etag;
  }
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(url, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });

  if (res.status === 304 && cacheKey) {
    const hit = cache.get(cacheKey);
    if (hit) return hit.data as T;
  }
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;

  const data = (await res.json()) as T;
  const etag = res.headers.get("etag");
  if (cacheKey && etag) {
    if (cache.size >= MAX_CACHE) {
      const oldest = cache.keys().next().value as string | undefined;
      if (oldest) cache.delete(oldest);
    }
    cache.set(cacheKey, { etag, data });
  }
  return data;
}

/** Fetches plain text, following redirects (used for job logs). */
export async function ghText(token: string, path: string): Promise<string> {
  const res = await fetch(API + path, { headers: baseHeaders(token), signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw await toError(res);
  return res.text();
}

/** Returns the redirect target without following it (used for short-lived artifact download links). */
export async function ghRedirect(token: string, path: string): Promise<string> {
  const res = await fetch(API + path, {
    headers: baseHeaders(token),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  const location = res.headers.get("location");
  if (res.status >= 300 && res.status < 400 && location) return location;
  if (!res.ok) throw await toError(res);
  throw new GitHubError(502, "other", "GitHub did not return a download link.");
}
