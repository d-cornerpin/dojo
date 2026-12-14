// POST /upload/window-picture answers with the PNG bytes of one window. A windowId that is not a whole
// number above 0 is a 400 without running the capture; no picture afterwards is the Screen Recording sentence.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';

const m = vi.hoisted(() => {
  const calls: string[][] = [];
  const state = { writesPng: true };
  const png = Buffer.from('89504e470d0a1a0a', 'hex');
  return { calls, state, png };
});

vi.mock('../../../agent/stop-bound-run.js', () => ({
  runBoundToTheStop: async (_program: string, argv: readonly string[]) => {
    m.calls.push([...argv]);
    if (m.state.writesPng) fs.writeFileSync(argv[argv.length - 1]!, m.png);
    return '';
  },
}));

const { uploadRouter } = await import('../upload.js');
const { SCREEN_PERMISSION_WORDS } = await import('../../../agent/screen-picture.js');

const post = (body: unknown): Promise<Response> =>
  uploadRouter.request('/window-picture', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('POST /upload/window-picture', () => {
  beforeEach(() => {
    m.calls.length = 0;
    m.state.writesPng = true;
  });

  it('returns the picture as image/png bytes, captures window 42, and leaves no temp file', async () => {
    const res = await post({ windowId: 42 });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('image/png');
    expect(Buffer.from(await res.arrayBuffer()).equals(m.png)).toBe(true);
    expect(m.calls.length).toBe(1);
    const argv = m.calls[0]!;
    expect(argv).toContain('-l42');
    expect(fs.existsSync(argv[argv.length - 1]!)).toBe(false);
  });

  it('gives two requests started together each their own picture', async () => {
    const [a, b] = await Promise.all([post({ windowId: 1 }), post({ windowId: 2 })]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    const paths = m.calls.map(argv => argv[argv.length - 1]);
    expect(new Set(paths).size).toBe(2);
  });

  it('answers 409 with the Screen Recording sentence when no picture appears', async () => {
    m.state.writesPng = false;
    const res = await post({ windowId: 42 });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe(SCREEN_PERMISSION_WORDS);
  });

  it('refuses a windowId that is not a whole number above 0 without running the capture', async () => {
    for (const windowId of ['x', 1.5, 0, -3]) {
      const res = await post({ windowId });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe('windowId must be a whole number');
    }
    expect(m.calls.length).toBe(0);
  });
});
