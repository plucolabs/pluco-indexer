/**
 * Retry a startup operation with exponential backoff. Free/serverless
 * Postgres (e.g. Neon scale-to-zero) can refuse or stall the first
 * connection while compute wakes; a one-shot cron run must survive that
 * instead of exiting before it indexes anything.
 */
export async function withRetry<T>(
  operation: () => Promise<T>,
  options: { attempts?: number; delayMs?: number; onRetry?: (error: unknown, attempt: number) => void } = {},
): Promise<T> {
  const attempts = options.attempts ?? 5;
  const delayMs = options.delayMs ?? 1_000;
  if (!Number.isSafeInteger(attempts) || attempts < 1) {
    throw new Error("Invalid attempts: expected a positive integer");
  }
  // Cap below setTimeout's 2^31-1 overflow, which would fire immediately.
  if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > 60_000) {
    throw new Error("Invalid delayMs: expected a number between 0 and 60000");
  }
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt === attempts) break;
      options.onRetry?.(error, attempt);
      await new Promise((resolve) => setTimeout(resolve, delayMs * 2 ** (attempt - 1)));
    }
  }
  throw lastError;
}

/**
 * Delay before the next poll. Failures back off exponentially, but never
 * faster than the configured poll interval: on free/serverless Postgres
 * POLL_MS is deliberately long (e.g. 900000) to let compute scale to
 * zero, and retrying an outage every 60s would keep it awake and burn
 * the free allowance the long interval exists to protect.
 */
export function pollDelayMs(pollMs: number, failures: number): number {
  if (failures <= 0) return pollMs;
  return Math.max(pollMs, Math.min(pollMs * 2 ** failures, 60_000));
}

/**
 * One-line error summary safe for host logs. RPC and database errors
 * routinely embed the full connection URL — including an RPC API key in
 * the path/query or a database password in userinfo — and host logs are
 * widely copied. Strip URL userinfo, path and query, keeping scheme and
 * host so the failing dependency is still identifiable.
 */
export function formatError(error: unknown): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return raw.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, (match) => {
    try {
      const url = new URL(match);
      return `${url.protocol}//${url.host}/…`;
    } catch {
      return "…";
    }
  });
}
