import type { SupabaseClient } from "@supabase/supabase-js";
import { routeChat, type RouteConfig } from "@/lib/ai/router";
import type { ChatTurn } from "@/lib/ai/types";
import { pack, toBytea } from "./codec";
import type { ProjectRef } from "./retrieve";
import { containsSecret, redact } from "./redact";
import { pruneMemories, updateProjectMemory, upsertMemory } from "./store";
import { clamp } from "./text";
import { LIST_FIELDS, MEM_KINDS, TEXT_FIELDS, type ListField, type MemKind, type ProjectOps, type TextField } from "./types";

// A cheaper, separate model so memory upkeep doesn't eat into the main chat quota.
const EXTRACTION_CONFIG: RouteConfig = {
  primary: { provider: "gemini", model: "gemini-2.5-flash-lite" },
  fallback: { provider: "groq", model: "openai/gpt-oss-20b" },
};

const SYSTEM = `You maintain a compact long-term memory for a coding assistant. Read the conversation excerpt and reply with ONLY one JSON object, no prose and no code fences:
{"summary":string,"core":[{"text":string,"subject":string,"kind":"pref|instruction|stack|fact"}],"archive":[{"text":string,"subject":string,"tags":[string],"importance":3}],"projects":[{"name":string,"set":{"stack":string,"arch":string,"status":string,"deploy":string,"repo":string},"add":{"decisions":[string],"done":[string],"todo":[string],"errors":[string],"files":[string]},"remove":{"todo":[string],"errors":[string]}}]}
Rules:
- summary: update the existing summary with what happened since. Max 500 characters.
- core: at most 3 durable facts about the user that apply to any project (preferred languages, workflow, standing instructions). "subject" is a short snake_case key for the topic (for example preferred_language) so a newer value replaces an older one.
- archive: at most 5 useful facts or decisions from this conversation, as short self-contained sentences. importance is 1 to 5.
- projects: only for names in the known project list. Omit fields with nothing new.
  - set.stack: the languages, frameworks and libraries the project uses, as one short phrase (for example "Kotlin, Room, Hilt, Flask backend"). Always put technologies here, not in decisions.
  - set.status: one line on the project's current state. set.arch: how it is structured. set.deploy: where it is deployed. set.repo: owner/repo.
  - add.decisions: design choices that were made. add.todo: pending tasks. add.done: finished tasks. add.errors: known problems. add.files: important file paths.
  - remove.todo or remove.errors: items that are now finished or fixed.
- Keep repository names (owner/repo), file paths and identifiers exactly as written.
- Never include API keys, tokens, passwords or other secrets.
- Only record what the user said or what was clearly confirmed. If unsure, leave it out. Use empty arrays when there is nothing to record.`;

const lastRun = new Map<string, number>();
const MIN_GAP_MS = 30_000;

async function completeText(messages: ChatTurn[]): Promise<string> {
  let text = "";
  for await (const ev of routeChat(EXTRACTION_CONFIG, messages)) {
    if (ev.type === "delta") text += ev.text;
  }
  return text;
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/```(?:json)?/gi, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown, max: number): string =>
  typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strArr = (v: unknown, maxItems: number, maxLen: number): string[] =>
  arr(v).map((x) => str(x, maxLen)).filter(Boolean).slice(0, maxItems);
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function toOps(raw: Record<string, unknown>): ProjectOps {
  const ops: ProjectOps = {};
  const set = obj(raw.set);
  const add = obj(raw.add);
  const remove = obj(raw.remove);
  const setOut: Partial<Record<TextField, string>> = {};
  for (const f of TEXT_FIELDS) {
    const v = str(set[f], 200);
    if (v) setOut[f] = v;
  }
  const addOut: Partial<Record<ListField, string[]>> = {};
  const removeOut: Partial<Record<ListField, string[]>> = {};
  for (const f of LIST_FIELDS) {
    const a = strArr(add[f], 5, 200);
    const r = strArr(remove[f], 5, 200);
    if (a.length) addOut[f] = a;
    if (r.length) removeOut[f] = r;
  }
  ops.set = setOut;
  ops.add = addOut;
  ops.remove = removeOut;
  return ops;
}

export interface ExtractArgs {
  db: SupabaseClient;
  userId: string;
  conversationId: string;
  turns: ChatTurn[];
  priorSummary: string | null;
  projects: ProjectRef[];
  knownCore: string[];
  totalMessages: number;
  force: boolean;
}

/** Summarizes the conversation and stores new facts. Failures are logged and never affect chat. */
export async function extractAndStore(a: ExtractArgs): Promise<void> {
  const now = Date.now();
  if (!a.force && now - (lastRun.get(a.userId) ?? 0) < MIN_GAP_MS) return;
  lastRun.set(a.userId, now);

  // The watermark always advances, so a failed attempt can't retry on every message.
  const advanceWatermark = async (summaryBlob?: { data: Buffer; codec: number }) => {
    await a.db
      .from("conversations")
      .update({
        message_count: a.totalMessages,
        ...(summaryBlob ? { summary: toBytea(summaryBlob.data), summary_codec: summaryBlob.codec } : {}),
      })
      .eq("id", a.conversationId);
  };

  try {
    const transcript = a.turns
      .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${redact(t.content).slice(0, 1200)}`)
      .join("\n\n");
    const prompt =
      `Existing summary: ${a.priorSummary ?? "(none)"}\n` +
      `Known projects: ${a.projects.map((p) => p.name).join(", ") || "(none)"}\n` +
      `Already stored about the user (do not repeat): ${a.knownCore.join(" | ") || "(nothing)"}\n\n` +
      `Conversation excerpt:\n${transcript}`;

    const raw = await completeText([
      { role: "system", content: SYSTEM },
      { role: "user", content: prompt },
    ]);
    const parsed = parseJsonObject(raw);
    if (!parsed) {
      console.error("[memory] extractor returned no JSON");
      await advanceWatermark();
      return;
    }

    const summary = str(parsed.summary, 600);
    const summaryBlob = summary && !containsSecret(summary) ? pack({ s: summary }) : undefined;

    for (const item of arr(parsed.core).slice(0, 3).map(obj)) {
      const kind = MEM_KINDS.includes(item.kind as MemKind) ? (item.kind as MemKind) : "fact";
      await upsertMemory(a.db, a.userId, {
        layer: "core",
        text: str(item.text, 300),
        subject: str(item.subject, 40),
        kind,
        importance: 4,
        conversationId: a.conversationId,
      });
    }
    for (const item of arr(parsed.archive).slice(0, 5).map(obj)) {
      await upsertMemory(a.db, a.userId, {
        layer: "archive",
        text: str(item.text, 300),
        subject: str(item.subject, 40),
        kind: "note",
        tags: strArr(item.tags, 6, 24),
        importance: clamp(Math.round(Number(item.importance) || 3), 1, 5),
        conversationId: a.conversationId,
      });
    }
    for (const entry of arr(parsed.projects).slice(0, 3).map(obj)) {
      const name = str(entry.name, 80).toLowerCase();
      const project = a.projects.find((p) => p.name.toLowerCase() === name);
      if (project) await updateProjectMemory(a.db, a.userId, project.id, toOps(entry));
    }

    await advanceWatermark(summaryBlob);
    await pruneMemories(a.db);
  } catch (e) {
    console.error("[memory] extraction failed:", e instanceof Error ? e.message : e);
    await advanceWatermark().catch(() => undefined);
  }
}
