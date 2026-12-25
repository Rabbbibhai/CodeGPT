import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Account-level audit trail (task_id is null). Records what was changed, never secrets or full SQL results.
 * A failure to write the audit entry is logged but never blocks the action.
 */
export async function audit(db: SupabaseClient, userId: string, summary: string): Promise<void> {
  const { error } = await db
    .from("task_events")
    .insert({ user_id: userId, task_id: null, kind: "audit", summary: summary.replace(/\s+/g, " ").slice(0, 500) });
  if (error) console.error("[audit] could not save entry:", error.message);
}
