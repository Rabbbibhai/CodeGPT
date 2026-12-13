import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { HttpError } from "@/lib/auth";

/** A Supabase client that acts as the signed-in user, so Row Level Security applies to every query. */
export function userClient(token: string): SupabaseClient {
  const url = process.env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new HttpError(500, "Server is not configured");
  return createClient(url, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
