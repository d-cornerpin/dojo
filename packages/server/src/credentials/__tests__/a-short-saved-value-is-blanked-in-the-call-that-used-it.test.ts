// A saved login shorter than 6 characters is blanked in what the call that used it writes, and in what a command
// moved to the background reports until it ends; after that the same text is left alone.
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
const { home } = await scratchDojo('short-pin');
const { executeTool, toolResultOf } = await import('../../agent/tools/index.js');
const { getDb } = await import('../../db/connection.js');
const { readLogFiles, setLogScrub } = await import('../../logger.js');
const { redactText } = await import('../../inspect/redact.js');
const { redactHandedCredentials } = await import('../secret-values.js');
const { noteArrivalWhileBusy } = await import('../../agent/shared-state.js');
const { openAsk } = await import('../../work/store.js');

const PIN = '4821';
const shell = async (id: string, script: string) => toolResultOf(await executeTool(MAIN, { id, name: 'shell', arguments: { script, timeout: 60_000 } })).content;
const waitFor = async (ok: () => boolean) => { while (!ok()) await new Promise((r) => setTimeout(r, 20)); };
const wakes = () => (getDb().prepare("SELECT content FROM messages WHERE agent_id = ? AND origin_intent = 'background_command_done'").all(MAIN) as Array<{ content: string }>).map((r) => r.content);
/** A background job still at work; an ended one stays on record (`result_saved = 1`) only for a later ledger write. */
const jobs = () => (getDb().prepare('SELECT COUNT(*) AS n FROM background_commands WHERE result_saved = 0').get() as { n: number }).n;
/** A child waits on `wait` until `release`, or until the scratch home is removed when the file ends. */
function gate() {
  const dir = fs.mkdtempSync(path.join(home, 'gate-'));
  const flag = path.join(dir, 'go');
  return { wait: `while [ ! -f '${flag}' ] && [ -d '${dir}' ]; do sleep 0.05; done`, release: () => fs.writeFileSync(flag, '') };
}
function personWrites(): void {
  const at = Math.floor(Date.now() / 1000) * 1000;
  const id = `msg-${at}`;
  getDb().prepare("INSERT INTO messages (id, agent_id, role, content, lane, conversation_id, channel, created_at) VALUES (?, ?, 'user', 'and thanks', 'owner', 'conv-1', 'dashboard', ?)").run(id, MAIN, at);
  openAsk({ agentId: MAIN, messageId: id, conversationId: 'conv-1', requesterId: 'owner', openedAt: at, title: 'and thanks' });
}

beforeAll(async () => {
  setLogScrub((text, agentId) => redactText(text, agentId ? [agentId] : []));
  getDb().prepare("UPDATE agents SET session_started_at = '1970-01-01' WHERE id = ?").run(MAIN);
  getDb().prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-1', ?, 'dashboard', 'owner')").run(MAIN);
  await executeTool(MAIN, { id: 'c-add', name: 'credential_add', arguments: { service_name: 'test', description: 'a made-up PIN', credentials: { pin: PIN } } });
});

describe('a short saved value is blanked in the call that used it', () => {
  it('the result, its audit row and its log line hold no plain value', async () => {
    expect(await shell('c-1', 'echo "pin {{cred:test.pin}}"')).toContain('pin <redacted-credential>');
    const audit = JSON.stringify(getDb().prepare("SELECT target, detail FROM audit_log WHERE target LIKE 'echo \"pin %'").all());
    expect(audit).toContain('echo');
    expect(audit).not.toContain(PIN);
    const lines = readLogFiles().join('').split('\n').filter((l) => l.includes('echo \\"pin '));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).not.toContain(PIN);
  });
  it('a later call that only prints the same text is not blanked', async () => {
    expect(await shell('c-2', `echo ${PIN}`)).toContain(PIN);
  });
  it('two calls holding the value: the later one stays blanked after the first ends', async () => {
    const g = gate();
    const slow = shell('c-3', `${g.wait}; echo "slow {{cred:test.pin}}"`);
    expect(await shell('c-4', 'echo "fast {{cred:test.pin}}"')).not.toContain(PIN);
    g.release();
    expect(await slow).toContain('slow <redacted-credential>');
  });
  it('a command moved to the background wakes the agent with the value blanked; afterwards the text is left alone', async () => {
    const g = gate();
    const call = shell('c-5', `${g.wait}; echo "late {{cred:test.pin}}"`);
    await new Promise((r) => setTimeout(r, 50));
    personWrites();
    noteArrivalWhileBusy(MAIN);
    expect(await call).toMatch(/moved to the background/);
    expect(redactHandedCredentials(MAIN, 'The 4821 panel is up again.')).toBe('The 4821 panel is up again.');
    g.release();
    await waitFor(() => wakes().length > 0 && jobs() === 0);
    expect(wakes()[0]).toContain('stdout:\nlate <redacted-credential>');
    expect(await shell('c-6', `echo ${PIN}`)).toContain(PIN);
  });
});
