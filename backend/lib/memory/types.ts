export type MemLayer = "core" | "archive";
export type MemKind = "pref" | "instruction" | "stack" | "fact" | "decision" | "note";
export const MEM_KINDS: MemKind[] = ["pref", "instruction", "stack", "fact", "decision", "note"];

/** What is packed into compact_memories.payload. Short keys keep the blob small. */
export interface MemPayload {
  k: MemKind;
  t: string;
  s?: string;
}

/** Decoded form returned to the app. */
export interface MemoryRecord {
  id: string;
  layer: MemLayer;
  kind: MemKind;
  text: string;
  subject: string | null;
  importance: number;
  updatedAt: string;
}

export const TEXT_FIELDS = ["stack", "arch", "status", "deploy", "repo"] as const;
export const LIST_FIELDS = ["decisions", "done", "todo", "errors", "files"] as const;
export type TextField = (typeof TEXT_FIELDS)[number];
export type ListField = (typeof LIST_FIELDS)[number];

/** Per-project memory: one compact blob per project in project_memories.payload. */
export interface ProjectMem {
  stack?: string;
  arch?: string;
  status?: string;
  deploy?: string;
  repo?: string;
  decisions: string[];
  done: string[];
  todo: string[];
  errors: string[];
  files: string[];
}

export interface ProjectOps {
  set?: Partial<Record<TextField, string>>;
  add?: Partial<Record<ListField, string[]>>;
  remove?: Partial<Record<ListField, string[]>>;
}
