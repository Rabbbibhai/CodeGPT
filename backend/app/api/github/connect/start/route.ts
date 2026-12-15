import { NextResponse } from "next/server";
import { errorResponse, requireUser } from "@/lib/auth";
import { startDeviceFlow } from "@/lib/github/account";
import { rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

/** Step 1 of connecting GitHub: returns a short code for the user to enter at github.com/login/device. */
export async function POST(req: Request) {
  try {
    const { user } = await requireUser(req);
    rateLimit(`gh-connect:${user.id}`, 10);
    return NextResponse.json(await startDeviceFlow());
  } catch (e) {
    return errorResponse(e);
  }
}
