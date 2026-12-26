// Activity holds what an agent brought the owner, and none of the engine's other traffic.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/activity-dojo.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/activity-dojo.js')).socketMock());

const { HEALER, HELPER, MAIN, freshDojo, item, texts, turn } = await import('./helpers/activity-dojo.js');
const { insertMessage, deliveredResult } = await import('../../memory/message-store.js');
beforeEach(freshDojo);

it.each([
  ['the main agent acting on its own', { by: 'nothing' }],
  ['a promise of the main agent', { by: 'promise_due' }],
  ['what the main agent says on a board event', { by: 'tracker' }],
  ['a helper\'s scheduled run', { agent: HELPER, by: 'scheduler' }],
  ['a helper\'s finished background command', { agent: HELPER, by: 'background_command_done' }],
  ['a run that ended with no recorded answer', { agent: HELPER, by: 'scheduler', recorded: false }],
  ['a question that ended a turn he had walked away from', { agent: HELPER, by: 'owner' }],
])('holds %s', async (_what, t) => {
  await turn({ says: 'The faster train or the one with a sea view?', ...t });
  expect(await texts()).toEqual(['The faster train or the one with a sea view?']);
});

it.each([
  ['a helper\'s report on a task another agent gave it', { agent: HELPER, by: 'tracker' }],
  ['a helper\'s report to another agent', { agent: HELPER, by: 'completion_report' }],
  ['a helper\'s first turn, on its maker\'s brief', { agent: HELPER, by: 'nothing' }],
  ['the Healer\'s own work', { agent: HEALER, by: 'scheduler' }],
  ['an answer that reached him as a text', { by: 'owner', channel: 'imessage' }],
  ['an answer to a contact', { by: 'contact', channel: 'imessage' }],
])('leaves out %s', async (_what, t) => {
  const id = await turn({ says: 'Done.', ...t });
  expect(await texts()).toEqual([]);
  expect((await item(id)).status).toBe(404);
});

it('holds finished media for him, and never a contact\'s', async () => {
  const deliver = async (sender: string, content: string) => {
    const asked = insertMessage({ agentId: MAIN, role: 'user', content: 'A picture, please', channel: 'dashboard', senderId: sender,
      inboundMeta: JSON.stringify({ channel: 'dashboard', authorized: true, relation: sender === 'owner' ? 'owner' : 'known_contact' }) }).id;
    insertMessage({ agentId: MAIN, role: 'assistant', content, ...deliveredResult(null, asked) });
  };
  await deliver('contact', 'For the contact');
  await deliver('owner', 'For the owner');
  expect(await texts()).toEqual(['For the owner']);
});
