import { createClient } from "@supabase/supabase-js";
import { errorResponse, HttpError, requireUser } from "@/lib/auth";
import { rateLimit } from "@/lib/rateLimit";
import { buildContext, resolveConfig, routeChat, SYSTEM_PROMPT } from "@/lib/ai/router";
import { ProviderError, type ChatTurn, type ProviderName, type Usage } from "@/lib/ai/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_MESSAGE_CHARS = 8000;
const HISTORY_LIMIT = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function publicMessage(e: unknown): string {
  if (e instanceof ProviderError) {
    if (e.kind === "rate_limit") return "The AI providers are rate limited right now. Try again in a moment.";
    if (e.kind === "auth") return "An AI provider key is missing or was rejected.";
  }
  return "The AI provider is temporarily unavailable. Try again.";
}

export async function POST(req: Request) {
  let setup;
  try {
    setup = await prepare(req);
  } catch (e) {
    return errorResponse(e);
  }
  const { db, userId, conversationId, context, config } = setup;

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj: unknown) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
        } catch {
          // client disconnected
        }
      };

      send({ type: "meta", conversationId });
      let text = "";
      let provider: ProviderName | undefined;
      let model: string | undefined;
      let usage: Usage | undefined;
      let failed = false;

      try {
        for await (const ev of routeChat(config, context, req.signal)) {
          if (ev.type === "delta") {
            text += ev.text;
            send(ev);
          } else if (ev.type === "start") {
            provider = ev.provider;
            model = ev.model;
            send(ev);
          } else if (ev.type === "fallback") {
            send(ev);
          } else {
            provider = ev.provider;
            model = ev.model;
            usage = ev.usage;
          }
        }
      } catch (e) {
        failed = true;
        if (!req.signal.aborted) send({ type: "error", message: publicMessage(e) });
      }

      if (!failed) send({ type: "done", provider, model, usage });

      // Keep what was generated, even if the user stopped early.
      if (text) {
        const { error } = await db.from("messages").insert({
          conversation_id: conversationId,
          user_id: userId,
          role: "assistant",
          content: text.slice(0, 100_000),
          provider: provider ?? null,
          tokens_in: usage?.tokensIn ?? null,
          tokens_out: usage?.tokensOut ?? null,
        });
        if (error) console.error("[chat] saving assistant message failed:", error.message);
        // One small write bumps updated_at (via trigger) and records the model used.
        await db.from("conversations").update({ model: model ?? null }).eq("id", conversationId);
      }

      try {
        controller.close();
      } catch {
        // already closed
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

async function prepare(req: Request) {
  const { user, token } = await requireUser(req);
  rateLimit(`chat:${user.id}`, 20);

  let body: { message?: unknown; conversationId?: unknown };
  try {
    body = await req.json();
  } catch {
    throw new HttpError(400, "Invalid JSON body");
  }
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) throw new HttpError(400, "Message is required");
  if (message.length > MAX_MESSAGE_CHARS) throw new HttpError(400, `Message is too long (max ${MAX_MESSAGE_CHARS} characters)`);
  const requestedId = body.conversationId;
  if (requestedId !== undefined && requestedId !== null && (typeof requestedId !== "string" || !UUID.test(requestedId))) {
    throw new HttpError(400, "Invalid conversationId");
  }

  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new HttpError(500, "Server is not configured");

  // Acts as the signed-in user, so Row Level Security applies to every query below.
  const db = createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: settings } = await db
    .from("user_settings")
    .select("primary_provider,primary_model,fallback_provider,fallback_model")
    .eq("user_id", user.id)
    .maybeSingle();
  const config = resolveConfig(settings);

  let conversationId: string;
  let history: ChatTurn[] = [];

  if (typeof requestedId === "string") {
    const { data: convo } = await db.from("conversations").select("id").eq("id", requestedId).maybeSingle();
    if (!convo) throw new HttpError(404, "Conversation not found");
    conversationId = convo.id as string;

    const { data: rows, error } = await db
      .from("messages")
      .select("role,content")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(HISTORY_LIMIT);
    if (error) {
      console.error("[chat] loading history failed:", error.message);
      throw new HttpError(500, "Could not load conversation");
    }
    history = (rows ?? [])
      .filter((r) => r.role === "user" || r.role === "assistant")
      .reverse()
      .map((r) => ({ role: r.role as "user" | "assistant", content: r.content as string }));
  } else {
    const title = message.replace(/\s+/g, " ").slice(0, 60);
    const { data: created, error } = await db
      .from("conversations")
      .insert({ user_id: user.id, title, model: config.primary.model })
      .select("id")
      .single();
    if (error || !created) {
      console.error("[chat] creating conversation failed:", error?.message);
      throw new HttpError(500, "Could not create conversation");
    }
    conversationId = created.id as string;
  }

  const { error: insertError } = await db
    .from("messages")
    .insert({ conversation_id: conversationId, user_id: user.id, role: "user", content: message });
  if (insertError) {
    console.error("[chat] saving user message failed:", insertError.message);
    throw new HttpError(500, "Could not save message");
  }

  const context = buildContext(SYSTEM_PROMPT, [...history, { role: "user", content: message }]);
  return { db, userId: user.id, conversationId, context, config };
}
