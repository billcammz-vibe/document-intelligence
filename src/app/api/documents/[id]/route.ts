import { NextResponse } from "next/server";
import { queryAsUser } from "@/lib/db";
import { requireUser, unauthorizedResponse } from "@/lib/auth";

export const runtime = "nodejs";

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  let user;
  try {
    user = await requireUser();
  } catch (err) {
    const res = unauthorizedResponse(err);
    if (res) return res;
    throw err;
  }

  const { id } = await params;
  try {
    // A nonexistent id and someone else's document both land here as the
    // same 404 -- never confirm which it was.
    const rows = await queryAsUser(
      user.id,
      `delete from documents where id = $1 and owner_id = $2 returning id`,
      [id, user.id],
    );
    if (rows.length === 0) {
      return NextResponse.json({ error: "Not found." }, { status: 404 });
    }
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to delete.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
