import { after } from "next/server";

const QUIET_MS = 10 * 60_000;
const lastAlert = new Map<string, number>();

/**
 * Logs an error and, when ERROR_WEBHOOK_URL is set, alerts whoever looks after
 * the system. The alert names the place and kind of error only: messages can
 * quote patient data, which stays in the logs. One alert per place every ten
 * minutes on each server instance.
 */
export function reportError(where: string, err: unknown, context?: object) {
  console.error(`[${where}]`, ...(context ? [context] : []), err);
  try {
    after(() => alertError(where, err));
  } catch {
    // Outside a request there is nothing to wait for
    void alertError(where, err);
  }
}

export async function alertError(where: string, err: unknown): Promise<void> {
  const url = process.env.ERROR_WEBHOOK_URL;
  const now = Date.now();
  if (!url || now - (lastAlert.get(where) ?? -Infinity) < QUIET_MS) return;
  lastAlert.set(where, now);
  const kind = err instanceof Error ? err.name : "Error";
  const code = (err as { code?: unknown } | null)?.code;
  const text = `⚠️ Erro no sistema da clínica: ${where} (${kind}${typeof code === "string" ? ` ${code}` : ""})`;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    console.error("[report-error] alert failed");
  }
}
