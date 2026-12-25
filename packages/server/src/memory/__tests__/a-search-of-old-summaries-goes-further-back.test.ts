// A pattern search of summaries that stops early names a `before` that reaches the older ones, and
// `since` and `before` limit summaries by the time they cover.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { text } = await scratchDojo('summary-search-further-back');
const { getDb } = await import('../../db/connection.js');

const search = (extra: Record<string, unknown> = {}) =>
  text(MAIN, 'history_search', { pattern: 'boiler code', mode: 'regex', scope: 'summaries', ...extra });

describe('a pattern search of summaries that stopped before the oldest one', () => {
  it('names a before that finds the older one, and keeps to the dates given', async () => {
    const row = getDb().prepare(`INSERT INTO summaries (rowid, id, agent_id, depth, kind, content, token_count, earliest_at, latest_at)
      VALUES (?, ?, ?, 0, 'leaf', ?, 1, ?, ?)`);
    const at = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
    const then = Date.parse('2026-01-05T09:00:00Z');
    row.run(1, 'sum-old', MAIN, 'The boiler code is 4471.', at(then), at(then));
    // Seventy megabytes of later summaries, past one chunk of the scan.
    const long = 'x'.repeat(1024 * 1024);
    for (let i = 0; i < 70; i++) {
      const written = at(then + (i + 1) * 3_600_000);
      row.run(30_000 + i, `sum-bulk-${i}`, MAIN, long, written, written);
    }

    const first = await search();
    expect(first).not.toContain('4471');
    const before = /before="([^"]+)"/.exec(first)![1];
    const second = await search({ before });
    expect(second).toContain('4471');
    expect(second).not.toContain('not a complete answer');

    // The walk got past this `since`, and the older summary lies outside it.
    const lately = await search({ since: new Date(then + 3_600_000 * 2).toISOString() });
    expect(lately).not.toContain('not a complete answer');
    expect(await search({ since: new Date(then + 86_400_000 * 30).toISOString() })).not.toContain('4471');
    expect(await search({ mode: 'full_text', since: '2026-03-01' })).not.toContain('4471');
  });
});
