export type TaskKind = "android_app" | "web_app" | "custom";

export type Phase =
  | "plan_approval"
  | "generating"
  | "changes_approval"
  | "committing"
  | "building"
  | "fixing"
  | "retry_approval"
  | "verifying"
  | "done";

export type TaskStatus = "planning" | "awaiting_approval" | "running" | "succeeded" | "failed" | "cancelled";

export interface PlannedFile {
  path: string;
  purpose: string;
  done?: boolean;
}

/** Generated but not yet committed. Dropped from the database as soon as the commit succeeds. */
export interface PendingFile {
  path: string;
  content: string;
  executable?: boolean;
}

export interface BuildState {
  attempt: number;
  dispatchedAt?: string;
  dispatchTries?: number;
  runId?: number;
  lastStatus?: string;
  artifactId?: number;
}

/** Stored in agent_tasks.plan (jsonb). The whole state machine lives here, so any step can resume. */
export interface AgentPlan {
  v: 1;
  kind: TaskKind;
  summary: string;
  conventions: string;
  appId?: string;
  repo: { fullName: string | null; name: string; create: boolean; private: boolean; defaultBranch?: string };
  branch: string;
  files: PlannedFile[];
  pending: PendingFile[];
  overwrites?: string[];
  phase: Phase;
  build: BuildState;
  commits: string[];
  committedPaths: string[];
  prNumber?: number;
  errorCount?: number;
  /** How many more fix attempts each "keep trying" approval grants. */
  retryRound?: number;
  lockUntil?: number;
}

export interface TaskRow {
  id: string;
  user_id: string;
  project_id: string | null;
  conversation_id: string | null;
  goal: string;
  status: TaskStatus;
  plan: AgentPlan | null;
  retry_count: number;
  max_retries: number;
  result_summary: string | null;
  error_summary: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export type TaskPatch = Partial<
  Pick<TaskRow, "status" | "plan" | "retry_count" | "max_retries" | "result_summary" | "error_summary" | "finished_at">
>;

export interface StepOutcome {
  next: "continue" | "wait" | "approval" | "done";
  retryAfterSec?: number;
}
