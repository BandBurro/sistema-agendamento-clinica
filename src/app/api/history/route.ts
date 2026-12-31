import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-helpers";
import { isAuditEntity, listHistory } from "@/modules/history";

/** Who changed what: `?entity=` for one kind of record, `?page=` for older ones. */
export async function GET(req: NextRequest) {
  const { error } = await requireAuth(["ADMIN"]);
  if (error) return error;
  const params = req.nextUrl.searchParams;
  const entity = params.get("entity");
  const page = Math.max(1, Math.floor(Number(params.get("page"))) || 1);
  return NextResponse.json(await listHistory(page, isAuditEntity(entity) ? entity : undefined));
}
