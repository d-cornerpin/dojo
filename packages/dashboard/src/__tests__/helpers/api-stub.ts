// The shared `lib/api` stand-in page tests mock: every exported function answers an empty list, or the answer the test gives, every other export is kept, and the given overrides win.
import { vi } from 'vitest';

export function apiStub(actual: Record<string, unknown>, overrides: Record<string, unknown> = {}, answer: () => unknown = () => ({ ok: true, data: [] })): Record<string, unknown> {
  const stub: Record<string, unknown> = {};
  for (const key of Object.keys(actual)) {
    stub[key] = typeof actual[key] === 'function'
      ? vi.fn(async () => answer())
      : actual[key];
  }
  stub.getToken = vi.fn(() => null);
  stub.getReach = vi.fn(async () => ({ ok: true, data: { channels: [], integrations: [] } }));
  stub.getAgentFiles = vi.fn(async () => ({ ok: true, data: { files: [] } }));
  stub.getActivity = vi.fn(async () => ({ ok: true, data: { items: [] } }));
  stub.clearToken = vi.fn(() => undefined);
  return { ...stub, ...overrides };
}
