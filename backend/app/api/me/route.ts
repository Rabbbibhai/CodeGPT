import { NextResponse } from "next/server";
import { errorResponse, requireUser } from "@/lib/auth";
import { rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const { user } = await requireUser(req);
    rateLimit(`me:${user.id}`);
    return NextResponse.json({ id: user.id, email: user.email });
  } catch (e) {
    return errorResponse(e);
  }
}
