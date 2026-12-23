import type { EventRow } from "./store";
import type { AgentPlan, Phase, StepOutcome, TaskRow } from "./types";

interface StepDef {
  key: Phase;
  title: string;
  detail: string;
}

function stepDefs(plan: AgentPlan, task: TaskRow): StepDef[] {
  const written = plan.files.filter((f) => f.done).length;
  const defs: StepDef[] = [
    { key: "plan_approval", title: "Approve the plan", detail: plan.summary },
    { key: "generating", title: `Write ${plan.files.length} file(s)`, detail: `${written} of ${plan.files.length} written` },
    { key: "changes_approval", title: "Review and approve the changes", detail: "Nothing is committed until you approve." },
    {
      key: "committing",
      title: plan.repo.create ? "Create the repository and commit" : `Commit to ${plan.branch}`,
      detail: plan.repo.fullName ?? plan.repo.name,
    },
  ];
  if (plan.kind !== "custom") {
    defs.push({ key: "building", title: "Build on GitHub Actions", detail: `Attempt ${plan.build.attempt}` });
    defs.push({
      key: "fixing",
      title: `Fix build failures (${task.retry_count} used, limit ${task.max_retries})`,
      detail:
        plan.phase === "retry_approval"
          ? "Waiting for you to decide whether to keep trying."
          : `${task.retry_count} fix attempt(s) used`,
    });
  }
  defs.push({ key: "verifying", title: "Verify the result", detail: "Checks the build and the artifact on GitHub." });
  return defs;
}

function currentIndex(defs: StepDef[], plan: AgentPlan, task: TaskRow): number {
  if (task.status === "succeeded") return defs.length;
  const indexOf = (phase: Phase) => defs.findIndex((d) => d.key === phase);
  // The retry question is part of the fix step.
  const phase: Phase = plan.phase === "retry_approval" ? "fixing" : plan.phase;
  if (phase !== "done") return Math.max(0, indexOf(phase));
  // A failed task has phase "done"; work out where it stopped from what already happened.
  if (plan.commits.length > 0) return Math.max(0, indexOf(plan.kind === "custom" ? "verifying" : "building"));
  if (plan.files.every((f) => f.done)) return Math.max(0, indexOf("committing"));
  return Math.max(0, indexOf("generating"));
}

export function toView(task: TaskRow, events: EventRow[], outcome?: StepOutcome) {
  const plan = task.plan;
  const stopped = task.status === "failed" || task.status === "cancelled";

  let steps: { title: string; detail: string; state: "done" | "active" | "pending" | "stopped" }[] = [];
  if (plan) {
    const defs = stepDefs(plan, task);
    const current = currentIndex(defs, plan, task);
    steps = defs.map((d, i) => ({
      title: d.title,
      detail: d.detail,
      state: i < current ? "done" : i === current ? (stopped ? "stopped" : "active") : "pending",
    }));
  }

  return {
    id: task.id,
    goal: task.goal,
    status: task.status,
    phase: plan?.phase ?? null,
    kind: plan?.kind ?? null,
    summary: plan?.summary ?? null,
    repo: plan ? { fullName: plan.repo.fullName, name: plan.repo.name, create: plan.repo.create, private: plan.repo.private } : null,
    branch: plan?.branch ?? null,
    steps,
    files: plan ? plan.files.map((f) => ({ path: f.path, purpose: f.purpose, done: Boolean(f.done) })) : [],
    pendingFiles: plan ? plan.pending.map((f) => ({ path: f.path, chars: f.content.length })) : [],
    overwrites: plan?.overwrites ?? [],
    build: plan ? { runId: plan.build.runId ?? null, artifactId: plan.build.artifactId ?? null } : null,
    attempt: plan?.build.attempt ?? 1,
    retryCount: task.retry_count,
    maxRetries: task.max_retries,
    retryRound: plan?.retryRound ?? 3,
    resultSummary: task.result_summary,
    errorSummary: task.error_summary,
    events,
    next: outcome?.next ?? null,
    retryAfterSec: outcome?.retryAfterSec ?? null,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
    finishedAt: task.finished_at,
  };
}
