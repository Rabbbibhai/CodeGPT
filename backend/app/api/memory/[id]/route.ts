import { NextResponse } from "next/server";
import { errorResponse, HttpError, requireUser } from "@/lib/auth";
import { userClient } from "@/lib/db";
import { deleteMemory, updateMemoryText } from "@/lib/memory/store";
import { rateLimit } from "@/lib/rateLimit";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  try {
    const { user, token } = await requireUser(req);
    rateLimit(`memory:${user.id}`, 30);
    if (!UUID.test(params.id)) throw new HttpError(400, "Invalid id");

    let body: { text?: unknown };
    try {
      body = await req.json();
    } catch {
      throw new HttpError(400, "Invalid JSON body");
    }
    if (typeof body.text !== "string") throw new HttpError(400, "text is required");

    const result = await updateMemoryText(userClient(token), params.id, body.text);
    if (result === "not_found") throw new HttpError(404, "Memory not found");
    if (result === "duplicate") throw new HttpError(409, "An identical memory already exists");
    if (result === "invalid") throw new HttpError(400, "Memory is too short, or looks like it contains a secret");
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  try {
    const { user, token } = await requireUser(req);
    rateLimit(`memory:${user.id}`, 30);
    if (!UUID.test(params.id)) throw new HttpError(400, "Invalid id");
    const deleted = await deleteMemory(userClient(token), params.id);
    if (!deleted) throw new HttpError(404, "Memory not found");
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
