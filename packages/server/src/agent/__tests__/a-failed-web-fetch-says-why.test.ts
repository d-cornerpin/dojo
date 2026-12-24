// web_fetch names the real reason of a failed read: Node keeps it in the error's cause.

import { describe, it, expect, afterEach, vi } from 'vitest';

vi.mock('../permissions.js', () => ({ checkPermission: () => ({ allowed: true }) }));
vi.mock('../../config/platform.js', () => ({ isPrimaryAgent: () => true }));
vi.mock('../../config/loader.js', () => ({ getSearchApiKey: () => null }));

import { webFetch } from '../web-tools.js';

const URL_ASKED = 'https://example.test/page';
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.useRealTimers();
});

const failsWith = (code: string, message: string): void => {
  globalThis.fetch = (() => Promise.reject(new TypeError('fetch failed', { cause: Object.assign(new Error(message), { code }) }))) as typeof globalThis.fetch;
};

describe('a failed web_fetch says why', () => {
  it.each([
    ['ENOTFOUND', 'getaddrinfo ENOTFOUND example.test', "the domain doesn't resolve"],
    ['ECONNREFUSED', '', 'connection refused'],
    ['CERT_HAS_EXPIRED', 'certificate has expired', 'TLS/certificate problem'],
  ])('%s', async (code, message, said) => {
    failsWith(code, message);
    expect(await webFetch('agent-a', { url: URL_ASKED })).toContain(said);
  });

  it('a server that never answers is told as a timeout', async () => {
    vi.useFakeTimers();
    globalThis.fetch = ((_: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error));
    })) as typeof globalThis.fetch;
    const answer = webFetch('agent-a', { url: URL_ASKED });
    await vi.advanceTimersByTimeAsync(16_000);
    expect(await answer).toContain('request timed out');
  });
});
