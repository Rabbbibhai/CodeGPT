import { NextResponse } from "next/server";
import { MODELS, resolveConfig } from "@/lib/ai/router";
import type { ProviderName } from "@/lib/ai/types";
import { errorResponse, HttpError, requireUser } from "@/lib/auth";
import { userClient } from "@/lib/db";
import { clamp } from "@/lib/memory/text";
import { rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

const PROVIDERS: { id: ProviderName; label: string; envKey: string }[] = [
  { id: "gemini", label: "Google Gemini", envKey: "GEMINI_API_KEY" },
  { id: "groq", label: "Groq", envKey: "GROQ_API_KEY" },
];

interface Usage {
  todayRequests: number;
  todayTokensIn: number;
  todayTokensOut: number;
  weekRequests: number;
  weekTokensIn: number;
  weekTokensOut: number;
}

const emptyUsage = (): Usage => ({
  todayRequests: 0,
  todayTokensIn: 0,
  todayTokensOut: 0,
  weekRequests: 0,
  weekTokensIn: 0,
  weekTokensOut: 0,
});

function isProvider(v: unknown): v is ProviderName {
  return v === "gemini" || v === "groq";
}

function validChoice(provider: unknown, model: unknown): { provider: ProviderName; model: string } {
  if (!isProvider(provider) || typeof model !== "string" || !MODELS[provider].includes(model)) {
    throw new HttpError(400, "That model is not available.");
  }
  return { provider, model };
}

/** Current model choices, provider status and usage. Usage counts chat replies only. */
export async function GET(req: Request) {
  try {
    const { user, token } = await requireUser(req);
    rateLimit(`models:${user.id}`, 30);
    const db = userClient(token);

    const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    const [settingsRes, usageRes] = await Promise.all([
      db
        .from("user_settings")
        .select("primary_provider,primary_model,fallback_provider,fallback_model,max_task_retries")
        .eq("user_id", user.id)
        .maybeSingle(),
      db
        .from("messages")
        .select("provider,tokens_in,tokens_out,created_at")
        .eq("role", "assistant")
        .not("provider", "is", null)
        .gte("created_at", since)
        .order("created_at", { ascending: false })
        .limit(2000),
    ]);

    const config = resolveConfig(settingsRes.data);
    const today = new Date().toISOString().slice(0, 10);
    const usage: Record<string, Usage> = { gemini: emptyUsage(), groq: emptyUsage() };
    for (const row of usageRes.data ?? []) {
      const u = usage[row.provider as string];
      if (!u) continue;
      const tin = Number(row.tokens_in) || 0;
      const tout = Number(row.tokens_out) || 0;
      u.weekRequests += 1;
      u.weekTokensIn += tin;
      u.weekTokensOut += tout;
      if (String(row.created_at).slice(0, 10) === today) {
        u.todayRequests += 1;
        u.todayTokensIn += tin;
        u.todayTokensOut += tout;
      }
    }

    const maxRow = settingsRes.data as { max_task_retries?: number } | null;
    return NextResponse.json({
      primary: config.primary,
      fallback: config.fallback ?? null,
      providers: PROVIDERS.map((p) => ({
        id: p.id,
        label: p.label,
        keyConfigured: Boolean(process.env[p.envKey]),
        models: MODELS[p.id],
      })),
      usage,
      maxTaskRetries: clamp(Number(maxRow?.max_task_retries ?? 3), 0, 5),
    });
  } catch (e) {
    return errorResponse(e);
  }
}

/** Saves the user's model choices (checked against the allowlist) and the agent retry limit. */
export async function PATCH(req: Request) {
  try {
    const { user, token } = await requireUser(req);
    rateLimit(`models:${user.id}`, 30);

    let body: Record<string, unknown>;
    try {
      const parsed: unknown = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad body");
      body = parsed as Record<string, unknown>;
    } catch {
      throw new HttpError(400, "Invalid JSON body");
    }

    const patch: Record<string, unknown> = {};
    if (body.primaryProvider !== undefined || body.primaryModel !== undefined) {
      const c = validChoice(body.primaryProvider, body.primaryModel);
      patch.primary_provider = c.provider;
      patch.primary_model = c.model;
    }
    if (body.fallbackProvider !== undefined || body.fallbackModel !== undefined) {
      const c = validChoice(body.fallbackProvider, body.fallbackModel);
      patch.fallback_provider = c.provider;
      patch.fallback_model = c.model;
    }
    if (body.maxTaskRetries !== undefined) {
      const n = Number(body.maxTaskRetries);
      if (!Number.isInteger(n) || n < 0 || n > 5) throw new HttpError(400, "The retry limit must be between 0 and 5.");
      patch.max_task_retries = n;
    }
    if (Object.keys(patch).length === 0) throw new HttpError(400, "Nothing to update.");

    const { data, error } = await userClient(token).from("user_settings").update(patch).eq("user_id", user.id).select("user_id");
    if (error) {
      console.error("[models] saving settings failed:", error.message);
      throw new HttpError(500, "Could not save your settings.");
    }
    if (!data || data.length === 0) throw new HttpError(404, "Settings not found.");
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
