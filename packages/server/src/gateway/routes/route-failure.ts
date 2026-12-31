// A route that answers the client may not swallow the reason: routeFailure logs and answers in
// one call, taking method and path from the request so the log cannot drift from the endpoint.

import type { Context } from 'hono';
import type { ZodError } from 'zod';
import type { createLogger } from '../../logger.js';
import { PlainError } from '../../plain-error.js';

type Logger = ReturnType<typeof createLogger>;

export interface RouteFailureOptions {
  status?: 400 | 401 | 403 | 404 | 409 | 422 | 500 | 502 | 503;
  /** What the person is told, unless the error is itself written for them; the error's own text is only logged. */
  message: string;
  level?: 'warn' | 'error';
}

export function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function routeFailure(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  c: Context<any>,
  logger: Logger,
  err: unknown,
  opts: RouteFailureOptions,
): Response {
  const status = opts.status ?? 500;
  noteRouteFailure(c, logger, err, opts.level ?? (status >= 500 ? 'error' : 'warn'), status);
  const message = err instanceof PlainError ? err.message : opts.message;
  return c.json({ ok: false, error: message }, status);
}

/** The same log record for a catch that degrades to a fallback and answers 200. */
export function noteRouteFailure(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  c: Context<any>,
  logger: Logger,
  err: unknown,
  level: 'warn' | 'error' = 'warn',
  status?: number,
): void {
  const method = safeRead(() => c.req.method) ?? '?';
  const path = safeRead(() => c.req.path) ?? '?';
  const agentId = safeRead(() => c.req.param('agentId') ?? '');   // files the line under its agent
  logger[level](`${method} ${path} failed: ${errorMessageOf(err)}`, {
    method,
    path,
    ...(status === undefined ? {} : { status }),
    error: errorMessageOf(err),
    stack: err instanceof Error ? err.stack?.split('\n').slice(0, 4).join(' | ') : undefined,
  }, ...(agentId ? [agentId] : []));
}

export const SETTING_NOT_SAVED = 'That setting was not saved. Try again.';

/** What a client is told when its body fails its schema. */
export function invalidBody(error: ZodError): { ok: false; error: string } {
  return { ok: false, error: `Invalid request: ${error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')}` };
}

/** A logger must never be the thing that throws inside a catch. */
function safeRead(read: () => string): string | null {
  try { return read(); } catch { return null; }
}
