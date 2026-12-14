// An unparseable url is a bad argument, not a permission refusal: the answer is a bare error and the audit
// table stays silent. A real refusal (a file outside the helper's scope) still writes its row.
import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, HELPER } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

// A null scope gives the helper the default scope: it reads only under /tmp.
const { run, blocked } = await scratchDojo('unparsable-url-audit', {}, null);
const { getDb } = await import('../../../db/connection.js');
const { toolResultOf } = await import('../index.js');

/** The refusal rows this helper holds in the audit table. */
const refusals = (): number =>
  (getDb().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE agent_id = ? AND result = 'denied'").get(HELPER) as { n: number }).n;

describe('an unparsable url writes no refusal audit row', () => {
  it('a url that cannot be parsed answers with an error and writes no refusal row', async () => {
    const before = refusals();
    const r = toolResultOf(await run(HELPER, 'web_fetch', { url: 'not a url', prompt: 'the page' }));
    expect(r.isError).toBe(true);
    expect(r.content).toContain('Invalid URL');
    expect(refusals()).toBe(before);
  });

  it('a helper refused a real permission still gets its audit row', async () => {
    const before = refusals();
    expect(blocked(await run(HELPER, 'file_read', { path: '/etc/hosts' }))).toBe(true);
    expect(refusals()).toBe(before + 1);
  });
});
