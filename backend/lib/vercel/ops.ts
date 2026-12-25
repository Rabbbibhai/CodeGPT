import { redact } from "@/lib/memory/redact";
import { vc, VercelError, type VcCtx } from "./api";

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = Record<string, any>;

const PROJECT_ID = /^prj_[A-Za-z0-9]{10,60}$/;
const DEPLOYMENT_ID = /^dpl_[A-Za-z0-9]{6,60}$/;
const ENV_ID = /^[A-Za-z0-9]{6,60}$/;
const PROJECT_NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,100}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/;
const TARGETS = ["production", "preview", "development"] as const;
export type EnvTarget = (typeof TARGETS)[number];

const bad = (message: string) => new VercelError(400, "validation", message);

export const checkProject = (id: string) => {
  if (!PROJECT_ID.test(id)) throw bad("Invalid project id.");
};
export const checkDeployment = (id: string) => {
  if (!DEPLOYMENT_ID.test(id)) throw bad("Invalid deployment id.");
};

/** Validates a pasted token and finds the account's default team scope. */
export async function verifyToken(token: string): Promise<{ username: string; teamId: string | null }> {
  const data = await vc<J>({ token }, "/v2/user");
  const user = (data.user ?? {}) as J;
  const username = String(user.username ?? user.email ?? "Vercel account");
  return { username, teamId: (user.defaultTeamId as string | null) ?? null };
}

export async function listProjects(c: VcCtx) {
  const data = await vc<J>(c, "/v9/projects", { query: { limit: 40 } });
  return ((data.projects as J[]) ?? []).map((p) => {
    const latest = ((p.latestDeployments as J[]) ?? [])[0];
    return {
      id: p.id as string,
      name: p.name as string,
      framework: (p.framework as string | null) ?? null,
      repo: p.link?.repo ? `${p.link.org}/${p.link.repo}` : null,
      updatedAt: (p.updatedAt as number) ?? null,
      latest: latest
        ? {
            id: latest.id as string,
            url: latest.url as string,
            state: (latest.readyState ?? latest.state) as string,
            createdAt: latest.createdAt as number,
          }
        : null,
    };
  });
}

export async function createProject(
  c: VcCtx,
  input: { name: string; repo: string; framework?: string; rootDirectory?: string },
) {
  if (!PROJECT_NAME.test(input.name)) {
    throw bad("Project names use lowercase letters, numbers, dots, dashes and underscores.");
  }
  if (!REPO.test(input.repo)) throw bad("The repository must look like owner/name.");
  const body: J = { name: input.name, gitRepository: { type: "github", repo: input.repo } };
  if (input.framework && /^[a-z0-9-]{1,40}$/.test(input.framework)) body.framework = input.framework;
  if (input.rootDirectory && /^[A-Za-z0-9._/-]{1,100}$/.test(input.rootDirectory) && !input.rootDirectory.includes("..")) {
    body.rootDirectory = input.rootDirectory;
  }
  const p = await vc<J>(c, "/v11/projects", { method: "POST", body });
  return { id: p.id as string, name: p.name as string };
}

export async function listDeployments(c: VcCtx, projectId: string) {
  checkProject(projectId);
  const data = await vc<J>(c, "/v6/deployments", { query: { projectId, limit: 15 } });
  return ((data.deployments as J[]) ?? []).map((d) => ({
    id: (d.uid ?? d.id) as string,
    url: d.url as string,
    state: (d.readyState ?? d.state) as string,
    target: (d.target as string | null) ?? "preview",
    createdAt: (d.created ?? d.createdAt) as number,
    commit: ((d.meta?.githubCommitMessage as string | undefined) ?? "").slice(0, 120),
    ref: (d.meta?.githubCommitRef as string | undefined) ?? null,
  }));
}

export async function getDeployment(c: VcCtx, id: string) {
  checkDeployment(id);
  const d = await vc<J>(c, `/v13/deployments/${id}`);
  return {
    id: d.id as string,
    url: d.url as string,
    state: (d.readyState ?? d.status) as string,
    target: (d.target as string | null) ?? "preview",
    errorCode: (d.errorCode as string | null) ?? null,
    errorMessage: (d.errorMessage as string | null) ?? null,
    createdAt: d.createdAt as number,
  };
}

/** Starts a new deployment of the project's connected GitHub repository. */
export async function deploy(c: VcCtx, input: { projectId: string; ref?: string; target: "production" | "preview" }) {
  checkProject(input.projectId);
  if (input.ref && !BRANCH.test(input.ref)) throw bad("Invalid branch name.");
  const project = await vc<J>(c, `/v9/projects/${input.projectId}`);
  const link = project.link as J | undefined;
  if (!link || link.type !== "github" || !link.org || !link.repo) {
    throw bad("This project is not connected to a GitHub repository, so JARVIS cannot deploy it.");
  }
  const ref = input.ref ?? (link.productionBranch as string | undefined) ?? "main";
  const d = await vc<J>(c, "/v13/deployments", {
    method: "POST",
    query: { forceNew: 1 },
    body: {
      name: project.name,
      project: project.id,
      ...(input.target === "production" ? { target: "production" } : {}),
      gitSource: { type: "github", org: link.org, repo: link.repo, ref },
    },
  });
  return { id: d.id as string, url: d.url as string, state: (d.readyState ?? d.status) as string };
}

export async function redeploy(c: VcCtx, deploymentId: string, target: "production" | "preview") {
  checkDeployment(deploymentId);
  const existing = await vc<J>(c, `/v13/deployments/${deploymentId}`);
  const d = await vc<J>(c, "/v13/deployments", {
    method: "POST",
    query: { forceNew: 1 },
    body: {
      name: existing.name,
      deploymentId,
      ...(target === "production" ? { target: "production" } : {}),
    },
  });
  return { id: d.id as string, url: d.url as string, state: (d.readyState ?? d.status) as string };
}

/** Compact build log summary: error-looking lines plus the tail. Never the whole log. */
export async function buildLogs(c: VcCtx, deploymentId: string) {
  checkDeployment(deploymentId);
  const events = await vc<J[] | J>(c, `/v3/deployments/${deploymentId}/events`, {
    query: { direction: "backward", limit: 300 },
  });
  const list = Array.isArray(events) ? events : [];
  const lines = list
    .map((e) => String(e.text ?? e.payload?.text ?? "").trim())
    .filter(Boolean)
    .reverse(); // chronological order
  const text = redact(lines.join("\n"));
  const errorLines = text
    .split("\n")
    .filter((l) => /error|failed|cannot|can't|not found|exception|exit code/i.test(l))
    .slice(-30)
    .map((l) => l.slice(0, 300));
  return { errorLines, tail: text.slice(-4000), truncated: text.length > 4000 };
}

// ---------- environment variables (values are written, never read back) ----------

export async function listEnv(c: VcCtx, projectId: string) {
  checkProject(projectId);
  const data = await vc<J>(c, `/v10/projects/${projectId}/env`);
  return ((data.envs as J[]) ?? []).map((e) => ({
    id: e.id as string,
    key: e.key as string,
    type: e.type as string,
    targets: ((e.target as string[] | string | undefined) ? ([] as string[]).concat(e.target) : []) as string[],
    updatedAt: (e.updatedAt as number | undefined) ?? null,
  }));
}

export async function setEnv(
  c: VcCtx,
  projectId: string,
  input: { key: string; value: string; targets: string[]; sensitive: boolean },
) {
  checkProject(projectId);
  if (!ENV_KEY.test(input.key)) throw bad("Variable names use letters, numbers and underscores, and cannot start with a number.");
  if (input.value.length === 0 || input.value.length > 4000) throw bad("The value must be 1 to 4000 characters.");
  let targets = input.targets.filter((t): t is EnvTarget => (TARGETS as readonly string[]).includes(t));
  if (targets.length === 0) throw bad("Choose at least one environment.");
  // Vercel does not allow sensitive variables in the development environment.
  if (input.sensitive) targets = targets.filter((t) => t !== "development");
  if (targets.length === 0) throw bad("Sensitive variables can only target Production and Preview.");
  await vc(c, `/v10/projects/${projectId}/env`, {
    method: "POST",
    query: { upsert: "true" },
    body: { key: input.key, value: input.value, type: input.sensitive ? "sensitive" : "encrypted", target: targets },
  });
  return { key: input.key, targets, sensitive: input.sensitive };
}

export async function deleteEnv(c: VcCtx, projectId: string, envId: string) {
  checkProject(projectId);
  if (!ENV_ID.test(envId)) throw bad("Invalid variable id.");
  await vc(c, `/v9/projects/${projectId}/env/${envId}`, { method: "DELETE" });
  return { deleted: true };
}
