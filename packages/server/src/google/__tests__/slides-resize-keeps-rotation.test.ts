// Resizing stretches an element as it lies: rotation stays, and an element with no size is refused.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const googleRead = vi.fn();
const googleWrite = vi.fn();
vi.mock('../client.js', () => ({
  googleRead: (...a: unknown[]) => googleRead(...a),
  googleWrite: (...a: unknown[]) => googleWrite(...a),
}));
vi.mock('../accounts.js', () => ({
  resolveGoogleAccountForTool: () => ({ account: { id: 'acct-1', email: 'agent@example.com' } }),
}));

const { executeGoogleSlidesTool } = await import('../tools-slides.js');

const run = (name: string, args: Record<string, unknown>) =>
  executeGoogleSlidesTool(name, { presentation_id: 'p1', ...args }, 'agent-1', 'Agent');
/** Every Slides request sent, in order. */
const sent = () => googleWrite.mock.calls.flatMap(c => (c[2] as { requests?: Array<Record<string, unknown>> } | undefined)?.requests ?? []);
beforeEach(() => {
  googleRead.mockReset();
  googleWrite.mockReset().mockResolvedValue({ ok: true, data: { replies: [] } });
});

const EMU = 12700;
const element = (e: Record<string, unknown>) =>
  googleRead.mockResolvedValue({ ok: true, data: { slides: [{ pageElements: [{ objectId: 'e1', ...e }] }] } });

describe('slides_resize_element', () => {
  it('a quarter turn stays a quarter turn and keeps its top-left', async () => {
    // Turned 90 degrees: Google leaves the zero scales out.
    element({
      size: { width: { magnitude: 100 * EMU }, height: { magnitude: 50 * EMU } },
      transform: { shearX: -1, shearY: 1, translateX: 50 * EMU, translateY: 0 },
    });
    await run('slides_resize_element', { element_id: 'e1', width_pt: 200, height_pt: 50 });
    expect(sent()[0]).toMatchObject({ updatePageElementTransform: {
      transform: { scaleX: 0, scaleY: 0, shearX: -1, shearY: 2, translateX: 50 * EMU, translateY: 0 },
    } });
  });

  it('a group, which reports no size, is refused', async () => {
    element({ transform: { scaleX: 1, scaleY: 1 } });
    expect(await run('slides_resize_element', { element_id: 'e1', width_pt: 10, height_pt: 10 })).toContain('reports no size');
    expect(googleWrite).not.toHaveBeenCalled();
  });
});
