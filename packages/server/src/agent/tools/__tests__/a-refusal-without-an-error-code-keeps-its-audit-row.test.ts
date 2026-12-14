// A gate refusal with no error code is still a permission refusal: it keeps its audit row, and the second refusal
// for the same reason still names its helper to the maker. Only an unparseable url, a bad argument, answers without a row.
import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN, HELPER } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

// A null scope gives the helper the default scope: it reads only under /tmp.
const { run } = await scratchDojo('refusal-without-error-code', {}, null);
const { getDb } = await import('../../../db/connection.js');
const { toolResultOf } = await import('../index.js');

/** The refusal rows this helper holds in the audit table. */
const refusals = (): number =>
  (getDb().prepare("SELECT COUNT(*) AS n FROM audit_log WHERE agent_id = ? AND result = 'denied'").get(HELPER) as { n: number }).n;
/** The notices about a refused helper that the main agent holds. */
const notices = (): string[] =>
  (getDb().prepare("SELECT content FROM messages WHERE agent_id = ? AND lane = 'events' AND content LIKE '%was refused%' ORDER BY seq")
    .all(MAIN) as { content: string }[]).map((n) => n.content);

describe('a refusal without an error code keeps its audit row', () => {
  it('reset_session refused to a helper keeps its denied row', async () => {
    const before = refusals();
    const r = toolResultOf(await run(HELPER, 'reset_session', { agent_id: MAIN }));
    expect(r.isError).toBe(true);
    expect(r.content).toContain('reserved for the primary agent');
    expect(refusals()).toBe(before + 1);
  });

  it('the second identical refusal counts toward the repeated-refusal notice', async () => {
    const before = refusals();
    const told = notices().length;
    const r = toolResultOf(await run(HELPER, 'reset_session', { agent_id: MAIN }));
    expect(r.isError).toBe(true);
    expect(refusals()).toBe(before + 1);
    const now = notices();
    expect(now).toHaveLength(told + 1);
    expect(now[now.length - 1]).toContain('reset_session');
  });

  it('an unparseable url answers with an error and writes no refusal row', async () => {
    const before = refusals();
    const r = toolResultOf(await run(HELPER, 'web_fetch', { url: 'not a url' }));
    expect(r.isError).toBe(true);
    expect(r.content).toContain('Invalid URL');
    expect(refusals()).toBe(before);
  });
});
