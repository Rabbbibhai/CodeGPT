import { containsSecret } from "./redact";
import { normalize } from "./text";
import { LIST_FIELDS, TEXT_FIELDS, type ProjectMem, type ProjectOps } from "./types";

const MAX_ITEMS = 25;
const MAX_ITEM_CHARS = 200;

export function emptyProject(): ProjectMem {
  return { decisions: [], done: [], todo: [], errors: [], files: [] };
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, MAX_ITEM_CHARS);

/** Applies extractor output to a project's memory. Pure, capped in size, and never stores secrets. */
export function applyOps(mem: ProjectMem, ops: ProjectOps): ProjectMem {
  const next: ProjectMem = {
    ...mem,
    decisions: [...mem.decisions],
    done: [...mem.done],
    todo: [...mem.todo],
    errors: [...mem.errors],
    files: [...mem.files],
  };

  for (const field of TEXT_FIELDS) {
    const value = ops.set?.[field];
    if (typeof value === "string" && value.trim() && !containsSecret(value)) next[field] = clean(value);
  }

  for (const field of LIST_FIELDS) {
    for (const removal of ops.remove?.[field] ?? []) {
      const key = normalize(removal);
      if (!key) continue;
      next[field] = next[field].filter((item) => {
        const n = normalize(item);
        return n !== key && !(key.length >= 8 && n.includes(key));
      });
    }
    for (const addition of ops.add?.[field] ?? []) {
      const value = clean(addition);
      if (!value || containsSecret(value)) continue;
      const key = normalize(value);
      if (next[field].some((item) => normalize(item) === key)) continue;
      next[field].push(value);
    }
    if (next[field].length > MAX_ITEMS) next[field] = next[field].slice(-MAX_ITEMS);
  }
  return next;
}

/** Compact text form for the AI context. */
export function renderProject(name: string, mem: ProjectMem): string {
  const lines = [`Project "${name}":`];
  for (const field of TEXT_FIELDS) {
    const value = mem[field];
    if (value) lines.push(`${field}: ${value}`);
  }
  for (const field of LIST_FIELDS) {
    const items = mem[field];
    if (items.length) lines.push(`${field}: ${items.join("; ")}`);
  }
  return lines.join("\n");
}
