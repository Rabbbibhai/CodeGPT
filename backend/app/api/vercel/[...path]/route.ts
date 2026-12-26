import { NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { errorResponse, HttpError, requireUser } from "@/lib/auth";
import { getConnection } from "@/lib/connections";
import { userClient } from "@/lib/db";
import { rateLimit } from "@/lib/rateLimit";
import { VercelError, type VcCtx } from "@/lib/vercel/api";
import * as ops from "@/lib/vercel/ops";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

type Ctx = { params: { path: string[] } };

export const GET = (req: Request, ctx: Ctx) => handle(req, ctx, "GET");
export const POST = (req: Request, ctx: Ctx) => handle(req, ctx, "POST");
export const DELETE = (req: Request, ctx: Ctx) => handle(req, ctx, "DELETE");

type Body = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const TEAM_ID = /^team_[A-Za-z0-9]{10,60}$/;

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

/** Anything that changes something on Vercel must be explicitly confirmed by the user in the app. */
function requireConfirm(body: Body): void {
  if (body.confirm !== true) throw new HttpError(400, "This action needs explicit confirmation (confirm: true).");
}

function target(v: unknown): "production" | "preview" {
  return v === "production" ? "production" : "preview";
}

function fail(e: unknown): Response {
  if (e instanceof VercelError) {
    const status =
      e.kind === "auth" ? 409
      : e.kind === "not_found" ? 404
      : e.kind === "rate_limit" ? 429
      : e.kind === "validation" ? (e.status === 400 ? 400 : 422)
      : e.kind === "conflict" ? 409
      : 502;
    // 409 with code "vercel_auth" tells the app to offer reconnecting (it is not a 401 on purpose).
    return NextResponse.json({ error: e.message, code: e.kind === "auth" ? "vercel_auth" : e.kind }, { status });
  }
  return errorResponse(e);
}

async function handle(req: Request, route: Ctx, method: string): Promise<Response> {
  try {
    const { user, token: jwt } = await requireUser(req);
    rateLimit(`vc:${user.id}`, 60);
    const segs = route.params.path ?? [];
    const db = userClient(jwt);
    const conn = await getConnection(db, "vercel");
    const teamScope = conn.scopes.find((s) => s.startsWith("team:"))?.slice(5);
    const c: VcCtx = { token: conn.token, teamId: teamScope && TEAM_ID.test(teamScope) ? teamScope : undefined };
    const body: Body = method === "GET" ? {} : await readBody(req);
    let p: Record<string, string> | null;

    if (match(segs, "projects")) {
      if (method === "GET") return NextResponse.json(await ops.listProjects(c));
      if (method === "POST") {
        requireConfirm(body);
        const created = await ops.createProject(c, {
          name: str(body.name),
          repo: str(body.repo),
          framework: str(body.framework) || undefined,
          rootDirectory: str(body.rootDirectory) || undefined,
        });
        await audit(db, user.id, `Vercel: created project ${created.name} from ${str(body.repo)}`);
        return NextResponse.json(created, { status: 201 });
      }
    }

    if ((p = match(segs, "projects/:id/deployments")) && method === "GET") {
      return NextResponse.json(await ops.listDeployments(c, p.id));
    }

    if ((p = match(segs, "projects/:id/deploy")) && method === "POST") {
      requireConfirm(body);
      const t = target(body.target);
      const result = await ops.deploy(c, { projectId: p.id, ref: str(body.ref) || undefined, target: t });
      await audit(db, user.id, `Vercel: started ${t} deployment ${result.id} for project ${p.id}`);
      return NextResponse.json(result, { status: 201 });
    }

    if ((p = match(segs, "projects/:id/env"))) {
      if (method === "GET") return NextResponse.json(await ops.listEnv(c, p.id));
      if (method === "POST") {
        requireConfirm(body);
        const targets = Array.isArray(body.targets) ? body.targets.map(str) : [];
        const result = await ops.setEnv(c, p.id, {
          key: str(body.key),
          value: str(body.value),
          targets,
          sensitive: body.sensitive !== false,
        });
        // The value is never logged or stored by JARVIS.
        await audit(db, user.id, `Vercel: set environment variable ${result.key} (${result.targets.join(", ")}) on project ${p.id}`);
        return NextResponse.json(result);
      }
    }

    if ((p = match(segs, "projects/:id/env/:envId")) && method === "DELETE") {
      requireConfirm(body);
      const result = await ops.deleteEnv(c, p.id, p.envId);
      await audit(db, user.id, `Vercel: deleted an environment variable on project ${p.id}`);
      return NextResponse.json(result);
    }

    if ((p = match(segs, "deployments/:id")) && method === "GET") {
      return NextResponse.json(await ops.getDeployment(c, p.id));
    }

    if ((p = match(segs, "deployments/:id/redeploy")) && method === "POST") {
      requireConfirm(body);
      const t = target(body.target);
      const result = await ops.redeploy(c, p.id, t);
      await audit(db, user.id, `Vercel: redeployed ${p.id} to ${t} as ${result.id}`);
      return NextResponse.json(result, { status: 201 });
    }

    if ((p = match(segs, "deployments/:id/logs")) && method === "GET") {
      return NextResponse.json(await ops.buildLogs(c, p.id));
    }

    throw new HttpError(404, "Unknown Vercel endpoint");
  } catch (e) {
    return fail(e);
  }
}
