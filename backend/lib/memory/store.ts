import type { SupabaseClient } from "@supabase/supabase-js";
import { factHash, fromBytea, pack, toBytea, unpack } from "./codec";
import { applyOps, emptyProject } from "./projectMem";
import { containsSecret } from "./redact";
import { clamp, keywords, slug } from "./text";
import type { MemKind, MemLayer, MemPayload, MemoryRecord, ProjectMem, ProjectOps } from "./types";

const SELECT = "id,layer,payload,codec,tags,importance,updated_at";
export const MAX_CORE = 30;
export const MAX_ARCHIVE = 400;
const MAX_TEXT = 300;

interface MemRow {
  id: string;
  layer: string;
  payload: string;
  codec: number;
  tags: string[];
  importance: number;
  updated_at: string;
}

export function toRecord(row: MemRow): MemoryRecord | null {
  try {
    const p = unpack<MemPayload>(fromBytea(row.payload), row.codec);
    if (!p || typeof p.t !== "string") return null;
    return {
      id: row.id,
      layer: row.layer as MemLayer,
      kind: p.k ?? "note",
      text: p.t,
      subject: p.s ?? null,
      importance: row.importance,
      updatedAt: row.updated_at,
    };
  } catch {
    return null;
  }
}

function buildTags(text: string, extra: string[] | undefined, subject: string | undefined): string[] {
  const tags = new Set<string>();
  if (subject) tags.add(`s:${subject}`);
  for (const t of extra ?? []) {
    const clean = t.toLowerCase().trim().slice(0, 24);
    if (clean.length >= 3) tags.add(clean);
  }
  for (const k of keywords(text)) tags.add(k);
  return [...tags].slice(0, 14);
}

export interface NewMemory {
  layer: MemLayer;
  text: string;
  kind: MemKind;
  subject?: string;
  tags?: string[];
  importance?: number;
  conversationId?: string;
}

/**
 * Saves one memory. Identical facts collapse into one row (same hash). If the memory has a subject,
 * older active memories on the same subject are marked superseded, so newer information wins.
 */
export async function upsertMemory(db: SupabaseClient, userId: string, m: NewMemory): Promise<string | null> {
  const text = m.text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  if (text.length < 4 || containsSecret(text)) return null;

  const subject = m.subject ? slug(m.subject) || undefined : undefined;
  const payload: MemPayload = { k: m.kind, t: text, ...(subject ? { s: subject } : {}) };
  const packed = pack(payload);

  const { data, error } = await db
    .from("compact_memories")
    .upsert(
      {
        user_id: userId,
        layer: m.layer,
        conversation_id: m.conversationId ?? null,
        fact_hash: toBytea(factHash(text)),
        payload: toBytea(packed.data),
        codec: packed.codec,
        tags: buildTags(text, m.tags, subject),
        importance: clamp(Math.round(m.importance ?? 3), 1, 5),
        superseded_by: null,
      },
      { onConflict: "user_id,layer,fact_hash" },
    )
    .select("id")
    .single();
  if (error || !data) {
    console.error("[memory] upsert failed:", error?.message);
    return null;
  }

  if (subject) {
    await db
      .from("compact_memories")
      .update({ superseded_by: data.id })
      .eq("layer", m.layer)
      .contains("tags", [`s:${subject}`])
      .is("superseded_by", null)
      .neq("id", data.id);
  }
  return data.id as string;
}

export async function loadCore(db: SupabaseClient): Promise<MemoryRecord[]> {
  const { data } = await db
    .from("compact_memories")
    .select(SELECT)
    .eq("layer", "core")
    .is("superseded_by", null)
    .order("importance", { ascending: false })
    .order("updated_at", { ascending: false })
    .limit(MAX_CORE);
  return (data ?? []).map((r) => toRecord(r as MemRow)).filter((r): r is MemoryRecord => r !== null);
}

/** Archive lookup by keyword overlap on the GIN-indexed tags column. Never loads the whole archive. */
export async function searchArchive(db: SupabaseClient, words: string[], limit = 8): Promise<MemoryRecord[]> {
  if (words.length === 0) return [];
  const { data } = await db
    .from("compact_memories")
    .select(SELECT)
    .eq("layer", "archive")
    .is("superseded_by", null)
    .overlaps("tags", words)
    .order("importance", { ascending: false })
    .order("updated_at", { ascending: false })
    .limit(limit);
  return (data ?? []).map((r) => toRecord(r as MemRow)).filter((r): r is MemoryRecord => r !== null);
}

export async function listMemories(db: SupabaseClient): Promise<MemoryRecord[]> {
  const { data } = await db
    .from("compact_memories")
    .select(SELECT)
    .is("superseded_by", null)
    .order("layer", { ascending: true })
    .order("importance", { ascending: false })
    .order("updated_at", { ascending: false })
    .limit(MAX_CORE + 200);
  return (data ?? []).map((r) => toRecord(r as MemRow)).filter((r): r is MemoryRecord => r !== null);
}

export type EditResult = "ok" | "not_found" | "duplicate" | "invalid";

export async function updateMemoryText(db: SupabaseClient, id: string, rawText: string): Promise<EditResult> {
  const text = rawText.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  if (text.length < 4 || containsSecret(text)) return "invalid";

  const { data: row } = await db.from("compact_memories").select(SELECT).eq("id", id).maybeSingle();
  if (!row) return "not_found";
  const record = toRecord(row as MemRow);
  if (!record) return "not_found";

  const subject = record.subject ?? undefined;
  const packed = pack({ k: record.kind, t: text, ...(subject ? { s: subject } : {}) } satisfies MemPayload);
  const { error } = await db
    .from("compact_memories")
    .update({
      fact_hash: toBytea(factHash(text)),
      payload: toBytea(packed.data),
      codec: packed.codec,
      tags: buildTags(text, undefined, subject),
    })
    .eq("id", id);
  if (error?.code === "23505") return "duplicate";
  if (error) {
    console.error("[memory] edit failed:", error.message);
    return "invalid";
  }
  return "ok";
}

/** Deletes a memory and the older versions it superseded, so deleting never resurrects stale facts. */
export async function deleteMemory(db: SupabaseClient, id: string): Promise<boolean> {
  await db.from("compact_memories").delete().eq("superseded_by", id);
  const { data, error } = await db.from("compact_memories").delete().eq("id", id).select("id");
  if (error) console.error("[memory] delete failed:", error.message);
  return (data?.length ?? 0) > 0;
}

async function pruneLayer(db: SupabaseClient, layer: MemLayer, max: number): Promise<void> {
  const { count } = await db
    .from("compact_memories")
    .select("id", { count: "exact", head: true })
    .eq("layer", layer)
    .is("superseded_by", null);
  if (!count || count <= max) return;
  const { data } = await db
    .from("compact_memories")
    .select("id")
    .eq("layer", layer)
    .is("superseded_by", null)
    .order("importance", { ascending: true })
    .order("updated_at", { ascending: true })
    .limit(count - max);
  const ids = (data ?? []).map((r) => r.id as string);
  if (ids.length > 0) await db.from("compact_memories").delete().in("id", ids);
}

/** Keeps the database small: caps each layer and drops old superseded versions. */
export async function pruneMemories(db: SupabaseClient): Promise<void> {
  await pruneLayer(db, "core", MAX_CORE);
  await pruneLayer(db, "archive", MAX_ARCHIVE);
  const cutoff = new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString();
  await db.from("compact_memories").delete().not("superseded_by", "is", null).lt("updated_at", cutoff);
}

// ---------- project memory ----------

export async function getProjectMemory(
  db: SupabaseClient,
  projectId: string,
): Promise<{ mem: ProjectMem; version: number } | null> {
  const { data } = await db
    .from("project_memories")
    .select("payload,codec,version")
    .eq("project_id", projectId)
    .maybeSingle();
  if (!data) return null;
  try {
    const mem = unpack<ProjectMem>(fromBytea(data.payload), data.codec as number);
    return { mem: { ...emptyProject(), ...mem }, version: data.version as number };
  } catch {
    return null;
  }
}

export async function updateProjectMemory(
  db: SupabaseClient,
  userId: string,
  projectId: string,
  ops: ProjectOps,
): Promise<void> {
  const existing = await getProjectMemory(db, projectId);
  const next = applyOps(existing?.mem ?? emptyProject(), ops);
  const packed = pack(next);
  const { error } = await db.from("project_memories").upsert(
    {
      project_id: projectId,
      user_id: userId,
      payload: toBytea(packed.data),
      codec: packed.codec,
      version: (existing?.version ?? 0) + 1,
    },
    { onConflict: "project_id" },
  );
  if (error) console.error("[memory] project memory save failed:", error.message);
}

export async function listProjectMemories(
  db: SupabaseClient,
): Promise<{ id: string; name: string; memory: ProjectMem | null }[]> {
  const [{ data: projects }, { data: memories }] = await Promise.all([
    db.from("projects").select("id,name").eq("status", "active").order("name").limit(50),
    db.from("project_memories").select("project_id,payload,codec").limit(50),
  ]);
  const byProject = new Map<string, ProjectMem>();
  for (const row of memories ?? []) {
    try {
      const mem = unpack<ProjectMem>(fromBytea(row.payload), row.codec as number);
      byProject.set(row.project_id as string, { ...emptyProject(), ...mem });
    } catch {
      // skip unreadable blobs
    }
  }
  return (projects ?? []).map((p) => ({
    id: p.id as string,
    name: p.name as string,
    memory: byProject.get(p.id as string) ?? null,
  }));
}
