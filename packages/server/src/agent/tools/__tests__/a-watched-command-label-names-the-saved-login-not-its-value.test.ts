// The label of a watched command is the call the agent wrote: a shell call through the tool door that
// names a saved login as {{cred:demo.token}} wakes the agent on the watched line with that name, and
// neither wake carries the login's value.

import { describe, it, expect, vi } from 'vitest';
import { scratchDojo, MAIN } from './scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => undefined }) }));

const VALUE = 'zq9-plain-demo-value-42';
const dojo = await scratchDojo('watched-command-label');
// Imported after the stub above: the connection's path constants freeze at first import.
const { getDb } = await import('../../../db/connection.js');
const waitFor = async (pred: () => boolean): Promise<void> => { while (!pred()) await new Promise((r) => setTimeout(r, 20)); };
const wakes = (): string[] => (getDb().prepare(
  "SELECT content FROM messages WHERE agent_id = ? AND origin_intent = 'background_command_done' ORDER BY seq",
).all(MAIN) as Array<{ content: string }>).map((r) => r.content);

describe('a watched command names the saved login as the agent wrote it', () => {
  it('wakes on the watched line with the call as written as its label, and never shows the filled value', async () => {
    await dojo.text(MAIN, 'credential_add', { service_name: 'demo', description: 'a test login', credentials: { token: VALUE } });
    const started = Date.now();
    const answer = await dojo.text(MAIN, 'shell', { script: 'echo "READY {{cred:demo.token}}"; sleep 1', wake_on: 'ready' });
    expect(Date.now() - started).toBeLessThan(900);   // the call never waited on the command
    expect(answer).toContain('as you asked');
    await waitFor(() => wakes().length >= 2);
    const [lineWake, endWake] = wakes();
    expect(lineWake).toContain('printed a line with "ready"');
    // The label is the call as the agent wrote it: the saved login's name, not its filled value.
    expect(lineWake).toContain('{{cred:demo.token}}');
    expect(lineWake).not.toContain(VALUE);
    expect(endWake).not.toContain(VALUE);
  });
});
