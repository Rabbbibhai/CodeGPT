import { HttpError } from "./auth";

// Best-effort fixed-window limiter. On serverless each instance has its own memory,
// so this only blunts bursts; durable limits come with the usage tracking in Stage 7.
const windows = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(key: string, limit = 60, windowMs = 60_000): void {
  const now = Date.now();
  const entry = windows.get(key);
  if (!entry || entry.resetAt <= now) {
    if (windows.size > 5000) windows.clear();
    windows.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  entry.count += 1;
  if (entry.count > limit) throw new HttpError(429, "Too many requests. Try again shortly.");
}
