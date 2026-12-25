import type { SupabaseClient } from "@supabase/supabase-js";
import { HttpError } from "@/lib/auth";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { fromBytea, toBytea } from "@/lib/memory/codec";

export type ConnProvider = "vercel" | "supabase";

const NAMES: Record<ConnProvider, string> = { vercel: "Vercel", supabase: "Supabase" };

/** Stores a third-party token AES-256-GCM encrypted. Acts as the signed-in user, so RLS limits it to their own row. */
export async function saveConnection(
  db: SupabaseClient,
  userId: string,
  provider: ConnProvider,
  token: string,
  externalId: string,
  scopes: string[] = [],
): Promise<void> {
  const { error } = await db.from("connected_accounts").upsert(
    {
      user_id: userId,
      provider,
      external_id: externalId.slice(0, 100),
      scopes,
      token_ciphertext: toBytea(encryptSecret(token)),
      expires_at: null,
    },
    { onConflict: "user_id,provider" },
  );
  if (error) {
    console.error(`[${provider}] saving connection failed:`, error.message);
    throw new HttpError(500, `Could not save the ${NAMES[provider]} connection.`);
  }
}

export interface Connection {
  token: string;
  scopes: string[];
  externalId: string | null;
}

export async function getConnection(db: SupabaseClient, provider: ConnProvider): Promise<Connection> {
  const { data, error } = await db
    .from("connected_accounts")
    .select("token_ciphertext,scopes,external_id")
    .eq("provider", provider)
    .maybeSingle();
  if (error) {
    console.error(`[${provider}] reading connection failed:`, error.message);
    throw new HttpError(500, `Could not read the ${NAMES[provider]} connection.`);
  }
  if (!data) throw new HttpError(409, `${NAMES[provider]} is not connected. Connect it from its screen.`);
  try {
    return {
      token: decryptSecret(fromBytea(data.token_ciphertext)),
      scopes: (data.scopes as string[] | null) ?? [],
      externalId: (data.external_id as string | null) ?? null,
    };
  } catch {
    throw new HttpError(409, `The stored ${NAMES[provider]} connection could not be read. Reconnect ${NAMES[provider]}.`);
  }
}
