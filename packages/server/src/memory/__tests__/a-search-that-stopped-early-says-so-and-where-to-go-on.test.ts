// A pattern search spends a byte budget on a long history. When it stops early the result says so, and the
// `before` it offers reaches the older rows.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { text } = await scratchDojo('search-stopped');
const { getDb } = await import('../../db/connection.js');

const search = (extra: Record<string, unknown> = {}) =>
  text(MAIN, 'history_search', { pattern: 'boiler code', mode: 'regex', scope: 'messages', ...extra });

describe('a pattern search that stopped before the oldest row', () => {
  it('says it is not a complete answer and names a before that finds the older row', async () => {
    const row = getDb().prepare("INSERT INTO messages (seq, id, agent_id, role, lane, content, created_at) VALUES (?, ?, ?, 'user', 'owner', ?, ?)");
    const then = Date.parse('2026-01-05T09:00:10Z');
    row.run(1, '11111111-aaaa-4aaa-8aaa-000000000001', MAIN, 'The boiler code is 4471.', then);
    // Seventy megabytes of later rows in the same minute, past one chunk of the scan.
    const long = 'x'.repeat(1024 * 1024);
    for (let i = 0; i < 70; i++) row.run(30_000 + i, `bulk-${i}`, MAIN, long, then + 30_000 + i);

    const first = await search();
    expect(first).not.toContain('4471');
    expect(first).toContain('not a complete answer');

    const before = /before="([^"]+)"/.exec(first)![1];
    const second = await search({ before });
    expect(second).toContain('4471');
    expect(second).not.toContain('not a complete answer');

    // The walk got past this `since`, so everything since then was searched.
    const lately = await search({ since: new Date(then + 30_000 + 60).toISOString() });
    expect(lately).not.toContain('not a complete answer');
  });

  it('says nothing of older history when a word search looked at all of it since then', async () => {
    const db = getDb();
    const row = db.prepare("INSERT INTO messages (seq, id, agent_id, role, lane, content, created_at) VALUES (?, ?, ?, 'user', 'owner', ?, ?)");
    const then = Date.parse('2026-01-07T09:00:00Z');
    db.transaction(() => {
      for (let i = 0; i < 50_010; i++) row.run(100_000 + i, `short-${i}`, MAIN, 'ok', then + i * 1000);
    })();
    const words = (since?: number) => search({ mode: 'text', pattern: 'thermostat', ...(since ? { since: new Date(since).toISOString() } : {}) });

    expect(await words()).toContain('older history was not');
    expect(await words(then + 50_000_000)).not.toContain('older history was not');
  });
});
