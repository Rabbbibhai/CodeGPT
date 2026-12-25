const API = "https://api.vercel.com";

export type VcKind = "auth" | "not_found" | "rate_limit" | "validation" | "conflict" | "other";

export class VercelError extends Error {
  constructor(
    public status: number,
    public kind: VcKind,
    message: string,
  ) {
    super(message);
  }
}

export interface VcCtx {
  token: string;
  /** Set when the token belongs to a team scope (Hobby accounts also have one). */
  teamId?: string;
}

async function toError(res: Response): Promise<VercelError> {
  let detail = "";
  try {
    const json = (await res.json()) as { error?: { message?: string; code?: string } };
    detail = json.error?.message ?? "";
  } catch {
    // no JSON body
  }
  const s = res.status;
  if (s === 401) return new VercelError(s, "auth", "Vercel rejected the stored token. Reconnect Vercel.");
  if (s === 403) return new VercelError(s, "auth", `Vercel denied access: ${detail || "the token lacks permission"}. Check the token's scope, or reconnect.`);
  if (s === 404) return new VercelError(s, "not_found", detail || "Not found on Vercel, or the token has no access to it.");
  if (s === 429) return new VercelError(s, "rate_limit", "Vercel rate limit reached. Try again in a minute.");
  if (s === 409) return new VercelError(s, "conflict", detail || "Conflict with the current state on Vercel.");
  if (s === 400 || s === 422) return new VercelError(s, "validation", detail || "Vercel rejected the request.");
  console.error(`[vercel] ${s}: ${detail}`);
  return new VercelError(s, "other", "Vercel is unavailable right now. Try again.");
}

export async function vc<T>(
  c: VcCtx,
  path: string,
  opts: { method?: string; body?: unknown; query?: Record<string, string | number | undefined> } = {},
): Promise<T> {
  const url = new URL(API + path);
  if (c.teamId) url.searchParams.set("teamId", c.teamId);
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  }
  const res = await fetch(url, {
    method: opts.method ?? "GET",
    headers: {
      Authorization: `Bearer ${c.token}`,
      ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}
