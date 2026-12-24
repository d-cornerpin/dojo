// A line that rises to the right is drawn rising, and is read and moved by its box's top-left.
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
const rising = { scaleX: 1, scaleY: -1, translateX: 0, translateY: 100 * EMU, unit: 'EMU' };

describe('slide lines', () => {
  it('a rising line is flipped, by either tool', async () => {
    await run('slides_add_line', { slide_id: 's1', start_x_pt: 0, start_y_pt: 100, end_x_pt: 100, end_y_pt: 0 });
    await run('slides_build_slide', { slide_id: 's1', elements: [{ kind: 'line', x1_pt: 100, y1_pt: 0, x2_pt: 0, y2_pt: 100 }] });
    const made = sent().flatMap(r => r.createLine ? [(r.createLine as { elementProperties: { transform: unknown } }).elementProperties.transform] : []);
    expect(made).toEqual([rising, rising]);
  });

  it('a flipped line reports its top-left and moves to the asked top-left', async () => {
    const size = { width: { magnitude: 100 * EMU }, height: { magnitude: 100 * EMU } };
    googleRead.mockResolvedValue({ ok: true, data: { slides: [{ objectId: 's1', pageElements: [{ objectId: 'l1', line: {}, size, transform: rising }] }] } });
    const listed = JSON.parse(await run('slides_get_elements', { slide_id: 's1' })) as { elements: unknown[] };
    expect(listed.elements[0]).toMatchObject({ x_pt: 0, y_pt: 0, width_pt: 100, height_pt: 100 });
    await run('slides_move_element', { element_id: 'l1', x_pt: 10, y_pt: 20 });
    expect(sent()[0]).toMatchObject({ updatePageElementTransform: { transform: { scaleY: -1, translateX: 10 * EMU, translateY: 120 * EMU } } });
  });
});
