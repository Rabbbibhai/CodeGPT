import type { SupabaseClient } from "@supabase/supabase-js";
import { waitUntil } from "@vercel/functions";
import { errorResponse, HttpError, requireUser } from "@/lib/auth";
import { userClient } from "@/lib/db";
import { rateLimit } from "@/lib/rateLimit";
import { buildContext, resolveConfig, routeChat, SYSTEM_PROMPT, type RouteConfig } from "@/lib/ai/router";
import { ProviderError, type ChatTurn, type ProviderName, type Usage } from "@/lib/ai/types";
import { fromBytea, unpack } from "@/lib/memory/codec";
import { extractAndStore } from "@/lib/memory/extract";
import { buildMemoryContext, type ProjectRef } from "@/lib/memory/retrieve";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_MESSAGE_CHARS = 8000;
const HISTORY_LIMIT = 30;
const HISTORY_LIMIT_WITH_SUMMARY = 12;
const EXTRACT_EVERY = 6; // messages between memory updates, to protect free-tier AI quota
const TRIGGER = /\b(remember( that)?|from now on|always use|never use|don'?t forget|my name is|i prefer|i always|i never)\b/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Prepared {
  db: SupabaseClient;
  userId: string;
  conversationId: string;
  message: string;
  history: ChatTurn[];
  context: ChatTurn[];
  config: RouteConfig;
  meta: { watermark: number; priorSummary: string | null; projects: ProjectRef[]; knownCore: string[] };
}

function publicMessage(e: unknown): string {
  if (e instanceof ProviderError) {
    if (e.kind === "rate_limit") return "The AI providers are rate limited right now. Try again in a moment.";
    if (e.kind === "auth") return "An AI provider key is missing or was rejected.";
  }
  return "The AI provider is temporarily unavailable. Try again.";
}

function readSummary(blob: unknown, codec: unknown): string | null {
  try {
    const value = unpack<{ s?: string }>(fromBytea(blob), Number(codec) || 0);
    return typeof value?.s === "string" && value.s ? value.s : null;
  } catch {
    return null;
  }
}

export async function POST(req: Request) {
  let setup: Prepared;
  try {
    setup = await prepare(req);
  } catch (e) {
    return errorResponse(e);
  }
  const { db, userId, conversationId, message, history, context, config, meta } = setup;

  // Keeps the function alive after the response ends, so memory upkeep can finish.
  let finish: () => void = () => undefined;
  waitUntil(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      try {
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
          await db.from("conversations").update({ model: model ?? null }).eq("id", conversationId);
        }

        try {
          controller.close();
        } catch {
          // already closed
        }

        // After the reply is delivered: update long-term memory if it is due.
        if (!failed && text) {
          try {
            await maybeExtract({ db, userId, conversationId, message, reply: text, history, meta });
          } catch (e) {
            console.error("[memory] update failed:", e instanceof Error ? e.message : e);
          }
        }
      } finally {
        finish();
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

async function maybeExtract(a: {
  db: SupabaseClient;
  userId: string;
  conversationId: string;
  message: string;
  reply: string;
  history: ChatTurn[];
  meta: Prepared["meta"];
}): Promise<void> {
  const force = TRIGGER.test(a.message);
  const { count } = await a.db
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("conversation_id", a.conversationId);
  const total = count ?? 0;
  const pending = total - a.meta.watermark;
  if (!force && pending < EXTRACT_EVERY) return;

  const turns: ChatTurn[] = [
    ...a.history,
    { role: "user" as const, content: a.message },
    { role: "assistant" as const, content: a.reply },
  ].slice(-Math.max(2, Math.min(16, pending)));

  await extractAndStore({
    db: a.db,
    userId: a.userId,
    conversationId: a.conversationId,
    turns,
    priorSummary: a.meta.priorSummary,
    projects: a.meta.projects,
    knownCore: a.meta.knownCore,
    totalMessages: total,
    force,
  });
}

async function prepare(req: Request): Promise<Prepared> {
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
  const wantedId = typeof requestedId === "string" ? requestedId : null;

  const db = userClient(token);

  const [settingsRes, convoRes] = await Promise.all([
    db
      .from("user_settings")
      .select("primary_provider,primary_model,fallback_provider,fallback_model")
      .eq("user_id", user.id)
      .maybeSingle(),
    wantedId
      ? db.from("conversations").select("id,project_id,message_count,summary,summary_codec").eq("id", wantedId).maybeSingle()
      : Promise.resolve(null),
  ]);
  const config = resolveConfig(settingsRes.data);
  const convo = convoRes?.data ?? null;
  if (wantedId && !convo) throw new HttpError(404, "Conversation not found");
  const priorSummary = convo ? readSummary(convo.summary, convo.summary_codec) : null;

  // Retrieval and history load in parallel. With a summary, fewer raw messages are needed.
  const [memory, historyRes] = await Promise.all([
    buildMemoryContext(db, message, (convo?.project_id as string | null | undefined) ?? null),
    convo
      ? db
          .from("messages")
          .select("role,content")
          .eq("conversation_id", convo.id)
          .order("created_at", { ascending: false })
          .limit(priorSummary ? HISTORY_LIMIT_WITH_SUMMARY : HISTORY_LIMIT)
      : Promise.resolve(null),
  ]);

  let history: ChatTurn[] = [];
  if (historyRes) {
    if (historyRes.error) {
      console.error("[chat] loading history failed:", historyRes.error.message);
      throw new HttpError(500, "Could not load conversation");
    }
    history = (historyRes.data ?? [])
      .filter((r) => r.role === "user" || r.role === "assistant")
      .reverse()
      .map((r) => ({ role: r.role as "user" | "assistant", content: r.content as string }));
  }

  let conversationId: string;
  if (convo) {
    conversationId = convo.id as string;
    if (!convo.project_id && memory.projectId) {
      await db.from("conversations").update({ project_id: memory.projectId }).eq("id", conversationId);
    }
  } else {
    const title = message.replace(/\s+/g, " ").slice(0, 60);
    const { data: created, error } = await db
      .from("conversations")
      .insert({ user_id: user.id, title, model: config.primary.model, project_id: memory.projectId })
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

  const memoryParts: string[] = [];
  if (memory.text) memoryParts.push(memory.text);
  if (priorSummary) memoryParts.push(`Earlier in this conversation: ${priorSummary}`);
  const system =
    memoryParts.length > 0
      ? `${SYSTEM_PROMPT}\n\nLong-term memory (may be outdated; if the user's latest message conflicts with it, the user wins):\n${memoryParts.join("\n")}`
      : SYSTEM_PROMPT;

  const context = buildContext(system, [...history, { role: "user", content: message }]);
  return {
    db,
    userId: user.id,
    conversationId,
    message,
    history,
    context,
    config,
    meta: {
      watermark: (convo?.message_count as number | undefined) ?? 0,
      priorSummary,
      projects: memory.projects,
      knownCore: memory.coreTexts,
    },
  };
}
