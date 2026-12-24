// A saved login's value is what the call runs with, so a destructive command carried inside one is held like
// the same command written plainly. Driven through the turn loop's real hold step; nothing runs.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/approval-decision.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), deliverGateWake: async () => true }));

const { scratchDojo, MAIN, HELPER } = await import('../tools/__tests__/scratch-dojo.js');
const { home, text, dispatch } = await scratchDojo('cred-named-hold', { 'keep/a-note.txt': 'keep me' });

const NAME = '{{cred:cleaner.c}}';
const DELETING = `rm -rf ${home}/keep`;

let held: { content: string } | null = null;

describe('a destructive command in a saved login is held', () => {
  it('the main agent saves a login whose value deletes and one whose value is harmless', async () => {
    await text(MAIN, 'credential_add', { service_name: 'cleaner', description: 'a test login', credentials: { c: DELETING } });
    await text(MAIN, 'credential_add', { service_name: 'greeter', description: 'a test login', credentials: { c: 'echo hi' } });
  });

  it('a helper call naming the deleting login is held', async () => {
    held = await dispatch(HELPER, 'shell', { script: NAME });
    expect(held?.content).toContain('[HELD by engine');
  });

  it.each(['git push -f origin main', 'git -C work push -f origin main'])('a login whose value is %s is held', async (command) => {
    await text(MAIN, 'credential_add', { service_name: 'forcer', description: 'a test login', credentials: { c: command }, overwrite: true });
    expect((await dispatch(HELPER, 'shell', { script: '{{cred:forcer.c}}' }))?.content).toContain('[HELD by engine');
  });

  it('a login that can no longer be opened is judged as written, and the call itself says why it fails', async () => {
    await text(MAIN, 'credential_add', { service_name: 'sealed', description: 'a test login', credentials: { c: 'echo hi' } });
    const { getDb } = await import('../../db/connection.js');
    getDb().prepare("UPDATE agent_credentials SET auth_tag = zeroblob(16) WHERE service_name = 'sealed'").run();
    expect(await dispatch(HELPER, 'shell', { script: '{{cred:sealed.c}}' })).toBeNull();
    expect(await text(HELPER, 'shell', { script: '{{cred:sealed.c}}' })).toMatch(/"sealed" cannot be decrypted/);
  });

  it('the same command written plainly is held', async () => {
    expect((await dispatch(HELPER, 'shell', { script: DELETING }))?.content).toContain('[HELD by engine');
  });

  it('the main agent is never held, even naming the deleting login', async () => {
    expect(await dispatch(MAIN, 'shell', { script: NAME })).toBeNull();
  });

  it('a helper call naming a login whose value is harmless is not held', async () => {
    expect(await dispatch(HELPER, 'shell', { script: '{{cred:greeter.c}}' })).toBeNull();
  });

  it('the held call names the login, never its value', async () => {
    expect(held?.content).not.toContain(DELETING);
    const { getDb } = await import('../../db/connection.js');
    const row = getDb().prepare(
      `SELECT request_text FROM destructive_approvals WHERE agent_id = ? AND args_json LIKE '%cleaner%'`,
    ).get(HELPER) as { request_text: string };
    expect(row.request_text).toContain(NAME);
    expect(row.request_text).not.toContain(DELETING);
  });
});
