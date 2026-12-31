import { NextRequest, NextResponse } from "next/server";
import { internalScheduling } from "@/connectors";
import { HTTP_ROUTES, HTTP_STATUS } from "@/connectors/http";
import { sameSecret } from "@/lib/secrets";
import {
  SchedulingError,
  type SchedulingErrorCode,
  type SchedulingPort,
} from "@/modules/assistant/contract";

const fail = (code: SchedulingErrorCode, message: string, status = HTTP_STATUS[code]) =>
  NextResponse.json({ code, message }, { status });

/** Finds which contract method an address stands for. */
function match(method: string, path: string[]) {
  for (const [name, route] of Object.entries(HTTP_ROUTES)) {
    const [routeMethod, template] = route.split(" ");
    const parts = template.slice(1).split("/");
    if (routeMethod !== method || parts.length !== path.length) continue;
    if (parts.every((part, i) => part === "{id}" || part === path[i])) {
      return { name: name as keyof SchedulingPort, id: path[parts.indexOf("{id}")] };
    }
  }
  return null;
}

/**
 * This clinic's calendar for other systems, and the reference for customers
 * who connect theirs. Off unless SCHEDULING_SERVER_KEY is set.
 */
async function handle(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const key = process.env.SCHEDULING_SERVER_KEY;
  if (!key) return fail("NOT_FOUND", "Not available");
  if (!sameSecret(req.headers.get("authorization") ?? "", `Bearer ${key}`)) {
    return fail("FORBIDDEN", "Wrong or missing key", 401);
  }
  const target = match(req.method, (await params).path);
  if (!target) return fail("NOT_FOUND", "Unknown address");

  const { limit, statuses, ...query } = Object.fromEntries(req.nextUrl.searchParams);
  const input =
    req.method === "GET"
      ? {
          ...query,
          ...(limit && { limit: Number(limit) }),
          ...(statuses && { statuses: statuses.split(",") }),
        }
      : { ...(await req.json().catch(() => null)), ...(target.id && { appointmentId: target.id }) };
  try {
    const port = internalScheduling({ channel: { name: "API" } });
    // Every method checks its own input against the contract
    const run = port[target.name] as (input: unknown) => Promise<unknown>;
    return NextResponse.json(await run(input));
  } catch (err) {
    if (err instanceof SchedulingError) return fail(err.code, err.message);
    throw err;
  }
}

export { handle as GET, handle as POST };
