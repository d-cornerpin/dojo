// The shared `lib/api` stand-in page tests mock: every exported function answers an empty list, every other export is kept, and the given overrides win.
import { vi } from 'vitest';

export function apiStub(actual: Record<string, unknown>, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function'
      ? vi.fn(async () => ({ ok: true, data: [] }))
      : actual[key];
  }
  stub.getToken = vi.fn(() => null);
  stub.getReach = vi.fn(async () => ({ ok: true, data: { channels: [], integrations: [] } }));
  stub.clearToken = vi.fn(() => undefined);
  return { ...stub, ...overrides };
}
