import { streamGemini, streamGroq } from "./providers";
import {
  ProviderError,
  type ChatTurn,
  type ProviderEvent,
  type ProviderName,
  type ProviderRequest,
  type Usage,
} from "./types";

export const SYSTEM_PROMPT =
  "You are JARVIS, a personal AI coding and development assistant. Be accurate and concise. " +
  "Use Markdown, and put code in fenced blocks with a language tag. " +
  "Never claim an action succeeded unless it was actually verified.";

export interface ModelChoice {
  provider: ProviderName;
  model: string;
}

export interface RouteConfig {
  primary: ModelChoice;
  fallback?: ModelChoice;
}

// Allowlists keep a bad settings row from sending arbitrary model names to a provider.
export const MODELS: Record<ProviderName, string[]> = {
  gemini: ["gemini-2.5-flash", "gemini-2.5-flash-lite"],
  groq: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "llama-3.3-70b-versatile"],
};

export const DEFAULT_CONFIG: RouteConfig = {
  primary: { provider: "gemini", model: "gemini-2.5-flash" },
  fallback: { provider: "groq", model: "openai/gpt-oss-120b" },
};

interface SettingsRow {
  primary_provider?: string | null;
  primary_model?: string | null;
  fallback_provider?: string | null;
  fallback_model?: string | null;
}

function choice(provider?: string | null, model?: string | null): ModelChoice | undefined {
  if (provider !== "gemini" && provider !== "groq") return undefined;
  if (!model || !MODELS[provider].includes(model)) return undefined;
  return { provider, model };
}

export function resolveConfig(row: SettingsRow | null | undefined): RouteConfig {
  const primary = choice(row?.primary_provider, row?.primary_model) ?? DEFAULT_CONFIG.primary;
  const fallback = choice(row?.fallback_provider, row?.fallback_model) ?? DEFAULT_CONFIG.fallback;
  return { primary, fallback };
}

/**
 * Sends only a bounded window of recent history, not the whole conversation.
 * Stage 3 adds summaries and retrieved memories in front of this window.
 */
export function buildContext(system: string, history: ChatTurn[], maxChars = 24_000): ChatTurn[] {
  const kept: ChatTurn[] = [];
  let total = system.length;
  for (let i = history.length - 1; i >= 0; i--) {
    const len = history[i].content.length;
    if (kept.length > 0 && total + len > maxChars) break;
    kept.unshift(history[i]);
    total += len;
  }
  while (kept.length > 1 && kept[0].role === "assistant") kept.shift();
  return [{ role: "system", content: system }, ...kept];
}

export type RouterEvent =
  | { type: "start"; provider: ProviderName; model: string }
  | { type: "delta"; text: string }
  | { type: "fallback"; from: ProviderName; to: ProviderName; reason: string }
  | { type: "done"; provider: ProviderName; model: string; usage?: Usage };

const streams: Record<ProviderName, (req: ProviderRequest) => AsyncGenerator<ProviderEvent>> = {
  gemini: streamGemini,
  groq: streamGroq,
};

// Best-effort per-instance memory so a rate-limited provider is skipped for a while.
const cooldownUntil = new Map<ProviderName, number>();

/**
 * Streams a reply from the primary provider and switches to the fallback if the primary
 * fails before producing any text. The full context is sent to the fallback, so the
 * conversation carries over. If a provider fails after text was already sent, the error
 * is raised instead of silently stitching two models' output together.
 */
export async function* routeChat(
  config: RouteConfig,
  messages: ChatTurn[],
  signal?: AbortSignal,
): AsyncGenerator<RouterEvent> {
  const attempts = config.fallback ? [config.primary, config.fallback] : [config.primary];

  for (let i = 0; i < attempts.length; i++) {
    const { provider, model } = attempts[i];
    const next = attempts[i + 1];

    if (next && (cooldownUntil.get(provider) ?? 0) > Date.now()) {
      yield { type: "fallback", from: provider, to: next.provider, reason: "rate_limit" };
      continue;
    }

    let emitted = false;
    let usage: Usage | undefined;
    try {
      yield { type: "start", provider, model };
      for await (const ev of streams[provider]({ model, messages, signal })) {
        if (ev.type === "delta") {
          emitted = true;
          yield { type: "delta", text: ev.text };
        } else {
          usage = ev.usage;
        }
      }
      yield { type: "done", provider, model, usage };
      return;
    } catch (e) {
      if (signal?.aborted) throw e;
      const err = e instanceof ProviderError ? e : new ProviderError(provider, "temporary", "Unexpected provider failure");
      console.error(`[ai] ${provider}/${model} failed (${err.kind}): ${err.message}`);
      if (err.kind === "rate_limit") cooldownUntil.set(provider, Date.now() + (err.retryAfterMs ?? 60_000));
      if (emitted || !next) throw err;
      yield { type: "fallback", from: provider, to: next.provider, reason: err.kind };
    }
  }
}
