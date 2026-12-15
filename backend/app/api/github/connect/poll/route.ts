import { NextResponse } from "next/server";
import { errorResponse, HttpError, requireUser } from "@/lib/auth";
import { userClient } from "@/lib/db";
import { fetchGithubLogin, pollDeviceFlow, saveGithubConnection } from "@/lib/github/account";
import { rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

/** Step 2: the app polls until the user approves. On approval the token is stored encrypted. */
export async function POST(req: Request) {
  try {
    const { user, token } = await requireUser(req);
    rateLimit(`gh-poll:${user.id}`, 30);

    let body: { deviceCode?: unknown };
    try {
      body = await req.json();
    } catch {
      throw new HttpError(400, "Invalid JSON body");
    }
    const deviceCode = typeof body.deviceCode === "string" ? body.deviceCode : "";
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(deviceCode)) throw new HttpError(400, "Invalid device code");

    const result = await pollDeviceFlow(deviceCode);
    if (result.status !== "authorized") return NextResponse.json(result);

    const login = await fetchGithubLogin(result.token);
    await saveGithubConnection(userClient(token), user.id, result.token, login, result.scopes);
    return NextResponse.json({ status: "connected", login, scopes: result.scopes });
  } catch (e) {
    return errorResponse(e);
  }
}
