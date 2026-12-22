import type { SupabaseClient } from "@supabase/supabase-js";
import type { RouteConfig } from "@/lib/ai/router";
import { ProviderError } from "@/lib/ai/types";
import { HttpError } from "@/lib/auth";
import { gh, GitHubError } from "@/lib/github/api";
import * as ghops from "@/lib/github/ops";
import { buildMemoryContext } from "@/lib/memory/retrieve";
import { updateProjectMemory } from "@/lib/memory/store";
import type { ProjectOps } from "@/lib/memory/types";
import { complete, parseFiles } from "./llm";
import { createPlan } from "./planner";
import { addEvent, createTask, getTask, updateTask } from "./store";
import {
  ANDROID_CONSTRAINTS,
  ANDROID_GITIGNORE,
  ARTIFACT_NAME,
  NODE_GITIGNORE,
  WEB_CONSTRAINTS,
  WORKFLOW_FILE,
  WORKFLOW_PATH,
  workflowFor,
} from "./templates";
import type { AgentPlan, PlannedFile, StepOutcome, TaskPatch, TaskRow } from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = Record<string, any>;

export interface AgentCtx {
  db: SupabaseClient;
  userId: string;
  token: string;
  config: RouteConfig;
}

/** An error that retrying cannot fix. */
class FatalError extends Error {}

const GEN_BATCH = 5;
const MAX_PENDING_CHARS = 400_000;
const LOCK_MS = 58_000;
const MAX_ERRORS = 3;
const BUILD_TIMEOUT_MS = 40 * 60_000;
/** Even with repeated approvals, a task never makes more than this many automatic fixes. */
const HARD_RETRY_CAP = 15;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const nowIso = () => new Date().toISOString();
const note = (ctx: AgentCtx, task: TaskRow, kind: string, summary: string) =>
  addEvent(ctx.db, ctx.userId, task.id, kind, summary);

function repoParts(plan: AgentPlan): [string, string] {
  const full = plan.repo.fullName;
  if (!full || !full.includes("/")) throw new FatalError("The repository is not set.");
  const [owner, repo] = full.split("/");
  return [owner, repo];
}

function failPlan(plan: AgentPlan, patch: TaskPatch, message: string): void {
  plan.phase = "done";
  plan.pending = [];
  patch.status = "failed";
  patch.error_summary = message.slice(0, 900);
  patch.finished_at = nowIso();
}

function describeError(e: unknown): { message: string; fatal: boolean; waitSec: number } {
  if (e instanceof FatalError) return { message: e.message, fatal: true, waitSec: 0 };
  if (e instanceof GitHubError) {
    if (e.kind === "auth") return { message: e.message, fatal: true, waitSec: 0 };
    return { message: e.message, fatal: false, waitSec: e.kind === "rate_limit" ? 45 : 5 };
  }
  if (e instanceof ProviderError) {
    const message =
      e.kind === "rate_limit"
        ? "The AI providers are rate limited right now."
        : e.kind === "auth"
          ? "An AI provider key is missing or was rejected."
          : "The AI provider is temporarily unavailable.";
    return { message, fatal: e.kind === "auth", waitSec: e.kind === "rate_limit" ? 45 : 8 };
  }
  return { message: e instanceof Error ? e.message.slice(0, 200) : "Unexpected error.", fatal: false, waitSec: 5 };
}

// ---------------------------------------------------------------- entry points

export async function startTask(
  ctx: AgentCtx,
  input: { goal: string; projectId: string | null; conversationId: string | null; maxRetries: number },
): Promise<TaskRow> {
  const [repos, memory] = await Promise.all([ghops.listRepos(ctx.token), buildMemoryContext(ctx.db, input.goal, input.projectId)]);
  const task = await createTask(ctx.db, ctx.userId, { ...input, projectId: input.projectId ?? memory.projectId });
  try {
    const plan = await createPlan({
      config: ctx.config,
      goal: input.goal,
      memoryText: memory.text,
      repos: repos.map((r) => ({ fullName: r.fullName, description: r.description, defaultBranch: r.defaultBranch })),
    });
    // Each "keep trying" approval later grants this many more fix attempts (at least 1).
    plan.retryRound = Math.max(1, input.maxRetries);
    const saved = await updateTask(ctx.db, task, { plan, status: "awaiting_approval" });
    if (!saved) throw new Error("The task changed while it was being planned.");
    await note(ctx, saved, "plan", `Plan ready: ${plan.summary}`);
    return saved;
  } catch (e) {
    const { message } = describeError(e);
    await updateTask(ctx.db, task, { status: "failed", error_summary: message.slice(0, 900), finished_at: nowIso() }).catch(() => null);
    await note(ctx, task, "error", `Planning failed: ${message}`);
    throw new HttpError(502, `Could not plan this task: ${message}`);
  }
}

export type Gate = "plan" | "changes" | "retry";

export async function approve(ctx: AgentCtx, task: TaskRow, gate: Gate): Promise<TaskRow> {
  const plan = task.plan;
  if (!plan || task.status !== "awaiting_approval") throw new HttpError(409, "This task is not waiting for approval.");
  const expected = gate === "plan" ? "plan_approval" : gate === "changes" ? "changes_approval" : "retry_approval";
  if (plan.phase !== expected) throw new HttpError(409, "This approval is no longer needed.");

  const next = structuredClone(plan);
  const patch: TaskPatch = { status: "running" };
  let message: string;
  if (gate === "plan") {
    next.phase = "generating";
    message = "Plan approved.";
  } else if (gate === "changes") {
    next.phase = "committing";
    message = "Changes approved. Committing to GitHub.";
  } else {
    const granted = Math.min(task.max_retries + (plan.retryRound ?? 3), HARD_RETRY_CAP);
    if (granted <= task.retry_count) {
      throw new HttpError(409, `The maximum of ${HARD_RETRY_CAP} automatic fix attempts has been reached.`);
    }
    next.phase = "fixing";
    next.errorCount = 0;
    patch.max_retries = granted;
    message = `Continuing: ${granted - task.retry_count} more fix attempt(s) allowed.`;
  }
  patch.plan = next;

  const saved = await updateTask(ctx.db, task, patch);
  if (!saved) throw new HttpError(409, "The task changed. Reload it and try again.");
  await note(ctx, task, "approval", message);
  return saved;
}

export async function cancel(ctx: AgentCtx, input: TaskRow): Promise<TaskRow> {
  let task: TaskRow | null = input;
  for (let attempt = 0; attempt < 2 && task; attempt++) {
    if (task.status === "succeeded" || task.status === "failed" || task.status === "cancelled") {
      throw new HttpError(409, "This task has already finished.");
    }
    const plan = task.plan ? structuredClone(task.plan) : null;
    if (plan) {
      plan.pending = [];
      plan.lockUntil = undefined;
    }
    const saved = await updateTask(ctx.db, task, { status: "cancelled", plan, finished_at: nowIso() });
    if (saved) {
      // Best effort: stop a build that is still running on GitHub.
      if (plan?.build.runId && plan.phase === "building" && plan.repo.fullName) {
        const [owner, repo] = plan.repo.fullName.split("/");
        await gh(ctx.token, `/repos/${owner}/${repo}/actions/runs/${plan.build.runId}/cancel`, { method: "POST" }).catch(() => undefined);
      }
      await note(ctx, saved, "cancel", "Stopped by you.");
      return saved;
    }
    task = await getTask(ctx.db, input.id); // changed underneath us (a step was saving); try once more
  }
  throw new HttpError(409, "The task changed. Reload it and try again.");
}

// ---------------------------------------------------------------- stepping

export async function runStep(ctx: AgentCtx, input: TaskRow): Promise<{ task: TaskRow; outcome: StepOutcome }> {
  let task = input;
  if (task.status === "succeeded" || task.status === "failed" || task.status === "cancelled") {
    return { task, outcome: { next: "done" } };
  }
  if (task.status !== "running" || !task.plan) return { task, outcome: { next: "approval" } };
  if (task.plan.lockUntil && task.plan.lockUntil > Date.now()) return { task, outcome: { next: "wait", retryAfterSec: 3 } };

  // Take the lock. Only one step may run at a time, so a double tap can never commit twice.
  const locking = structuredClone(task.plan);
  locking.lockUntil = Date.now() + LOCK_MS;
  const locked = await updateTask(ctx.db, task, { plan: locking });
  if (!locked || !locked.plan) return { task, outcome: { next: "wait", retryAfterSec: 3 } };
  task = locked;

  const plan = structuredClone(task.plan as AgentPlan);
  const patch: TaskPatch = {};
  let outcome: StepOutcome;
  try {
    outcome = await runPhase(ctx, task, plan, patch);
    plan.errorCount = 0;
  } catch (e) {
    const { message, fatal, waitSec } = describeError(e);
    await note(ctx, task, "error", message);
    plan.errorCount = (plan.errorCount ?? 0) + 1;
    if (fatal || plan.errorCount >= MAX_ERRORS) {
      failPlan(plan, patch, message);
      outcome = { next: "done" };
    } else {
      outcome = { next: "wait", retryAfterSec: waitSec };
    }
  }

  plan.lockUntil = undefined;
  patch.plan = plan;
  const saved = await updateTask(ctx.db, task, patch);
  if (!saved) {
    // The task was cancelled or changed while this step ran.
    const current = (await getTask(ctx.db, task.id)) ?? task;
    return { task: current, outcome: current.status === "running" ? { next: "wait", retryAfterSec: 3 } : { next: "done" } };
  }
  if (saved.status === "succeeded" || saved.status === "failed") await recordOutcome(ctx, saved, plan);
  return { task: saved, outcome };
}

async function runPhase(ctx: AgentCtx, task: TaskRow, plan: AgentPlan, patch: TaskPatch): Promise<StepOutcome> {
  switch (plan.phase) {
    case "generating":
      return generate(ctx, task, plan, patch);
    case "committing":
      return commit(ctx, task, plan, patch);
    case "building":
      return build(ctx, task, plan, patch);
    case "fixing":
      return fix(ctx, task, plan, patch);
    case "verifying":
      return verify(ctx, task, plan, patch);
    default:
      throw new FatalError(`The task is in an unexpected state (${plan.phase}).`);
  }
}

/** Records the result in project memory so JARVIS remembers what happened. Never affects the task. */
async function recordOutcome(ctx: AgentCtx, task: TaskRow, plan: AgentPlan): Promise<void> {
  if (!task.project_id) return;
  try {
    if (plan.repo.fullName) {
      await ctx.db.from("projects").update({ repo_full_name: plan.repo.fullName }).eq("id", task.project_id).is("repo_full_name", null);
    }
    const ops: ProjectOps =
      task.status === "succeeded"
        ? { set: plan.repo.fullName ? { repo: plan.repo.fullName } : {}, add: { done: [plan.summary.slice(0, 180)] } }
        : { add: { errors: [(task.error_summary ?? "Task failed").slice(0, 180)] } };
    await updateProjectMemory(ctx.db, ctx.userId, task.project_id, ops);
  } catch (e) {
    console.error("[agent] recording outcome in memory failed:", e instanceof Error ? e.message : e);
  }
}

// ---------------------------------------------------------------- generating

function genSystem(plan: AgentPlan): string {
  const base =
    "You are the code generation module of JARVIS. Write complete, working files for the project described. " +
    "Output ONLY file blocks in exactly this format and nothing else:\n" +
    "===FILE: relative/path.ext===\n<entire file content>\n===END===\n" +
    'Rules: write every requested file in full. No placeholders, no "rest unchanged", no ellipses, no commentary. ' +
    "Do not wrap file content in markdown fences. Never include API keys or other secrets. " +
    "Paths use forward slashes with no leading slash.";
  if (plan.kind === "android_app") return `${base}\n\n${ANDROID_CONSTRAINTS}`;
  if (plan.kind === "web_app") return `${base}\n\n${WEB_CONSTRAINTS}`;
  return base;
}

function genPrompt(plan: AgentPlan, batch: PlannedFile[]): string {
  const all = plan.files.map((f) => `- ${f.path}: ${f.purpose}`).join("\n");
  let budget = 12_000;
  const written: string[] = [];
  for (const f of [...plan.pending].reverse()) {
    const excerpt = f.content.slice(0, 1200);
    if (excerpt.length > budget) break;
    budget -= excerpt.length;
    written.push(`### ${f.path}\n${excerpt}`);
  }
  return [
    `Project: ${plan.summary}`,
    plan.conventions ? `Conventions: ${plan.conventions}` : "",
    plan.appId ? `Application id: ${plan.appId}` : "",
    `All planned files:\n${all}`,
    written.length > 0 ? `Files already written (for consistency, do not rewrite them):\n${written.join("\n\n")}` : "",
    `Write these files now:\n${batch.map((f) => `- ${f.path}: ${f.purpose}`).join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function generate(ctx: AgentCtx, task: TaskRow, plan: AgentPlan, patch: TaskPatch): Promise<StepOutcome> {
  const todo = plan.files.filter((f) => !f.done);
  if (todo.length === 0) return finishGeneration(ctx, task, plan, patch);

  const batch = todo.slice(0, GEN_BATCH);
  const raw = await complete(ctx.config, [
    { role: "system", content: genSystem(plan) },
    { role: "user", content: genPrompt(plan, batch) },
  ]);
  const parsed = parseFiles(raw, batch.length);
  const wanted = new Set(batch.map((f) => f.path));
  const accepted: string[] = [];
  for (const file of parsed.files) {
    if (!wanted.has(file.path) || plan.pending.some((p) => p.path === file.path)) continue;
    plan.pending.push(file);
    const planned = plan.files.find((f) => f.path === file.path);
    if (planned) planned.done = true;
    accepted.push(file.path);
  }
  if (plan.pending.reduce((n, f) => n + f.content.length, 0) > MAX_PENDING_CHARS) {
    throw new FatalError("The generated project is too large. Try a smaller scope.");
  }
  if (accepted.length === 0) {
    const why = parsed.rejected.length > 0 ? ` Rejected: ${parsed.rejected.slice(0, 3).join(", ")}.` : "";
    throw new Error(`The model returned no usable files for this batch.${why}`);
  }
  await note(ctx, task, "generate", `Wrote ${accepted.length} file(s): ${accepted.join(", ")}`);
  if (plan.files.every((f) => f.done)) return finishGeneration(ctx, task, plan, patch);
  return { next: "continue" };
}

async function findOverwrites(token: string, plan: AgentPlan): Promise<string[]> {
  if (plan.repo.create || !plan.repo.fullName) return [];
  const [owner, repo] = plan.repo.fullName.split("/");
  const ref = plan.repo.defaultBranch ?? "main";
  try {
    const tree = await gh<J>(token, `/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}`, { query: { recursive: "1" } });
    const existing = new Set<string>(((tree.tree as J[]) ?? []).filter((t) => t.type === "blob").map((t) => t.path as string));
    return plan.pending.map((f) => f.path).filter((p) => existing.has(p));
  } catch {
    return [];
  }
}

async function finishGeneration(ctx: AgentCtx, task: TaskRow, plan: AgentPlan, patch: TaskPatch): Promise<StepOutcome> {
  const workflow = workflowFor(plan.kind);
  if (workflow && !plan.pending.some((f) => f.path === WORKFLOW_PATH)) {
    plan.pending.push({ path: WORKFLOW_PATH, content: workflow });
  }
  if (plan.kind === "android_app" && !plan.pending.some((f) => f.path === ".gitignore")) {
    plan.pending.push({ path: ".gitignore", content: ANDROID_GITIGNORE });
  }
  if (plan.kind === "web_app" && !plan.pending.some((f) => f.path === ".gitignore")) {
    plan.pending.push({ path: ".gitignore", content: NODE_GITIGNORE });
  }
  plan.overwrites = await findOverwrites(ctx.token, plan);
  plan.phase = "changes_approval";
  patch.status = "awaiting_approval";
  const warn = plan.overwrites.length > 0 ? ` ${plan.overwrites.length} existing file(s) would be overwritten.` : "";
  await note(ctx, task, "approval", `${plan.pending.length} file(s) ready for your review.${warn}`);
  return { next: "approval" };
}

// ---------------------------------------------------------------- committing

async function commitWithRetry(
  token: string,
  owner: string,
  repo: string,
  input: Parameters<typeof ghops.commitFiles>[3],
): Promise<{ commitSha: string; filesChanged: number }> {
  for (let i = 0; ; i++) {
    try {
      return await ghops.commitFiles(token, owner, repo, input);
    } catch (e) {
      // A brand-new repository can take a moment before its first branch is readable.
      if (e instanceof GitHubError && e.kind === "not_found" && i < 2) {
        await sleep(2500);
        continue;
      }
      throw e;
    }
  }
}

async function commit(ctx: AgentCtx, task: TaskRow, plan: AgentPlan, patch: TaskPatch): Promise<StepOutcome> {
  if (plan.repo.create && !plan.repo.fullName) {
    const created = await ghops.createRepo(ctx.token, {
      name: plan.repo.name,
      private: plan.repo.private,
      description: plan.summary.slice(0, 300),
    });
    plan.repo.fullName = created.fullName;
    plan.repo.defaultBranch = created.defaultBranch;
    await note(ctx, task, "repo", `Created ${created.private ? "private" : "public"} repository ${created.fullName}`);
  }
  const [owner, repo] = repoParts(plan);
  const defaultBranch = plan.repo.defaultBranch ?? "main";

  if (plan.branch !== defaultBranch) {
    try {
      await ghops.createBranch(ctx.token, owner, repo, { name: plan.branch, from: defaultBranch });
      await note(ctx, task, "branch", `Created branch ${plan.branch}`);
    } catch (e) {
      if (!(e instanceof GitHubError && e.kind === "validation")) throw e; // "already exists" is fine
    }
  }

  const files = plan.pending.map((f) => ({ path: f.path, content: f.content, executable: f.executable }));
  const result = await commitWithRetry(ctx.token, owner, repo, {
    branch: plan.branch,
    message: `JARVIS: ${plan.summary}`.slice(0, 280),
    files,
  });
  plan.commits.push(result.commitSha);
  plan.committedPaths = Array.from(new Set([...plan.committedPaths, ...files.map((f) => f.path)]));
  plan.pending = []; // the code now lives in GitHub, so it is dropped from the database
  patch.status = "running";
  await note(ctx, task, "commit", `Committed ${result.filesChanged} file(s) to ${plan.repo.fullName}@${plan.branch} (${result.commitSha.slice(0, 7)})`);

  if (plan.kind === "custom") {
    plan.phase = "verifying";
  } else {
    plan.phase = "building";
    plan.build = { attempt: 1 };
  }
  return { next: "continue" };
}

// ---------------------------------------------------------------- building

async function findRun(token: string, owner: string, repo: string, branch: string, sinceMs: number): Promise<number | null> {
  const data = await gh<J>(token, `/repos/${owner}/${repo}/actions/workflows/${WORKFLOW_FILE}/runs`, {
    query: { branch, event: "workflow_dispatch", per_page: 5 },
  });
  const run = ((data.workflow_runs as J[]) ?? []).find((r) => Date.parse(r.created_at as string) >= sinceMs - 10_000);
  return run ? (run.id as number) : null;
}

async function build(ctx: AgentCtx, task: TaskRow, plan: AgentPlan, patch: TaskPatch): Promise<StepOutcome> {
  const [owner, repo] = repoParts(plan);
  const b = plan.build;

  if (!b.dispatchedAt) {
    try {
      await gh(ctx.token, `/repos/${owner}/${repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
        method: "POST",
        body: { ref: plan.branch },
      });
    } catch (e) {
      // GitHub can take a few seconds to register a workflow that was just committed.
      if (e instanceof GitHubError && (e.kind === "not_found" || e.kind === "validation") && (b.dispatchTries ?? 0) < 5) {
        b.dispatchTries = (b.dispatchTries ?? 0) + 1;
        return { next: "wait", retryAfterSec: 6 };
      }
      throw e;
    }
    b.dispatchedAt = nowIso();
    await note(ctx, task, "build", `Started build attempt ${b.attempt} on GitHub Actions`);
    return { next: "wait", retryAfterSec: 6 };
  }

  const since = Date.parse(b.dispatchedAt);
  if (Date.now() - since > BUILD_TIMEOUT_MS) throw new FatalError("The build ran for more than 40 minutes and was stopped.");

  if (!b.runId) {
    const id = await findRun(ctx.token, owner, repo, plan.branch, since);
    if (!id) {
      if (Date.now() - since > 3 * 60_000) throw new FatalError("GitHub did not start the build.");
      return { next: "wait", retryAfterSec: 6 };
    }
    b.runId = id;
    return { next: "wait", retryAfterSec: 8 };
  }

  const run = await ghops.runDetail(ctx.token, owner, repo, b.runId);
  if (run.status !== "completed") {
    if (b.lastStatus !== run.status) {
      b.lastStatus = run.status;
      await note(ctx, task, "build", `Build ${run.status.replace(/_/g, " ")}`);
    }
    return { next: "wait", retryAfterSec: 15 };
  }

  if (run.conclusion === "success") {
    await note(ctx, task, "build", `Build attempt ${b.attempt} succeeded`);
    plan.phase = "verifying";
    return { next: "continue" };
  }

  const verdict = run.conclusion ?? "failed";
  await note(ctx, task, "build", `Build attempt ${b.attempt} ${verdict}`);
  if (verdict === "cancelled") throw new FatalError("The build was cancelled on GitHub.");

  if (b.attempt > task.max_retries) {
    if (task.retry_count >= HARD_RETRY_CAP) {
      throw new FatalError(`The build still fails after the maximum of ${HARD_RETRY_CAP} automatic fix attempts.`);
    }
    // Out of attempts: ask the user instead of giving up.
    plan.phase = "retry_approval";
    patch.status = "awaiting_approval";
    await note(
      ctx,
      task,
      "approval",
      `The build still fails after ${task.retry_count} fix attempt(s). Waiting for you to decide whether to keep trying.`,
    );
    return { next: "approval" };
  }
  plan.phase = "fixing";
  return { next: "continue" };
}

// ---------------------------------------------------------------- fixing

const KEY_FILES: Record<string, string[]> = {
  android_app: ["app/build.gradle.kts", "build.gradle.kts", "settings.gradle.kts", "app/src/main/AndroidManifest.xml"],
  web_app: ["package.json"],
  custom: [],
};
const PATH_RE = /((?:[\w.-]+\/)+[\w.-]+\.(?:kt|kts|java|xml|gradle|json|ts|tsx|js|jsx|mjs|css|html|properties|toml))/g;

async function gatherFiles(ctx: AgentCtx, plan: AgentPlan, owner: string, repo: string, logText: string) {
  const wanted = new Set<string>(KEY_FILES[plan.kind] ?? []);
  for (const m of logText.matchAll(PATH_RE)) {
    wanted.add(m[1].replace(/^.*\/work\/[^/]+\/[^/]+\//, ""));
    if (wanted.size >= 14) break;
  }
  const paths = [...wanted]
    .filter((p) => {
      try {
        ghops.checkPath(p);
        return !p.startsWith(".github/");
      } catch {
        return false;
      }
    })
    .slice(0, 8);
  const results = await Promise.all(
    paths.map(async (p) => {
      try {
        const c = await ghops.getContents(ctx.token, owner, repo, p, plan.branch);
        return c.type === "file" && c.text ? { path: p, content: c.text.slice(0, 6000) } : null;
      } catch {
        return null;
      }
    }),
  );
  return results.filter((r): r is { path: string; content: string } => r !== null);
}

function fixSystem(plan: AgentPlan): string {
  const base =
    "You are the build-repair module of JARVIS. A CI build failed. Work out the root cause from the log and return corrected files.\n" +
    "First line: DIAGNOSIS: <one sentence>\n" +
    "Then output ONLY the files that must change, each complete, in exactly this format:\n" +
    "===FILE: path===\n<entire file content>\n===END===\n" +
    "Rules: make the smallest change that fixes the cause. Never delete files. Never touch .github/. Never include secrets. No markdown fences inside files.";
  if (plan.kind === "android_app") return `${base}\n\n${ANDROID_CONSTRAINTS}`;
  if (plan.kind === "web_app") return `${base}\n\n${WEB_CONSTRAINTS}`;
  return base;
}

async function fix(ctx: AgentCtx, task: TaskRow, plan: AgentPlan, patch: TaskPatch): Promise<StepOutcome> {
  const [owner, repo] = repoParts(plan);
  const runId = plan.build.runId;
  if (!runId) throw new FatalError("There is no failed build to diagnose.");

  const run = await ghops.runDetail(ctx.token, owner, repo, runId);
  const failing = run.jobs.find((j) => j.conclusion === "failure") ?? run.jobs[0];
  let errorLines: string[] = [];
  let tail = "";
  if (failing) {
    const log = await ghops.jobLogs(ctx.token, owner, repo, failing.id, 3000);
    errorLines = log.errorLines;
    tail = log.tail;
  }
  const files = await gatherFiles(ctx, plan, owner, repo, `${errorLines.join("\n")}\n${tail}`);

  const prompt = [
    `Project: ${plan.summary}`,
    plan.conventions ? `Conventions: ${plan.conventions}` : "",
    `Failed step(s): ${failing?.failedSteps.join(", ") || "unknown"}`,
    `Error lines from the log:\n${errorLines.join("\n") || "(none captured)"}`,
    `End of the log:\n${tail}`,
    `Current files:\n${files.map((f) => `### ${f.path}\n${f.content}`).join("\n\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const raw = await complete(ctx.config, [
    { role: "system", content: fixSystem(plan) },
    { role: "user", content: prompt },
  ]);
  const parsed = parseFiles(raw, 8);
  if (parsed.files.length === 0) {
    throw new FatalError(`The agent could not work out a fix.${parsed.diagnosis ? ` Its diagnosis: ${parsed.diagnosis}` : ""}`);
  }

  const result = await commitWithRetry(ctx.token, owner, repo, {
    branch: plan.branch,
    message: `JARVIS fix: ${parsed.diagnosis || "repair failing build"}`.slice(0, 280),
    files: parsed.files.map((f) => ({ path: f.path, content: f.content })),
  });
  plan.commits.push(result.commitSha);
  plan.committedPaths = Array.from(new Set([...plan.committedPaths, ...parsed.files.map((f) => f.path)]));
  await note(
    ctx,
    task,
    "fix",
    `Fix ${plan.build.attempt} (limit ${task.max_retries}): ${parsed.diagnosis || "repaired the build"}. Changed ${parsed.files.map((f) => f.path).join(", ")}`,
  );

  patch.retry_count = plan.build.attempt;
  plan.build = { attempt: plan.build.attempt + 1 };
  plan.phase = "building";
  return { next: "continue" };
}

// ---------------------------------------------------------------- verifying

async function verify(ctx: AgentCtx, task: TaskRow, plan: AgentPlan, patch: TaskPatch): Promise<StepOutcome> {
  const [owner, repo] = repoParts(plan);
  let artifactNote = "";

  if (plan.kind === "custom") {
    // No build for this kind of task, so verify by reading a committed file back from GitHub.
    const first = plan.committedPaths[0];
    const read = first ? await ghops.getContents(ctx.token, owner, repo, first, plan.branch) : null;
    if (!read || read.type !== "file") throw new FatalError("Verification failed: the committed files could not be read back from GitHub.");
  } else {
    const runId = plan.build.runId;
    if (!runId) throw new FatalError("Verification failed: there is no build to check.");
    const run = await ghops.runDetail(ctx.token, owner, repo, runId);
    if (run.conclusion !== "success") throw new FatalError("Verification failed: GitHub does not report a successful build.");
    const artifacts = await ghops.listArtifacts(ctx.token, owner, repo, runId);
    const wanted = ARTIFACT_NAME[plan.kind];
    const artifact = artifacts.find((a) => a.name === wanted && !a.expired);
    if (plan.kind === "android_app" && !artifact) {
      throw new FatalError("The build passed, but no APK artifact was found.");
    }
    if (artifact) {
      plan.build.artifactId = artifact.id;
      artifactNote = ` Artifact "${artifact.name}" (${(artifact.sizeBytes / 1_048_576).toFixed(1)} MB) is available from GitHub Actions run #${runId} for 7 days.`;
    }
  }

  let prNote = "";
  const defaultBranch = plan.repo.defaultBranch ?? "main";
  if (!plan.repo.create && plan.branch !== defaultBranch) {
    try {
      const pr = await ghops.createPr(ctx.token, owner, repo, {
        title: `JARVIS: ${plan.summary}`.slice(0, 250),
        head: plan.branch,
        base: defaultBranch,
        body: `Created by JARVIS.\n\n${plan.summary}\n\nBuild verified on GitHub Actions.`,
      });
      plan.prNumber = pr.number;
      prNote = ` Pull request #${pr.number} is open for review.`;
    } catch {
      prNote = " A pull request could not be opened automatically.";
    }
  }

  const attempts = plan.build.attempt;
  const how = plan.kind === "custom" ? "Files were committed and read back from GitHub." : `The build passed on GitHub Actions after ${attempts} attempt(s).`;
  patch.status = "succeeded";
  patch.result_summary = `Done: ${plan.summary} ${how} https://github.com/${plan.repo.fullName}${artifactNote}${prNote}`.slice(0, 1900);
  patch.finished_at = nowIso();
  plan.phase = "done";
  await note(ctx, task, "verify", `Verified.${artifactNote}${prNote}`.trim());
  return { next: "done" };
}
