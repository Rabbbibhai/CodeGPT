import type { SupabaseClient } from "@supabase/supabase-js";
import { HttpError } from "@/lib/auth";
import type { TaskPatch, TaskRow } from "./types";

const COLS =
  "id,user_id,project_id,conversation_id,goal,status,plan,retry_count,max_retries,result_summary,error_summary,created_at,updated_at,finished_at";

export async function createTask(
  db: SupabaseClient,
  userId: string,
  input: { goal: string; projectId: string | null; conversationId: string | null; maxRetries: number },
): Promise<TaskRow> {
  const { data, error } = await db
    .from("agent_tasks")
    .insert({
      user_id: userId,
      goal: input.goal,
      project_id: input.projectId,
      conversation_id: input.conversationId,
      status: "planning",
      max_retries: input.maxRetries,
    })
    .select(COLS)
    .single();
  if (error || !data) {
    console.error("[agent] creating task failed:", error?.message);
    throw new HttpError(500, "Could not create the task.");
  }
  return data as TaskRow;
}

export async function getTask(db: SupabaseClient, id: string): Promise<TaskRow | null> {
  const { data, error } = await db.from("agent_tasks").select(COLS).eq("id", id).maybeSingle();
  if (error) {
    console.error("[agent] reading task failed:", error.message);
    throw new HttpError(500, "Could not read the task.");
  }
  return (data as TaskRow | null) ?? null;
}

export interface TaskListItem {
  id: string;
  goal: string;
  status: string;
  phase: string | null;
  createdAt: string;
  updatedAt: string;
}

export async function listTasks(db: SupabaseClient, limit = 30): Promise<TaskListItem[]> {
  const { data, error } = await db
    .from("agent_tasks")
    .select("id,goal,status,created_at,updated_at,phase:plan->>phase")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    console.error("[agent] listing tasks failed:", error.message);
    throw new HttpError(500, "Could not list tasks.");
  }
  return (data ?? []).map((r) => ({
    id: r.id as string,
    goal: r.goal as string,
    status: r.status as string,
    phase: (r.phase as string | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  }));
}

/**
 * Writes only if nobody else changed the row since it was read (compares updated_at).
 * Returns the fresh row, or null if the task changed underneath us (for example it was cancelled).
 */
export async function updateTask(db: SupabaseClient, task: TaskRow, patch: TaskPatch): Promise<TaskRow | null> {
  const { data, error } = await db
    .from("agent_tasks")
    .update(patch)
    .eq("id", task.id)
    .eq("updated_at", task.updated_at)
    .select(COLS);
  if (error) {
    console.error("[agent] updating task failed:", error.message);
    throw new Error("Could not save task progress.");
  }
  return (data?.[0] as TaskRow | undefined) ?? null;
}

export async function deleteTask(db: SupabaseClient, id: string): Promise<boolean> {
  const { data, error } = await db.from("agent_tasks").delete().eq("id", id).select("id");
  if (error) {
    console.error("[agent] deleting task failed:", error.message);
    throw new HttpError(500, "Could not delete the task.");
  }
  return (data?.length ?? 0) > 0;
}

export interface EventRow {
  id: number;
  kind: string;
  summary: string;
  at: string;
}

/** Compact one-line events only (500 characters max). Never full logs. Failures never break a task. */
export async function addEvent(db: SupabaseClient, userId: string, taskId: string, kind: string, summary: string): Promise<void> {
  const { error } = await db
    .from("task_events")
    .insert({ user_id: userId, task_id: taskId, kind: kind.slice(0, 40), summary: summary.replace(/\s+/g, " ").slice(0, 500) });
  if (error) console.error("[agent] saving event failed:", error.message);
}

export async function listEvents(db: SupabaseClient, taskId: string, limit = 40): Promise<EventRow[]> {
  const { data } = await db
    .from("task_events")
    .select("id,kind,summary,created_at")
    .eq("task_id", taskId)
    .order("id", { ascending: false })
    .limit(limit);
  return (data ?? [])
    .map((r) => ({ id: r.id as number, kind: r.kind as string, summary: r.summary as string, at: r.created_at as string }))
    .reverse();
}
