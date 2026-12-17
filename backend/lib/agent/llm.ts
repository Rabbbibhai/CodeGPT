import { routeChat, type RouteConfig } from "@/lib/ai/router";
import type { ChatTurn } from "@/lib/ai/types";
import { checkPath } from "@/lib/github/ops";
import { containsSecret } from "@/lib/memory/redact";
import type { PendingFile } from "./types";

/** Non-streaming completion with a hard time limit, so one step always fits in a serverless request. */
export async function complete(config: RouteConfig, messages: ChatTurn[], timeoutMs = 48_000): Promise<string> {
  const signal = AbortSignal.timeout(timeoutMs);
  let text = "";
  try {
    for await (const ev of routeChat(config, messages, signal)) {
      if (ev.type === "delta") text += ev.text;
    }
  } catch (e) {
    if (signal.aborted) throw new Error("The AI model took too long to answer.");
    throw e;
  }
  return text;
}

export function parseJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/```(?:json)?/gi, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface ParsedFiles {
  files: PendingFile[];
  diagnosis: string;
  rejected: string[];
}

const MAX_FILE_CHARS = 120_000;
const FILE_START = /^===\s*FILE:\s*(.+?)\s*===\s*$/;
const FILE_END = /^===\s*END\s*===\s*$/;

function stripFences(lines: string[]): string[] {
  const out = [...lines];
  while (out.length > 0 && out[0].trim() === "") out.shift();
  while (out.length > 0 && out[out.length - 1].trim() === "") out.pop();
  if (out.length >= 2 && /^```/.test(out[0].trim()) && out[out.length - 1].trim() === "```") {
    return out.slice(1, -1);
  }
  return out;
}

/**
 * Parses "===FILE: path=== ... ===END===" blocks. A block without its END marker was cut off
 * mid-file, so it is rejected instead of being committed half-written. The AI is never allowed to
 * write under .github/, to write .env files, or to include anything that looks like a secret.
 */
export function parseFiles(raw: string, maxFiles: number): ParsedFiles {
  const files: PendingFile[] = [];
  const rejected: string[] = [];
  let diagnosis = "";
  let current: { path: string; lines: string[] } | null = null;

  const accept = (path: string, lines: string[]) => {
    const content = stripFences(lines).join("\n") + "\n";
    try {
      checkPath(path);
    } catch {
      rejected.push(`${path} (invalid path)`);
      return;
    }
    const base = path.split("/").pop() ?? path;
    if (path.startsWith(".github/") || /^\.env/i.test(base)) {
      rejected.push(`${path} (not allowed)`);
    } else if (content.length > MAX_FILE_CHARS) {
      rejected.push(`${path} (too large)`);
    } else if (containsSecret(content)) {
      rejected.push(`${path} (looks like it contains a secret)`);
    } else if (files.length < maxFiles && !files.some((f) => f.path === path)) {
      files.push({ path, content });
    }
  };

  for (const line of raw.split(/\r?\n/)) {
    const start = FILE_START.exec(line);
    if (start) {
      if (current) rejected.push(`${current.path} (incomplete)`);
      current = { path: start[1].replace(/^`+|`+$/g, "").trim(), lines: [] };
      continue;
    }
    if (FILE_END.test(line)) {
      if (current) accept(current.path, current.lines);
      current = null;
      continue;
    }
    if (current) {
      current.lines.push(line);
    } else if (!diagnosis) {
      const d = /^DIAGNOSIS:\s*(.*)$/.exec(line);
      if (d) diagnosis = d[1].slice(0, 400);
    }
  }
  if (current) rejected.push(`${current.path} (incomplete)`);
  return { files, diagnosis, rejected };
}
