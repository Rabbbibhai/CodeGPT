import { redact } from "@/lib/memory/redact";
import { gh, ghRedirect, ghText, GitHubError } from "./api";

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = Record<string, any>;

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const BRANCH = /^[A-Za-z0-9._/-]{1,100}$/;
const MAX_TEXT_BYTES = 200_000;
const MAX_FILE_CHARS = 500_000;
const MAX_COMMIT_CHARS = 4_000_000;

const bad = (message: string) => new GitHubError(400, "validation", message);

export function checkRepo(owner: string, repo: string): void {
  if (!NAME.test(owner) || !NAME.test(repo)) throw bad("Invalid repository name.");
}

export function checkBranch(name: string): void {
  if (!BRANCH.test(name) || name.includes("..") || name.startsWith("/") || name.endsWith("/") || name.endsWith(".lock")) {
    throw bad("Invalid branch name.");
  }
}

export function checkPath(path: string): void {
  const segments = path.split("/");
  if (
    !path ||
    path.length > 300 ||
    path.startsWith("/") ||
    segments.some((s) => s === "" || s === "." || s === ".." || s.toLowerCase() === ".git")
  ) {
    throw bad("Invalid file path.");
  }
}

const encPath = (p: string) => p.split("/").map(encodeURIComponent).join("/");
const repoBase = (o: string, r: string) => `/repos/${o}/${r}`;

// ---------- repositories ----------

export async function listRepos(token: string, page = 1) {
  const data = await gh<J[]>(token, "/user/repos", {
    query: { sort: "updated", per_page: 30, page, affiliation: "owner,collaborator,organization_member" },
  });
  return data.map((r) => ({
    name: r.name as string,
    fullName: r.full_name as string,
    private: r.private as boolean,
    description: (r.description as string | null) ?? null,
    defaultBranch: r.default_branch as string,
    language: (r.language as string | null) ?? null,
    updatedAt: r.updated_at as string,
    htmlUrl: r.html_url as string,
  }));
}

export async function createRepo(token: string, input: { name: string; private: boolean; description?: string }) {
  if (!NAME.test(input.name)) throw bad("Repository names may use letters, numbers, dots, dashes and underscores.");
  const r = await gh<J>(token, "/user/repos", {
    method: "POST",
    body: {
      name: input.name,
      private: input.private,
      description: (input.description ?? "").slice(0, 350),
      auto_init: true, // creates the first commit so branches and commits work immediately
    },
  });
  return {
    fullName: r.full_name as string,
    defaultBranch: r.default_branch as string,
    htmlUrl: r.html_url as string,
    private: r.private as boolean,
  };
}

// ---------- contents ----------

export interface ContentResult {
  type: "dir" | "file" | "other";
  path: string;
  entries?: { name: string; path: string; type: string; size: number }[];
  size?: number;
  sha?: string;
  text?: string;
  binary?: boolean;
  tooLarge?: boolean;
}

export async function getContents(
  token: string,
  owner: string,
  repo: string,
  path: string,
  ref?: string,
): Promise<ContentResult> {
  checkRepo(owner, repo);
  if (path) checkPath(path);
  if (ref) checkBranch(ref);
  const data = await gh<J | J[]>(token, `${repoBase(owner, repo)}/contents${path ? "/" + encPath(path) : ""}`, {
    query: { ref },
  });

  if (Array.isArray(data)) {
    const entries = data
      .map((e) => ({ name: e.name as string, path: e.path as string, type: e.type as string, size: (e.size as number) ?? 0 }))
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
    return { type: "dir", path, entries };
  }
  if (data.type !== "file") return { type: "other", path: data.path as string };

  const size = data.size as number;
  const sha = data.sha as string;
  if (size > MAX_TEXT_BYTES || data.encoding !== "base64" || !data.content) {
    return { type: "file", path, size, sha, tooLarge: true };
  }
  const buffer = Buffer.from(String(data.content).replace(/\n/g, ""), "base64");
  if (buffer.includes(0)) return { type: "file", path, size, sha, binary: true };
  return { type: "file", path, size, sha, text: buffer.toString("utf8") };
}

async function findSha(token: string, owner: string, repo: string, path: string, branch: string): Promise<string | null> {
  try {
    const data = await gh<J | J[]>(token, `${repoBase(owner, repo)}/contents/${encPath(path)}`, { query: { ref: branch } });
    return !Array.isArray(data) && data.type === "file" ? (data.sha as string) : null;
  } catch (e) {
    if (e instanceof GitHubError && e.kind === "not_found") return null;
    throw e;
  }
}

/** Creates the file, or updates it if it already exists. One commit. */
export async function putFile(
  token: string,
  owner: string,
  repo: string,
  input: { path: string; content: string; message: string; branch: string },
) {
  checkRepo(owner, repo);
  checkPath(input.path);
  checkBranch(input.branch);
  if (!input.message.trim() || input.message.length > 300) throw bad("Commit message must be 1 to 300 characters.");
  if (input.content.length > MAX_FILE_CHARS) throw bad("File is too large for a single edit (max 500,000 characters).");

  const existing = await findSha(token, owner, repo, input.path, input.branch);
  const r = await gh<J>(token, `${repoBase(owner, repo)}/contents/${encPath(input.path)}`, {
    method: "PUT",
    body: {
      message: input.message,
      content: Buffer.from(input.content, "utf8").toString("base64"),
      branch: input.branch,
      ...(existing ? { sha: existing } : {}),
    },
  });
  return {
    created: !existing,
    commitSha: r.commit?.sha as string,
    sha: r.content?.sha as string,
    htmlUrl: r.content?.html_url as string,
  };
}

/** The route layer requires an explicit confirm flag before calling this. */
export async function deleteFile(
  token: string,
  owner: string,
  repo: string,
  input: { path: string; message: string; branch: string },
) {
  checkRepo(owner, repo);
  checkPath(input.path);
  checkBranch(input.branch);
  if (!input.message.trim() || input.message.length > 300) throw bad("Commit message must be 1 to 300 characters.");
  const sha = await findSha(token, owner, repo, input.path, input.branch);
  if (!sha) throw new GitHubError(404, "not_found", "That file does not exist on this branch.");
  const r = await gh<J>(token, `${repoBase(owner, repo)}/contents/${encPath(input.path)}`, {
    method: "DELETE",
    body: { message: input.message, sha, branch: input.branch },
  });
  return { commitSha: r.commit?.sha as string };
}

// ---------- branches and commits ----------

export async function listBranches(token: string, owner: string, repo: string) {
  checkRepo(owner, repo);
  const data = await gh<J[]>(token, `${repoBase(owner, repo)}/branches`, { query: { per_page: 50 } });
  return data.map((b) => ({ name: b.name as string, sha: b.commit?.sha as string, protected: Boolean(b.protected) }));
}

export async function createBranch(token: string, owner: string, repo: string, input: { name: string; from?: string }) {
  checkRepo(owner, repo);
  checkBranch(input.name);
  if (input.from) checkBranch(input.from);
  const from = input.from ?? ((await gh<J>(token, repoBase(owner, repo))).default_branch as string);
  const ref = await gh<J>(token, `${repoBase(owner, repo)}/git/ref/heads/${encPath(from)}`);
  const sha = ref.object.sha as string;
  await gh(token, `${repoBase(owner, repo)}/git/refs`, {
    method: "POST",
    body: { ref: `refs/heads/${input.name}`, sha },
  });
  return { name: input.name, from, sha };
}

export interface CommitFile {
  path: string;
  content: string;
  encoding?: "utf8" | "base64";
  executable?: boolean;
}

/**
 * Commits many files (and optional deletions) as ONE commit using the Git Data API.
 * This is how a whole generated project is pushed in a single step.
 */
export async function commitFiles(
  token: string,
  owner: string,
  repo: string,
  input: { branch: string; message: string; files: CommitFile[]; deletePaths?: string[] },
) {
  checkRepo(owner, repo);
  checkBranch(input.branch);
  const deletes = input.deletePaths ?? [];
  if (!input.message.trim() || input.message.length > 300) throw bad("Commit message must be 1 to 300 characters.");
  const count = input.files.length + deletes.length;
  if (count < 1 || count > 100) throw bad("A commit must change between 1 and 100 files.");
  let total = 0;
  for (const f of input.files) {
    checkPath(f.path);
    total += f.content.length;
  }
  for (const p of deletes) checkPath(p);
  if (total > MAX_COMMIT_CHARS) throw bad("This commit is too large. Split it into smaller commits.");

  const b = repoBase(owner, repo);
  const ref = await gh<J>(token, `${b}/git/ref/heads/${encPath(input.branch)}`);
  const headSha = ref.object.sha as string;
  const head = await gh<J>(token, `${b}/git/commits/${headSha}`);

  const entries: J[] = [];
  for (const f of input.files) {
    const mode = f.executable ? "100755" : "100644";
    if (f.encoding === "base64") {
      const blob = await gh<J>(token, `${b}/git/blobs`, { method: "POST", body: { content: f.content, encoding: "base64" } });
      entries.push({ path: f.path, mode, type: "blob", sha: blob.sha });
    } else {
      entries.push({ path: f.path, mode, type: "blob", content: f.content });
    }
  }
  for (const p of deletes) entries.push({ path: p, mode: "100644", type: "blob", sha: null });

  const tree = await gh<J>(token, `${b}/git/trees`, { method: "POST", body: { base_tree: head.tree.sha, tree: entries } });
  const commit = await gh<J>(token, `${b}/git/commits`, {
    method: "POST",
    body: { message: input.message, tree: tree.sha, parents: [headSha] },
  });
  await gh(token, `${b}/git/refs/heads/${encPath(input.branch)}`, { method: "PATCH", body: { sha: commit.sha } });
  return { commitSha: commit.sha as string, filesChanged: entries.length };
}

// ---------- pull requests and issues ----------

export async function createPr(
  token: string,
  owner: string,
  repo: string,
  input: { title: string; head: string; base: string; body?: string; draft?: boolean },
) {
  checkRepo(owner, repo);
  checkBranch(input.head);
  checkBranch(input.base);
  if (!input.title.trim() || input.title.length > 256) throw bad("Pull request title must be 1 to 256 characters.");
  const r = await gh<J>(token, `${repoBase(owner, repo)}/pulls`, {
    method: "POST",
    body: { title: input.title, head: input.head, base: input.base, body: (input.body ?? "").slice(0, 20_000), draft: Boolean(input.draft) },
  });
  return { number: r.number as number, htmlUrl: r.html_url as string };
}

export async function listPrs(token: string, owner: string, repo: string, state = "open") {
  checkRepo(owner, repo);
  const data = await gh<J[]>(token, `${repoBase(owner, repo)}/pulls`, {
    query: { state: ["open", "closed", "all"].includes(state) ? state : "open", per_page: 20 },
  });
  return data.map((p) => ({
    number: p.number as number,
    title: p.title as string,
    state: p.state as string,
    draft: Boolean(p.draft),
    author: p.user?.login as string,
    head: p.head?.ref as string,
    base: p.base?.ref as string,
    updatedAt: p.updated_at as string,
    htmlUrl: p.html_url as string,
  }));
}

export async function listIssues(token: string, owner: string, repo: string, state = "open") {
  checkRepo(owner, repo);
  const data = await gh<J[]>(token, `${repoBase(owner, repo)}/issues`, {
    query: { state: ["open", "closed", "all"].includes(state) ? state : "open", per_page: 30 },
  });
  return data
    .filter((i) => !i.pull_request) // the issues API also returns pull requests
    .map((i) => ({
      number: i.number as number,
      title: i.title as string,
      state: i.state as string,
      author: i.user?.login as string,
      labels: ((i.labels as J[]) ?? []).map((l) => (typeof l === "string" ? l : (l.name as string))),
      comments: i.comments as number,
      updatedAt: i.updated_at as string,
      htmlUrl: i.html_url as string,
    }));
}

// ---------- GitHub Actions ----------

export async function listWorkflows(token: string, owner: string, repo: string) {
  checkRepo(owner, repo);
  const data = await gh<J>(token, `${repoBase(owner, repo)}/actions/workflows`);
  return ((data.workflows as J[]) ?? []).map((w) => ({
    id: w.id as number,
    name: w.name as string,
    path: w.path as string,
    state: w.state as string,
  }));
}

export async function dispatchWorkflow(
  token: string,
  owner: string,
  repo: string,
  workflowId: number,
  input: { ref: string; inputs?: Record<string, string> },
) {
  checkRepo(owner, repo);
  checkBranch(input.ref);
  if (!Number.isInteger(workflowId) || workflowId <= 0) throw bad("Invalid workflow id.");
  await gh(token, `${repoBase(owner, repo)}/actions/workflows/${workflowId}/dispatches`, {
    method: "POST",
    body: { ref: input.ref, ...(input.inputs ? { inputs: input.inputs } : {}) },
  });
  return { dispatched: true };
}

export async function listRuns(token: string, owner: string, repo: string, branch?: string) {
  checkRepo(owner, repo);
  if (branch) checkBranch(branch);
  const data = await gh<J>(token, `${repoBase(owner, repo)}/actions/runs`, { query: { per_page: 10, branch } });
  return ((data.workflow_runs as J[]) ?? []).map((r) => ({
    id: r.id as number,
    name: r.name as string,
    runNumber: r.run_number as number,
    status: r.status as string,
    conclusion: (r.conclusion as string | null) ?? null,
    branch: r.head_branch as string,
    event: r.event as string,
    createdAt: r.created_at as string,
    htmlUrl: r.html_url as string,
  }));
}

export async function runDetail(token: string, owner: string, repo: string, runId: number) {
  checkRepo(owner, repo);
  const b = repoBase(owner, repo);
  const [run, jobs] = await Promise.all([
    gh<J>(token, `${b}/actions/runs/${runId}`),
    gh<J>(token, `${b}/actions/runs/${runId}/jobs`, { query: { per_page: 30 } }),
  ]);
  return {
    id: run.id as number,
    name: run.name as string,
    status: run.status as string,
    conclusion: (run.conclusion as string | null) ?? null,
    branch: run.head_branch as string,
    headSha: run.head_sha as string,
    htmlUrl: run.html_url as string,
    jobs: ((jobs.jobs as J[]) ?? []).map((j) => ({
      id: j.id as number,
      name: j.name as string,
      status: j.status as string,
      conclusion: (j.conclusion as string | null) ?? null,
      failedSteps: ((j.steps as J[]) ?? []).filter((s) => s.conclusion === "failure").map((s) => s.name as string),
    })),
  };
}

/** Compact log summary: the error-looking lines plus the tail. Never the whole log. */
export async function jobLogs(token: string, owner: string, repo: string, jobId: number, tail = 6000) {
  checkRepo(owner, repo);
  const text = redact(await ghText(token, `${repoBase(owner, repo)}/actions/jobs/${jobId}/logs`));
  const errorLines = text
    .split("\n")
    .filter((l) => /error|failed|failure|exception/i.test(l))
    .slice(-30)
    .map((l) => l.replace(/^\S+Z\s/, "").slice(0, 300));
  return { errorLines, tail: text.slice(-tail), truncated: text.length > tail };
}

export async function listArtifacts(token: string, owner: string, repo: string, runId: number) {
  checkRepo(owner, repo);
  const data = await gh<J>(token, `${repoBase(owner, repo)}/actions/runs/${runId}/artifacts`);
  return ((data.artifacts as J[]) ?? []).map((a) => ({
    id: a.id as number,
    name: a.name as string,
    sizeBytes: a.size_in_bytes as number,
    expired: Boolean(a.expired),
    createdAt: a.created_at as string,
  }));
}

/**
 * Returns a short-lived signed GitHub download link. The app downloads directly from GitHub,
 * so large files (like an APK) never pass through Vercel.
 */
export async function artifactDownloadUrl(token: string, owner: string, repo: string, artifactId: number) {
  checkRepo(owner, repo);
  if (!Number.isInteger(artifactId) || artifactId <= 0) throw bad("Invalid artifact id.");
  const url = await ghRedirect(token, `${repoBase(owner, repo)}/actions/artifacts/${artifactId}/zip`);
  return { url };
}
