import type { Instrumentation } from "next";

/** Errors no route caught. Next.js logs them itself; this adds the alert. */
export const onRequestError: Instrumentation.onRequestError = async (err, _request, context) => {
  if (process.env.NEXT_RUNTIME === "edge") return;
  const { alertError } = await import("@/lib/report-error");
  await alertError(context.routePath, err);
};
