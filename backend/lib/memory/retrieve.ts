import type { SupabaseClient } from "@supabase/supabase-js";
import { renderProject } from "./projectMem";
import { getProjectMemory, loadCore, searchArchive } from "./store";
import { keywords } from "./text";

const MAX_CONTEXT_CHARS = 3500;

export interface ProjectRef {
  id: string;
  name: string;
}

export interface MemoryContext {
  /** Compact text for the system prompt. Empty when there is nothing relevant. */
  text: string;
  projectId: string | null;
  projects: ProjectRef[];
  coreTexts: string[];
}

const EMPTY: MemoryContext = { text: "", projectId: null, projects: [], coreTexts: [] };

/** Picks the project whose name the user mentioned (longest match wins), else the conversation's project. */
function detectProject(projects: ProjectRef[], message: string, fallbackId: string | null): ProjectRef | null {
  const lower = message.toLowerCase();
  const matches = projects
    .filter((p) => p.name.trim().length >= 3 && lower.includes(p.name.trim().toLowerCase()))
    .sort((a, b) => b.name.length - a.name.length);
  if (matches.length > 0) return matches[0];
  return projects.find((p) => p.id === fallbackId) ?? null;
}

/**
 * Retrieves only what is relevant to this message: core memory (small, always), the referenced
 * project's memory, and a few archive memories matched by keyword. Never throws, so a memory
 * failure can't break chat.
 */
export async function buildMemoryContext(
  db: SupabaseClient,
  message: string,
  conversationProjectId: string | null,
): Promise<MemoryContext> {
  try {
    const [core, projectsRes, related] = await Promise.all([
      loadCore(db),
      db.from("projects").select("id,name").eq("status", "active").limit(50),
      searchArchive(db, keywords(message)),
    ]);
    const projects: ProjectRef[] = (projectsRes.data ?? []).map((p) => ({ id: p.id as string, name: p.name as string }));
    const project = detectProject(projects, message, conversationProjectId);

    const lines: string[] = [];
    if (core.length > 0) {
      lines.push("About the user:");
      for (const r of core) lines.push(`- ${r.text}`);
    }
    if (project) {
      const stored = await getProjectMemory(db, project.id);
      if (stored) lines.push(renderProject(project.name, stored.mem));
    }
    if (related.length > 0) {
      lines.push("Possibly relevant notes:");
      for (const r of related) lines.push(`- ${r.text}`);
    }

    return {
      text: lines.join("\n").slice(0, MAX_CONTEXT_CHARS),
      projectId: project?.id ?? null,
      projects,
      coreTexts: core.slice(0, 15).map((r) => r.text),
    };
  } catch (e) {
    console.error("[memory] retrieval failed:", e);
    return EMPTY;
  }
}
