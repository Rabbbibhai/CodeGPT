import type { SupabaseClient } from "@supabase/supabase-js";
import { HttpError } from "@/lib/auth";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { fromBytea, toBytea } from "@/lib/memory/codec";

// "repo" covers private repositories, branches, commits, pull requests and Actions.
// "workflow" is required to create or edit files under .github/workflows.
// Deliberately NOT requested: delete_repo, admin:org, user or gist scopes.
export const GITHUB_SCOPES = ["repo", "workflow"];

function clientId(): string {
  const id = process.env.GITHUB_CLIENT_ID;
  if (!id) throw new HttpError(500, "GitHub is not configured on the server (GITHUB_CLIENT_ID is missing).");
  return id;
}

export interface DeviceStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type DevicePoll =
  | { status: "pending" }
  | { status: "slow_down"; interval: number }
  | { status: "expired" }
  | { status: "denied" }
  | { status: "authorized"; token: string; scopes: string[] };

async function githubForm(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "jarvis-backend" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok && !json.error) throw new HttpError(502, "GitHub is unavailable right now. Try again.");
  return json;
}

export async function startDeviceFlow(): Promise<DeviceStart> {
  const json = await githubForm("https://github.com/login/device/code", {
    client_id: clientId(),
    scope: GITHUB_SCOPES.join(" "),
  });
  if (typeof json.device_code !== "string" || typeof json.user_code !== "string") {
    console.error("[github] device flow start failed:", json.error, json.error_description);
    throw new HttpError(502, "Could not start GitHub sign-in. Check that Device Flow is enabled for the OAuth app.");
  }
  return {
    deviceCode: json.device_code,
    userCode: json.user_code,
    verificationUri: typeof json.verification_uri === "string" ? json.verification_uri : "https://github.com/login/device",
    expiresIn: Number(json.expires_in) || 900,
    interval: Number(json.interval) || 5,
  };
}

export async function pollDeviceFlow(deviceCode: string): Promise<DevicePoll> {
  const json = await githubForm("https://github.com/login/oauth/access_token", {
    client_id: clientId(),
    device_code: deviceCode,
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
  });
  if (typeof json.access_token === "string") {
    const scopes = typeof json.scope === "string" ? json.scope.split(/[ ,]+/).filter(Boolean) : [];
    return { status: "authorized", token: json.access_token, scopes };
  }
  switch (json.error) {
    case "authorization_pending":
      return { status: "pending" };
    case "slow_down":
      return { status: "slow_down", interval: Number(json.interval) || 10 };
    case "expired_token":
      return { status: "expired" };
    case "access_denied":
      return { status: "denied" };
    default:
      console.error("[github] device flow poll error:", json.error, json.error_description);
      throw new HttpError(502, "GitHub sign-in failed. Start again.");
  }
}

export async function fetchGithubLogin(token: string): Promise<string> {
  const res = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "jarvis-backend",
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new HttpError(502, "GitHub accepted the sign-in but the account could not be read.");
  const json = (await res.json()) as { login?: string };
  if (!json.login) throw new HttpError(502, "GitHub did not return an account name.");
  return json.login;
}

/** Stores the token encrypted. Acts as the signed-in user, so Row Level Security limits it to their own row. */
export async function saveGithubConnection(
  db: SupabaseClient,
  userId: string,
  token: string,
  login: string,
  scopes: string[],
): Promise<void> {
  const { error } = await db.from("connected_accounts").upsert(
    {
      user_id: userId,
      provider: "github",
      external_id: login,
      scopes,
      token_ciphertext: toBytea(encryptSecret(token)),
      expires_at: null,
    },
    { onConflict: "user_id,provider" },
  );
  if (error) {
    console.error("[github] saving connection failed:", error.message);
    throw new HttpError(500, "Could not save the GitHub connection.");
  }
}

/** Returns the decrypted GitHub token for the signed-in user, or throws a readable error. */
export async function getGithubToken(db: SupabaseClient): Promise<string> {
  const { data, error } = await db
    .from("connected_accounts")
    .select("token_ciphertext")
    .eq("provider", "github")
    .maybeSingle();
  if (error) {
    console.error("[github] reading connection failed:", error.message);
    throw new HttpError(500, "Could not read the GitHub connection.");
  }
  if (!data) throw new HttpError(409, "GitHub is not connected. Connect it from the GitHub screen.");
  try {
    return decryptSecret(fromBytea(data.token_ciphertext));
  } catch {
    throw new HttpError(409, "The stored GitHub connection could not be read. Reconnect GitHub.");
  }
}
