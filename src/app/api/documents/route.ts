import { NextResponse } from "next/server";
import { queryAsUser } from "@/lib/db";
import { rowToSummary } from "@/lib/ingestion/ingest";
import { requireUser, unauthorizedResponse } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  let user;
  try {
    user = await requireUser();
  } catch (err) {
    const res = unauthorizedResponse(err);
    if (res) return res;
    throw err;
  }

  try {
    const rows = await queryAsUser(
      user.id,
      `select * from documents where owner_id = $1 order by created_at desc`,
      [user.id],
    );
    return NextResponse.json({ documents: rows.map((r) => rowToSummary(r as never)) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to list documents.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
