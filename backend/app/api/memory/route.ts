import { NextResponse } from "next/server";
import { errorResponse, requireUser } from "@/lib/auth";
import { userClient } from "@/lib/db";
import { listMemories, listProjectMemories } from "@/lib/memory/store";
import { rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

/** Decoded memories for the Memory screen. The app never sees the binary blobs. */
export async function GET(req: Request) {
  try {
    const { user, token } = await requireUser(req);
    rateLimit(`memory:${user.id}`, 30);
    const db = userClient(token);
    const [records, projects] = await Promise.all([listMemories(db), listProjectMemories(db)]);
    return NextResponse.json({
      core: records.filter((r) => r.layer === "core"),
      archive: records.filter((r) => r.layer === "archive"),
      projects,
    });
  } catch (e) {
    return errorResponse(e);
  }
}
