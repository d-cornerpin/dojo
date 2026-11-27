// Pins the exact bytes a message time stamp renders, from either instant form.
// Labels attach to plain text and tool-call rows; tool-result rows pass through.

// The renderer formats in the box's local zone, so the pinned bytes need a fixed zone set before import.
process.env.TZ = 'UTC';

import { describe, it, expect } from 'vitest';
import { renderMessageTimeStamp, labelContent } from '../assembler.js';

// epochMs stays second-granular: stored ms use strftime('%s') * 1000, never sub-second.
const PINNED = [
  { text: '2026-07-16 18:41:00', epochMs: 1784227260000, bytes: '[Jul 16, 2026, 06:41 PM UTC+00:00]' },
  { text: '2026-01-10 20:00:00', epochMs: 1768075200000, bytes: '[Jan 10, 2026, 08:00 PM UTC+00:00]' },
  { text: '2025-12-31 08:05:00', epochMs: 1767168300000, bytes: '[Dec 31, 2025, 08:05 AM UTC+00:00]' },
  { text: '2026-07-16 00:00:00', epochMs: 1784160000000, bytes: '[Jul 16, 2026, 12:00 AM UTC+00:00]' },
  { text: '2026-07-16 12:00:00', epochMs: 1784203200000, bytes: '[Jul 16, 2026, 12:00 PM UTC+00:00]' },
];

describe('the stamp pin (T6b) — exact bytes into the model payload', () => {
  it('the pinned timezone actually took effect (the pin means nothing otherwise)', () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('UTC');
  });

  it('renders the pinned bytes for the SQLite TEXT form', () => {
    for (const p of PINNED) {
      expect(renderMessageTimeStamp(p.text)).toBe(p.bytes);
    }
  });

  // The same instant in either form must reach the prompt as identical bytes.
  it('renders BYTE-IDENTICAL bytes for the epoch-ms INTEGER form', () => {
    for (const p of PINNED) {
      expect(renderMessageTimeStamp(p.epochMs as unknown as string)).toBe(p.bytes);
      expect(renderMessageTimeStamp(p.epochMs as unknown as string))
        .toBe(renderMessageTimeStamp(p.text));
    }
  });

  it('prefixes the payload row with its label, both forms of the instant', () => {
    const p = PINNED[0]!;
    for (const at of [p.text, p.epochMs as unknown as string]) {
      const label = `${renderMessageTimeStamp(at)!.slice(0, -1)} · dashboard conversation with the owner]`;
      expect(labelContent('hey, quick question', label))
        .toBe('[Jul 16, 2026, 06:41 PM UTC+00:00 · dashboard conversation with the owner] hey, quick question');
    }
  });

  // Wrong number forms are rejected, not rendered as a plausible far-off date.
  it('rejects the forms that are NOT epoch-ms rather than rendering a wrong date', () => {
    expect(renderMessageTimeStamp(1784227260 as unknown as string)).toBeNull();
    expect(renderMessageTimeStamp(0 as unknown as string)).toBeNull();
    expect(renderMessageTimeStamp(-1 as unknown as string)).toBeNull();
  });
});

describe('renderMessageTimeStamp', () => {
  it('renders the SQLite shape (UTC, no marker) deterministically', () => {
    const a = renderMessageTimeStamp('2026-07-16 18:41:00');
    const b = renderMessageTimeStamp('2026-07-16 18:41:00');
    expect(a).toBeTruthy();
    expect(a).toBe(b);
    expect(a).toMatch(/^\[[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2} (AM|PM) UTC[+-]\d{2}:\d{2}\]$/);
  });

  it('renders the ISO shape identically to its SQLite equivalent', () => {
    expect(renderMessageTimeStamp('2026-07-16T18:41:00.000Z')).toBe(
      renderMessageTimeStamp('2026-07-16 18:41:00'),
    );
  });

  it('always includes the date and year (no today/yesterday relativity)', () => {
    const s = renderMessageTimeStamp('2025-12-31 08:05:00');
    expect(s).toContain('2025');
    expect(s).toMatch(/Dec 3[01]/); // local date near the UTC date, tz-dependent day
  });

  it('a past instant renders the same regardless of current DST state', () => {
    const winter = renderMessageTimeStamp('2026-01-10 20:00:00');
    expect(renderMessageTimeStamp('2026-01-10 20:00:00')).toBe(winter);
    const summer = renderMessageTimeStamp('2026-07-10 20:00:00');
    expect(renderMessageTimeStamp('2026-07-10 20:00:00')).toBe(summer);
  });

  it('returns null for missing or garbage timestamps', () => {
    expect(renderMessageTimeStamp(null)).toBeNull();
    expect(renderMessageTimeStamp(undefined)).toBeNull();
    expect(renderMessageTimeStamp('not a date')).toBeNull();
  });
});

describe('labelContent (t141 — the tail prefix is the row\'s label)', () => {
  const LABEL = '[Jul 16, 2026, 06:41 PM UTC+00:00 · background wake — not part of any conversation]';
  it('prefixes plain-text content with the label', () => {
    expect(labelContent('hey, quick question', LABEL)).toBe(`${LABEL} hey, quick question`);
  });

  it('leads a tool CALL row with the label as its own text block, the blocks untouched', () => {
    const blocks = [{ type: 'tool_use', id: 'x', name: 'web_search', input: { q: 'a' } }];
    const out = labelContent(blocks as never, LABEL) as Array<Record<string, unknown>>;
    expect(out[0]).toEqual({ type: 'text', text: LABEL });
    expect(out[1]).toBe(blocks[0]);
  });

  it('leaves a tool RESULT row untouched (same reference — bound to its call by id)', () => {
    const blocks = [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }];
    expect(labelContent(blocks as never, LABEL)).toBe(blocks);
  });

  it('leaves empty text, and a row with no label, untouched', () => {
    expect(labelContent('', LABEL)).toBe('');
    expect(labelContent('hello', null)).toBe('hello');
  });
});
