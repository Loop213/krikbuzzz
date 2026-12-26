/**
 * Error classification and bounded retry utilities for Prisma + Neon PostgreSQL.
 * Never logs credentials, tokens, or connection URLs.
 */

const TRANSIENT_PRISMA_CODES = new Set([
  'P1001', // Can't reach database server
  'P1002', // Database server timed out
  'P1008', // Operations timed out
  'P1017', // Server closed the connection
  'P2024', // Timed out fetching a connection from the pool
  'P2028', // Transaction API error (expired / already closed)
  'P2034', // Transaction failed due to write conflict / deadlock
]);

const UNCERTAIN_COMMIT_CODES = new Set([
  'P2028', // Commit could not be executed or timed out after server work
  'P1017', // Connection closed mid-transaction
  'P1008', // Operation timed out (server may have completed it)
]);

export function getPrismaErrorCode(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code : null;
}

export function isTransientDbError(err: unknown): boolean {
  const code = getPrismaErrorCode(err);
  if (code && TRANSIENT_PRISMA_CODES.has(code)) return true;

  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('transaction already closed') ||
    msg.includes('expired transaction') ||
    msg.includes('connection reset') ||
    msg.includes('connection terminated') ||
    msg.includes('connection closed') ||
    msg.includes('timed out') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('socket hang up') ||
    msg.includes('can\'t reach database server') ||
    msg.includes('could not serialize access') ||
    msg.includes('deadlock detected') ||
    msg.includes('server has closed the connection')
  );
}

export function isUncertainCommitError(err: unknown): boolean {
  const code = getPrismaErrorCode(err);
  if (code && UNCERTAIN_COMMIT_CODES.has(code)) return true;

  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('commit cannot be executed') ||
    msg.includes('transaction already closed') ||
    msg.includes('expired transaction') ||
    msg.includes('connection terminated') ||
    msg.includes('connection reset') ||
    msg.includes('socket hang up') ||
    msg.includes('operation timed out')
  );
}

export function computeBackoffMs(attempt: number, baseMs = 250, maxMs = 4000): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt - 1)));
  const jitter = Math.floor(Math.random() * Math.max(50, exp * 0.25));
  return Math.min(maxMs, exp + jitter);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

export async function retryTransientDbOp<T>(
  op: (attempt: number) => Promise<T>,
  options: {
    maxRetries?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    onRetry?: (attempt: number, err: unknown, delayMs: number) => void;
  } = {}
): Promise<{ result: T; retries: number }> {
  const maxRetries = Math.max(0, Math.min(5, options.maxRetries ?? 3));
  let attempt = 0;

  while (true) {
    try {
      const result = await op(attempt);
      return { result, retries: attempt };
    } catch (err) {
      if (attempt >= maxRetries || !isTransientDbError(err)) {
        throw err;
      }
      attempt += 1;
      const delayMs = computeBackoffMs(attempt, options.baseDelayMs ?? 250, options.maxDelayMs ?? 4000);
      options.onRetry?.(attempt, err, delayMs);
      await sleep(delayMs);
    }
  }
}

export function sanitizeDbErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  // Redact any accidental credential/URL fragments
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[REDACTED_DB_URL]')
    .replace(/key=[^&\s'"]+/gi, 'key=[REDACTED]')
    .slice(0, 400);
}
