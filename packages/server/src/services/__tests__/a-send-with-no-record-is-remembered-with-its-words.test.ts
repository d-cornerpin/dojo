// The list of what the agent brought the owner gives a send no raise recorded with the opening of its own words,
// so a look, which has none of the conversation, knows what he was already told.
import { describe, it, expect } from 'vitest';

const { scratchDojo, MAIN } = await import('../../agent/tools/__tests__/scratch-dojo.js');
await scratchDojo('send-words');
const { getDb } = await import('../../db/connection.js');
const { clearPlatformConfigCache } = await import('../../config/platform.js');
const { raisedLines } = await import('../raise/raises.js');

const OWNER = '+15550009999';

describe('a send with no raise recorded', () => {
  it('is listed with the first 120 characters of what it said', () => {
    getDb().prepare('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)').run('imessage_approved_senders',
      JSON.stringify([{ address: OWNER, name: 'Owner', is_primary: true, sharing_level: 'open_book' }]));
    clearPlatformConfigCache();
    const said = `The dentist moved to Friday.\n${'x'.repeat(200)}`;
    getDb().prepare(
      `INSERT INTO deliveries (id, agent_id, turn_number, tool, channel, recipient_id, outcome, payload_json)
       VALUES ('d1', ?, 1, 'imessage_send', 'imessage', ?, 'delivered', ?)`,
    ).run(MAIN, OWNER, JSON.stringify({ text: said }));

    const [line] = raisedLines(MAIN, Date.now() - 3_600_000, 5);

    expect(line).toContain(`sent with imessage_send: "The dentist moved to Friday. ${'x'.repeat(91)}", no raise recorded.`);
  });
});
