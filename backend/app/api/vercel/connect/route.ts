import { NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { errorResponse, HttpError, requireUser } from "@/lib/auth";
import { saveConnection } from "@/lib/connections";
import { userClient } from "@/lib/db";
import { rateLimit } from "@/lib/rateLimit";
import { VercelError } from "@/lib/vercel/api";
import { verifyToken } from "@/lib/vercel/ops";

export const dynamic = "force-dynamic";

/** Validates a pasted Vercel access token and stores it encrypted. The token is never returned or logged. */
export async function POST(req: Request) {
  try {
    const { user, token: jwt } = await requireUser(req);
    rateLimit(`vc-connect:${user.id}`, 6);

    let body: { token?: unknown };
    try {
      body = await req.json();
    } catch {
      throw new HttpError(400, "Invalid JSON body");
    }
    const token = typeof body.token === "string" ? body.token.trim() : "";
    if (token.length < 16 || token.length > 500 || /\s/.test(token)) {
      throw new HttpError(400, "That does not look like a Vercel access token.");
    }

    const { username, teamId } = await verifyToken(token);
    const db = userClient(jwt);
    await saveConnection(db, user.id, "vercel", token, username, teamId ? [`team:${teamId}`] : []);
    await audit(db, user.id, `Connected Vercel account ${username}`);
    return NextResponse.json({ username });
  } catch (e) {
    if (e instanceof VercelError) {
      const message = e.kind === "auth" ? "Vercel rejected that token. Check that you copied all of it." : e.message;
      return NextResponse.json({ error: message, code: e.kind }, { status: e.kind === "auth" ? 400 : 502 });
    }
    return errorResponse(e);
  }
}
