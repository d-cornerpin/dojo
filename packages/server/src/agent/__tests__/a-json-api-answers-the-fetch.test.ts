// Proves web_fetch can read a JSON API: it sends an Accept header a strict JSON
// origin answers, HTML still wins negotiation, and ordinary pages arrive stripped.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { lookup } = vi.hoisted(() => ({ lookup: vi.fn() }));

vi.mock('node:dns/promises', () => ({
  default: { lookup },
  lookup,
}));

vi.mock('../permissions.js', () => ({
  checkPermission: () => ({ allowed: true }),
}));
vi.mock('../../config/loader.js', () => ({
  getSearchApiKey: () => null,
}));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  }),
}));

import { webFetch } from '../web-tools.js';
import { stripOutsideMarks } from '../../tools/external-content.js';

// Quality a given Accept header assigns a media type, or -1 when it cannot serve it.
function acceptQuality(accept: string, mediaType: string): number {
  const [type, sub] = mediaType.split('/');
  let best = -1;
  for (const part of accept.split(',')) {
    const [range, ...params] = part.trim().split(';').map((s) => s.trim());
    let q = 1;
    for (const p of params) {
      const m = /^q=([0-9.]+)$/.exec(p);
      if (m) q = Number(m[1]);
    }
    const [rangeType, rangeSub] = range.split('/');
    const matches =
      (rangeType === '*' && rangeSub === '*') ||
      (rangeType === type && rangeSub === '*') ||
      (rangeType === type && rangeSub === sub);
    if (matches) best = Math.max(best, q);
  }
  return best;
}

const ISSUES_PAYLOAD = [
  {
    number: 41,
    title: 'web_fetch cannot read a JSON API',
    state: 'open',
    labels: [{ name: 'bug' }],
  },
];

const JSON_API_URL = 'https://api.github.com/repos/d-cornerpin/dojo/issues?per_page=1';

describe('web_fetch against a JSON API', () => {
  const realFetch = globalThis.fetch;
  let sentAccept: string[] = [];

  beforeEach(() => {
    sentAccept = [];
    lookup.mockReset();
    lookup.mockResolvedValue([{ address: '140.82.121.6', family: 4 }]);
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  // JSON-only origin that negotiates for real: an Accept header without JSON gets 415.
  function stubJsonOnlyOrigin(): void {
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const accept = new Headers(init?.headers).get('accept') ?? '';
      sentAccept.push(accept);
      if (acceptQuality(accept, 'application/json') < 0) {
        return Promise.resolve(new Response('', { status: 415, statusText: 'Unsupported Media Type' }));
      }
      return Promise.resolve(
        new Response(JSON.stringify(ISSUES_PAYLOAD), {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        }),
      );
    }) as typeof globalThis.fetch;
  }

  it('gets a 200 and hands the agent JSON it can still parse', async () => {
    stubJsonOnlyOrigin();

    const out = stripOutsideMarks(await webFetch('agent-under-test', { url: JSON_API_URL }));

    expect(out).not.toMatch(/returned HTTP 415/);
    expect(out).not.toMatch(/HTTP \d\d\d/);
    expect(out).toContain(`Fetched from ${JSON_API_URL}`);

    const body = out.slice(out.indexOf('\n\n') + 2);
    const parsed = JSON.parse(body) as typeof ISSUES_PAYLOAD;
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].number).toBe(41);
    expect(parsed[0].labels[0].name).toBe('bug');
  });

  it('sends an Accept header a JSON origin can satisfy — while still preferring HTML', async () => {
    // Read the header the tool actually ships, by driving it: a copy of the string proves the copy.
    stubJsonOnlyOrigin();
    await webFetch('agent-under-test', { url: JSON_API_URL });
    expect(sentAccept).toHaveLength(1);
    const header = sentAccept[0];

    expect(acceptQuality(header, 'application/json')).toBeGreaterThan(0);
    expect(acceptQuality(header, 'application/vnd.api+json')).toBeGreaterThan(0);
    expect(acceptQuality(header, 'text/csv')).toBeGreaterThan(0);
    expect(acceptQuality(header, 'text/html')).toBe(1);
    expect(acceptQuality(header, 'text/html')).toBeGreaterThan(
      acceptQuality(header, 'application/json'),
    );
  });

  it('still reads an ordinary HTML page, tags stripped', async () => {
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      sentAccept.push(new Headers(init?.headers).get('accept') ?? '');
      return Promise.resolve(
        new Response('<html><body><p>hello world</p></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
      );
    }) as typeof globalThis.fetch;

    const out = await webFetch('agent-under-test', { url: 'https://example.com/page' });

    expect(out).toMatch(/hello world/);
    expect(out).not.toMatch(/<p>/);
  });
});
