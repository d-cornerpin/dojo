// An agent that wrote a saved login into a file and reads the file after a restart sees the blank, not the value;
// the file keeps its bytes, and an agent that never handled the login is shown text as before.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scratchDojo, MAIN, HELPER, HEALER } from '../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));

const PASSWORD = 'zq9 made/up+password 42';
const NUMBER = 4821993377;
const SITE = 'shop.example.com';
const dojo = await scratchDojo('login-file-restart');
const file = (name: string) => path.join(dojo.home, name);

/** One call of an agent as the turn loop makes it: its words are stored, then it runs. */
async function call(agentId: string, script: string) {
  const { insertMessageIfAbsent } = await import('../../memory/message-store.js');
  const { redactAssistantBlocksForPersist } = await import('../secret-fields.js');
  const blocks = [{ type: 'tool_use', id: `call-${agentId}`, name: 'shell', input: { script } }];
  insertMessageIfAbsent({ agentId, role: 'assistant', content: JSON.stringify(redactAssistantBlocksForPersist(agentId, blocks)) });
  await dojo.text(agentId, 'shell', { script });
}

/** The process ends and a new one starts: every module is loaded again, and boot recalls the logins. */
async function restart() {
  (await import('../../db/connection.js')).closeDb();
  vi.resetModules();
  (await import('../secret-fields.js')).recallHandedCredentials();
  const tools = await import('../../agent/tools/index.js');
  return async (agentId: string, name: string) =>
    tools.toolResultOf(await tools.executeTool(agentId, { id: `read-${name}`, name: 'file_read', arguments: { path: file(name) } })).content;
}

beforeAll(async () => {
  const { addCredential, getCredentialById } = await import('../store.js');
  // Saved by the owner on the dashboard, used by the main agent, then by a helper, then shown to the owner again.
  const saved = addCredential('shop', { password: PASSWORD, number: NUMBER, note: 'spring orders', site: SITE }, null, null);
  await call(MAIN, `printf 'pw=%s n=%s at ${SITE}' "{{cred:shop.password}}" "{{cred:shop.number}}" > "${file('used.txt')}"`);
  await call(HELPER, `printf 'pw=%s' "{{cred:shop.password}}" > "${file('helper.txt')}"`);
  if (saved.ok) getCredentialById(saved.record.id, null);
});

describe('after a restart a saved login in a file stays blanked', () => {
  it('every agent that used it reads the blank, and the file is untouched', async () => {
    const read = await restart();
    const shown = await read(MAIN, 'used.txt');
    expect(shown.includes(PASSWORD) || shown.includes(String(NUMBER))).toBe(false);
    expect(shown).toContain(`pw=<redacted-credential> n=<redacted-credential> at ${SITE}`);
    expect((await read(HELPER, 'helper.txt')).includes('pw=<redacted-credential>')).toBe(true);
    expect(fs.readFileSync(file('used.txt'), 'utf8') === `pw=${PASSWORD} n=${NUMBER} at ${SITE}`).toBe(true);
  });

  it('the form it has inside a web address is blanked too', async () => {
    fs.writeFileSync(file('address.txt'), `https://${SITE}/zq9%20made/up%2Bpassword%2042?key=${encodeURIComponent(PASSWORD)}`);
    const read = await restart();
    expect(await read(MAIN, 'address.txt')).toContain(`https://${SITE}/<redacted-credential>?key=<redacted-credential>`);
  });

  it('the agent that saved it reads the blank, also when another login no longer opens', async () => {
    const { addCredential } = await import('../store.js');
    const { getDb } = await import('../../db/connection.js');
    addCredential('own', { password: 'zq9-another-made-up-one' }, null, MAIN);
    addCredential('broken', { password: 'zq9-a-third-made-up-one' }, null, MAIN);
    getDb().prepare("UPDATE agent_credentials SET auth_tag = zeroblob(16) WHERE service_name = 'broken'").run();
    fs.writeFileSync(file('own.txt'), 'pw=zq9-another-made-up-one');
    const read = await restart();
    expect((await read(MAIN, 'own.txt')).includes('pw=<redacted-credential>')).toBe(true);
  });

  it('an agent that never handled the login, or a field of it, is shown it as before', async () => {
    fs.writeFileSync(file('plain.txt'), `n=${NUMBER}, spring orders`);
    const read = await restart();
    expect((await read(HEALER, 'plain.txt')).includes(`n=${NUMBER}`)).toBe(true);
    expect((await read(HELPER, 'plain.txt')).includes(`n=${NUMBER}, spring orders`)).toBe(true);
  });
});
