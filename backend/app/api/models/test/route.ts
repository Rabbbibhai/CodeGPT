import { NextResponse } from "next/server";
import { MODELS, resolveConfig } from "@/lib/ai/router";
import { streamGemini, streamGroq } from "@/lib/ai/providers";
import { ProviderError, type ProviderName } from "@/lib/ai/types";
import { errorResponse, HttpError, requireUser } from "@/lib/auth";
import { userClient } from "@/lib/db";
import { rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

const LABELS: Record<ProviderName, { label: string; envKey: string }> = {
  gemini: { label: "Gemini", envKey: "GEMINI_API_KEY" },
  groq: { label: "Groq", envKey: "GROQ_API_KEY" },
};

const MESSAGES = {
  auth: "The provider rejected the API key.",
  rate_limit: "The provider's rate limit or free daily quota has been reached.",
  bad_request: "The provider rejected the request. The model name may not be available for this key.",
  temporary: "The provider is unavailable right now.",
} as const;

/**
 * Sends one tiny request to a provider to check that the key and model really work.
 * This uses a small amount of free quota, so it only runs when the user asks for it.
 */
export async function POST(req: Request) {
  try {
    const { user, token } = await requireUser(req);
    rateLimit(`models-test:${user.id}`, 6);

    let body: { provider?: unknown };
    try {
      body = await req.json();
    } catch {
      throw new HttpError(400, "Invalid JSON body");
    }
    const provider = body.provider;
    if (provider !== "gemini" && provider !== "groq") throw new HttpError(400, "Unknown provider");

    const info = LABELS[provider];
    if (!process.env[info.envKey]) {
      return NextResponse.json({ ok: false, message: `The ${info.label} API key is not configured on the server.` });
    }

    const { data } = await userClient(token)
      .from("user_settings")
      .select("primary_provider,primary_model,fallback_provider,fallback_model")
      .eq("user_id", user.id)
      .maybeSingle();
    const config = resolveConfig(data);
    const model =
      config.primary.provider === provider
        ? config.primary.model
        : config.fallback?.provider === provider
          ? config.fallback.model
          : MODELS[provider][0];

    const stream = provider === "gemini" ? streamGemini : streamGroq;
    const signal = AbortSignal.timeout(15_000);
    const started = Date.now();
    try {
      let gotText = false;
      for await (const ev of stream({ model, messages: [{ role: "user", content: "Reply with the single word OK." }], signal })) {
        if (ev.type === "delta") gotText = true;
      }
      return NextResponse.json({
        ok: gotText,
        model,
        latencyMs: Date.now() - started,
        message: gotText ? "Connected. The key and model work." : "Connected, but the model returned no text.",
      });
    } catch (e) {
      if (signal.aborted) return NextResponse.json({ ok: false, model, message: "The request timed out." });
      if (e instanceof ProviderError) {
        console.error(`[models] ${provider}/${model} test failed (${e.kind}): ${e.message}`);
        return NextResponse.json({ ok: false, model, message: MESSAGES[e.kind] });
      }
      throw e;
    }
  } catch (e) {
    return errorResponse(e);
  }
}
