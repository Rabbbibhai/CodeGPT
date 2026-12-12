export type Role = "user" | "assistant" | "system";
export type ProviderName = "gemini" | "groq";

export interface ChatTurn {
  role: Role;
  content: string;
}

export interface Usage {
  tokensIn: number;
  tokensOut: number;
}

export type ProviderEvent =
  | { type: "delta"; text: string }
  | { type: "usage"; usage: Usage };

export interface ProviderRequest {
  model: string;
  messages: ChatTurn[];
  signal?: AbortSignal;
}

export type ErrorKind = "rate_limit" | "temporary" | "auth" | "bad_request";

export class ProviderError extends Error {
  constructor(
    public provider: ProviderName,
    public kind: ErrorKind,
    message: string,
    public retryAfterMs?: number,
  ) {
    super(message);
  }
}

/** Maps a failed provider HTTP response to a ProviderError. The detail is for server logs only. */
export async function httpError(provider: ProviderName, res: Response): Promise<ProviderError> {
  const retry = Number(res.headers.get("retry-after"));
  const retryAfterMs = Number.isFinite(retry) && retry > 0 ? retry * 1000 : undefined;
  let detail = "";
  try {
    detail = (await res.text()).slice(0, 300);
  } catch {
    // ignore body read failures
  }
  const s = res.status;
  const kind: ErrorKind =
    s === 429 ? "rate_limit" : s === 401 || s === 403 ? "auth" : s === 400 || s === 404 || s === 422 ? "bad_request" : "temporary";
  return new ProviderError(provider, kind, `${provider} returned ${s}${detail ? `: ${detail}` : ""}`, retryAfterMs);
}

/** Yields the data payload of each server-sent event in a streaming response. */
export async function* readSse(res: Response): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx = buf.search(/\r?\n\r?\n/);
    while (idx !== -1) {
      const rawEvent = buf.slice(0, idx);
      buf = buf.slice(idx).replace(/^\r?\n\r?\n/, "");
      const data = rawEvent
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (data) yield data;
      idx = buf.search(/\r?\n\r?\n/);
    }
  }
  const tail = buf.trim();
  if (tail.startsWith("data:")) yield tail.slice(5).trim();
}
