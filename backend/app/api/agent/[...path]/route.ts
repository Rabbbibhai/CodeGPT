import { NextResponse } from "next/server";
import { resolveConfig } from "@/lib/ai/router";
import { errorResponse, HttpError, requireUser } from "@/lib/auth";
import { userClient } from "@/lib/db";
import { getGithubToken } from "@/lib/github/account";
import { GitHubError } from "@/lib/github/api";
import { approve, cancel, runStep, startTask, type AgentCtx } from "@/lib/agent/executor";
import { deleteTask, getTask, listEvents, listTasks } from "@/lib/agent/store";
import { toView } from "@/lib/agent/view";
import { clamp } from "@/lib/memory/text";
import { rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Ctx = { params: { path: string[] } };

export const GET = (req: Request, ctx: Ctx) => handle(req, ctx, "GET");
export const POST = (req: Request, ctx: Ctx) => handle(req, ctx, "POST");
export const DELETE = (req: Request, ctx: Ctx) => handle(req, ctx, "DELETE");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ACTIVE_TASKS = 3;
type Body = Record<string, unknown>;

function match(segments: string[], pattern: string): Record<string, string> | null {
  const parts = pattern.split("/");
  if (parts.length !== segments.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].startsWith(":")) params[parts[i].slice(1)] = decodeURIComponent(segments[i]);
    else if (parts[i] !== segments[i]) return null;
  }
  return params;
}

async function readBody(req: Request): Promise<Body> {
  const text = await req.text();
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Body;
  } catch {
    // fall through
  }
  throw new HttpError(400, "Invalid JSON body");
}

function fail(e: unknown): Response {
  if (e instanceof GitHubError) {
    const status = e.kind === "auth" ? 409 : e.kind === "not_found" ? 404 : e.kind === "rate_limit" ? 429 : e.kind === "validation" ? 422 : 502;
    return NextResponse.json({ error: e.message, code: e.kind === "auth" ? "github_auth" : e.kind }, { status });
  }
  return errorResponse(e);
}

async function handle(req: Request, route: Ctx, method: string): Promise<Response> {
  try {
    const { user, token: jwt } = await requireUser(req);
    rateLimit(`agent:${user.id}`, 120);
    const segs = route.params.path ?? [];
    const db = userClient(jwt);
    const q = new URL(req.url).searchParams;

    // Everything below needs the user's AI settings and GitHub connection.
    const context = async (): Promise<AgentCtx & { maxRetries: number }> => {
      const [token, settings] = await Promise.all([
        getGithubToken(db),
        db
          .from("user_settings")
          .select("primary_provider,primary_model,fallback_provider,fallback_model,max_task_retries")
          .eq("user_id", user.id)
          .maybeSingle(),
      ]);
      const row = settings.data as { max_task_retries?: number } | null;
      return {
        db,
        userId: user.id,
        token,
        config: resolveConfig(settings.data),
        maxRetries: clamp(Number(row?.max_task_retries ?? 3), 0, 5),
      };
    };

    if (match(segs, "tasks")) {
      if (method === "GET") return NextResponse.json(await listTasks(db));
      if (method === "POST") {
        const body = await readBody(req);
        const goal = typeof body.goal === "string" ? body.goal.trim() : "";
        if (goal.length < 5) throw new HttpError(400, "Describe the task in a sentence or two.");
        if (goal.length > 4000) throw new HttpError(400, "The task description is too long (max 4000 characters).");
        const projectId = typeof body.projectId === "string" && UUID.test(body.projectId) ? body.projectId : null;
        const conversationId = typeof body.conversationId === "string" && UUID.test(body.conversationId) ? body.conversationId : null;

        const { count } = await db
          .from("agent_tasks")
          .select("id", { count: "exact", head: true })
          .in("status", ["planning", "awaiting_approval", "running"]);
        if ((count ?? 0) >= MAX_ACTIVE_TASKS) {
          throw new HttpError(429, "You have several unfinished tasks. Finish or cancel one first.");
        }

        const ctx = await context();
        const task = await startTask(ctx, { goal, projectId, conversationId, maxRetries: ctx.maxRetries });
        return NextResponse.json(toView(task, await listEvents(db, task.id)), { status: 201 });
      }
    }

    let p: Record<string, string> | null;

    if ((p = match(segs, "tasks/:id"))) {
      if (!UUID.test(p.id)) throw new HttpError(400, "Invalid task id");
      const task = await getTask(db, p.id);
      if (!task) throw new HttpError(404, "Task not found");
      if (method === "GET") return NextResponse.json(toView(task, await listEvents(db, task.id)));
      if (method === "DELETE") {
        if (task.status === "planning" || task.status === "awaiting_approval" || task.status === "running") {
          throw new HttpError(409, "Cancel the task before deleting it.");
        }
        await deleteTask(db, task.id);
        return NextResponse.json({ ok: true });
      }
    }

    if ((p = match(segs, "tasks/:id/preview")) && method === "GET") {
      if (!UUID.test(p.id)) throw new HttpError(400, "Invalid task id");
      const task = await getTask(db, p.id);
      if (!task) throw new HttpError(404, "Task not found");
      const file = task.plan?.pending.find((f) => f.path === q.get("path"));
      if (!file) throw new HttpError(404, "That file is not waiting for review.");
      return NextResponse.json({ path: file.path, chars: file.content.length, content: file.content.slice(0, 30_000), truncated: file.content.length > 30_000 });
    }

    if ((p = match(segs, "tasks/:id/approve")) && method === "POST") {
      if (!UUID.test(p.id)) throw new HttpError(400, "Invalid task id");
      const body = await readBody(req);
      if (body.gate !== "plan" && body.gate !== "changes" && body.gate !== "retry") {
        throw new HttpError(400, "gate must be plan, changes or retry");
      }
      const task = await getTask(db, p.id);
      if (!task) throw new HttpError(404, "Task not found");
      const updated = await approve({ ...(await context()) }, task, body.gate);
      return NextResponse.json(toView(updated, await listEvents(db, updated.id)));
    }

    if ((p = match(segs, "tasks/:id/step")) && method === "POST") {
      if (!UUID.test(p.id)) throw new HttpError(400, "Invalid task id");
      const task = await getTask(db, p.id);
      if (!task) throw new HttpError(404, "Task not found");
      const { task: updated, outcome } = await runStep(await context(), task);
      return NextResponse.json(toView(updated, await listEvents(db, updated.id), outcome));
    }

    if ((p = match(segs, "tasks/:id/cancel")) && method === "POST") {
      if (!UUID.test(p.id)) throw new HttpError(400, "Invalid task id");
      const task = await getTask(db, p.id);
      if (!task) throw new HttpError(404, "Task not found");
      const updated = await cancel(await context(), task);
      return NextResponse.json(toView(updated, await listEvents(db, updated.id)));
    }

    throw new HttpError(404, "Unknown agent endpoint");
  } catch (e) {
    return fail(e);
  }
}
