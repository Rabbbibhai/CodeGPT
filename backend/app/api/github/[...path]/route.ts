import { NextResponse } from "next/server";
import { errorResponse, HttpError, requireUser } from "@/lib/auth";
import { userClient } from "@/lib/db";
import { getGithubToken } from "@/lib/github/account";
import { GitHubError } from "@/lib/github/api";
import * as ops from "@/lib/github/ops";
import type { CommitFile } from "@/lib/github/ops";
import { rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

type Ctx = { params: { path: string[] } };

export const GET = (req: Request, ctx: Ctx) => handle(req, ctx, "GET");
export const POST = (req: Request, ctx: Ctx) => handle(req, ctx, "POST");
export const PUT = (req: Request, ctx: Ctx) => handle(req, ctx, "PUT");
export const DELETE = (req: Request, ctx: Ctx) => handle(req, ctx, "DELETE");

type Body = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const optStr = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown, fallback: number): number => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

/** Matches path segments against a pattern like "repos/:owner/:repo/contents". */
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

function parseFiles(value: unknown): CommitFile[] {
  if (!Array.isArray(value)) return [];
  return value.map((f) => {
    const o = (f ?? {}) as Body;
    return {
      path: str(o.path),
      content: str(o.content),
      encoding: o.encoding === "base64" ? ("base64" as const) : ("utf8" as const),
      executable: o.executable === true,
    };
  });
}

function fail(e: unknown): Response {
  if (e instanceof GitHubError) {
    const status =
      e.kind === "auth" ? 409
      : e.kind === "not_found" ? 404
      : e.kind === "rate_limit" ? 429
      : e.kind === "validation" ? (e.status === 400 ? 400 : 422)
      : e.kind === "conflict" ? 409
      : 502;
    // 409 with code "github_auth" tells the app to offer reconnecting. It is not a 401 on purpose,
    // because the app treats 401 as "my login expired".
    return NextResponse.json({ error: e.message, code: e.kind === "auth" ? "github_auth" : e.kind }, { status });
  }
  return errorResponse(e);
}

async function handle(req: Request, ctx: Ctx, method: string): Promise<Response> {
  try {
    const { user, token: jwt } = await requireUser(req);
    rateLimit(`gh:${user.id}`, 60);
    const segs = ctx.params.path ?? [];
    const token = await getGithubToken(userClient(jwt));
    const q = new URL(req.url).searchParams;
    const body: Body = method === "GET" ? {} : await readBody(req);
    let p: Record<string, string> | null;

    if (match(segs, "repos")) {
      if (method === "GET") return NextResponse.json(await ops.listRepos(token, num(q.get("page"), 1)));
      if (method === "POST") {
        const created = await ops.createRepo(token, {
          name: str(body.name),
          private: body.private !== false,
          description: optStr(body.description),
        });
        return NextResponse.json(created, { status: 201 });
      }
    }

    if ((p = match(segs, "repos/:owner/:repo/contents"))) {
      if (method === "GET") {
        return NextResponse.json(await ops.getContents(token, p.owner, p.repo, q.get("path") ?? "", q.get("ref") ?? undefined));
      }
      if (method === "PUT") {
        return NextResponse.json(
          await ops.putFile(token, p.owner, p.repo, {
            path: str(body.path),
            content: str(body.content),
            message: str(body.message),
            branch: str(body.branch),
          }),
        );
      }
      if (method === "DELETE") {
        if (body.confirm !== true) throw new HttpError(400, "Deleting a file requires explicit confirmation (confirm: true).");
        return NextResponse.json(
          await ops.deleteFile(token, p.owner, p.repo, {
            path: str(body.path),
            message: str(body.message),
            branch: str(body.branch),
          }),
        );
      }
    }

    if ((p = match(segs, "repos/:owner/:repo/branches"))) {
      if (method === "GET") return NextResponse.json(await ops.listBranches(token, p.owner, p.repo));
      if (method === "POST") {
        const created = await ops.createBranch(token, p.owner, p.repo, { name: str(body.name), from: optStr(body.from) });
        return NextResponse.json(created, { status: 201 });
      }
    }

    if ((p = match(segs, "repos/:owner/:repo/commit")) && method === "POST") {
      const deletePaths = Array.isArray(body.deletePaths) ? body.deletePaths.map(str) : [];
      if (deletePaths.length > 0 && body.confirmDelete !== true) {
        throw new HttpError(400, "Deleting files requires explicit confirmation (confirmDelete: true).");
      }
      const result = await ops.commitFiles(token, p.owner, p.repo, {
        branch: str(body.branch),
        message: str(body.message),
        files: parseFiles(body.files),
        deletePaths,
      });
      return NextResponse.json(result, { status: 201 });
    }

    if ((p = match(segs, "repos/:owner/:repo/pulls"))) {
      if (method === "GET") return NextResponse.json(await ops.listPrs(token, p.owner, p.repo, q.get("state") ?? "open"));
      if (method === "POST") {
        const pr = await ops.createPr(token, p.owner, p.repo, {
          title: str(body.title),
          head: str(body.head),
          base: str(body.base),
          body: optStr(body.body),
          draft: body.draft === true,
        });
        return NextResponse.json(pr, { status: 201 });
      }
    }

    if ((p = match(segs, "repos/:owner/:repo/issues")) && method === "GET") {
      return NextResponse.json(await ops.listIssues(token, p.owner, p.repo, q.get("state") ?? "open"));
    }

    if ((p = match(segs, "repos/:owner/:repo/workflows")) && method === "GET") {
      return NextResponse.json(await ops.listWorkflows(token, p.owner, p.repo));
    }

    if ((p = match(segs, "repos/:owner/:repo/workflows/:id/dispatch")) && method === "POST") {
      const inputs =
        body.inputs && typeof body.inputs === "object" ? (body.inputs as Record<string, string>) : undefined;
      return NextResponse.json(
        await ops.dispatchWorkflow(token, p.owner, p.repo, Number(p.id), { ref: str(body.ref), inputs }),
      );
    }

    if ((p = match(segs, "repos/:owner/:repo/runs")) && method === "GET") {
      return NextResponse.json(await ops.listRuns(token, p.owner, p.repo, q.get("branch") ?? undefined));
    }

    if ((p = match(segs, "repos/:owner/:repo/runs/:id")) && method === "GET") {
      return NextResponse.json(await ops.runDetail(token, p.owner, p.repo, Number(p.id)));
    }

    if ((p = match(segs, "repos/:owner/:repo/runs/:id/artifacts")) && method === "GET") {
      return NextResponse.json(await ops.listArtifacts(token, p.owner, p.repo, Number(p.id)));
    }

    if ((p = match(segs, "repos/:owner/:repo/jobs/:id/logs")) && method === "GET") {
      return NextResponse.json(await ops.jobLogs(token, p.owner, p.repo, Number(p.id)));
    }

    if ((p = match(segs, "repos/:owner/:repo/artifacts/:id/download-url")) && method === "GET") {
      return NextResponse.json(await ops.artifactDownloadUrl(token, p.owner, p.repo, Number(p.id)));
    }

    throw new HttpError(404, "Unknown GitHub endpoint");
  } catch (e) {
    return fail(e);
  }
}
