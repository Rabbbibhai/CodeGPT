import type { RouteConfig } from "@/lib/ai/router";
import { checkPath } from "@/lib/github/ops";
import { complete, parseJsonObject } from "./llm";
import type { AgentPlan, PlannedFile, TaskKind } from "./types";

export interface RepoInfo {
  fullName: string;
  description: string | null;
  defaultBranch: string;
}

const SYSTEM = `You are the planning module of JARVIS, an autonomous coding agent. Reply with ONLY one JSON object, no prose and no code fences:
{"kind":"android_app|web_app|custom","summary":string,"appId":string,"conventions":string,"repo":{"name":string,"existing":string|null,"private":boolean},"files":[{"path":string,"purpose":string}]}
Rules:
- kind: android_app = a Kotlin and Jetpack Compose Android app built with Gradle. web_app = a Node project built with npm. custom = anything else (no automated build).
- summary: one or two sentences describing what will be built or changed.
- repo.existing: the owner/name of one of the user's repositories ONLY if the request clearly refers to it, otherwise null. repo.name: a short GitHub-safe name (letters, digits, dashes) for a new repository when existing is null. repo.private: true unless the user asked for public.
- appId: for android_app a valid application id such as com.example.myapp, otherwise an empty string.
- conventions: at most 500 characters of naming and architecture rules that every file must follow (package name, main classes, screen names, libraries).
- files: every file to create, at most 25, each with a one-sentence purpose. Do not list .github/ files, .gitignore, gradle wrapper files, binary files or secrets. For android_app include settings.gradle.kts, build.gradle.kts, gradle.properties, app/build.gradle.kts, app/src/main/AndroidManifest.xml and the Kotlin sources. For web_app include package.json.
- Keep the scope small and buildable. A few files that compile are better than many ambitious files that do not.`;

const ANDROID_REQUIRED: PlannedFile[] = [
  { path: "settings.gradle.kts", purpose: "Gradle settings: repositories and the :app module" },
  { path: "build.gradle.kts", purpose: "Root Gradle build declaring plugin versions" },
  { path: "gradle.properties", purpose: "Gradle properties (AndroidX, JVM arguments)" },
  { path: "app/build.gradle.kts", purpose: "App module configuration and dependencies" },
  { path: "app/src/main/AndroidManifest.xml", purpose: "Manifest declaring the launcher activity" },
];

const APP_ID = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const MAX_FILES = 30;

const str = (v: unknown, max: number): string =>
  typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "";

function repoSlug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "jarvis-project"
  );
}

const rand4 = () => Math.random().toString(36).slice(2, 6);

export async function createPlan(args: {
  config: RouteConfig;
  goal: string;
  memoryText: string;
  repos: RepoInfo[];
}): Promise<AgentPlan> {
  const repoList =
    args.repos
      .slice(0, 30)
      .map((r) => `- ${r.fullName}${r.description ? `: ${r.description.slice(0, 80)}` : ""}`)
      .join("\n") || "(none)";
  const user =
    `Request: ${args.goal}\n\n` +
    `What JARVIS remembers:\n${args.memoryText || "(nothing relevant)"}\n\n` +
    `The user's repositories:\n${repoList}`;

  const raw = await complete(args.config, [
    { role: "system", content: SYSTEM },
    { role: "user", content: user },
  ]);
  const parsed = parseJsonObject(raw);
  if (!parsed) throw new Error("The planner did not return a usable plan. Try rephrasing the request.");

  const kind: TaskKind = parsed.kind === "android_app" || parsed.kind === "web_app" ? parsed.kind : "custom";
  const summary = str(parsed.summary, 400) || args.goal.slice(0, 200);
  const rawAppId = str(parsed.appId, 80);
  const appId = kind === "android_app" ? (APP_ID.test(rawAppId) ? rawAppId : "com.jarvis.generated") : undefined;

  const repoObj = (parsed.repo && typeof parsed.repo === "object" ? parsed.repo : {}) as Record<string, unknown>;
  const existingName = str(repoObj.existing, 140).toLowerCase();
  const existing = existingName ? args.repos.find((r) => r.fullName.toLowerCase() === existingName) : undefined;

  let name = repoSlug(str(repoObj.name, 60) || summary);
  const taken = new Set(args.repos.map((r) => (r.fullName.split("/")[1] ?? "").toLowerCase()));
  if (!existing && taken.has(name)) name = `${name.slice(0, 34)}-${rand4()}`;

  const files: PlannedFile[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(parsed.files) ? parsed.files : []) {
    const o = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const path = str(o.path, 300).replace(/^\.?\//, "");
    if (!path || seen.has(path) || path.startsWith(".github/") || path === ".gitignore") continue;
    try {
      checkPath(path);
    } catch {
      continue;
    }
    seen.add(path);
    files.push({ path, purpose: str(o.purpose, 200) || "Part of the project" });
    if (files.length >= 25) break;
  }
  if (kind === "android_app") {
    for (const required of [...ANDROID_REQUIRED].reverse()) {
      if (!seen.has(required.path)) {
        files.unshift({ ...required });
        seen.add(required.path);
      }
    }
  }
  if (kind === "web_app" && !seen.has("package.json")) {
    files.unshift({ path: "package.json", purpose: "Project manifest with a build script" });
  }
  if (files.length === 0) throw new Error("The plan did not list any files to create.");

  const create = !existing;
  return {
    v: 1,
    kind,
    summary,
    conventions: str(parsed.conventions, 600),
    appId,
    repo: {
      fullName: existing?.fullName ?? null,
      name: existing ? existing.fullName.split("/")[1] : name,
      create,
      private: repoObj.private !== false,
      defaultBranch: existing?.defaultBranch,
    },
    branch: create ? "main" : `jarvis/${repoSlug(summary).slice(0, 30)}-${rand4()}`,
    files: files.slice(0, MAX_FILES),
    pending: [],
    phase: "plan_approval",
    build: { attempt: 1 },
    commits: [],
    committedPaths: [],
  };
}
