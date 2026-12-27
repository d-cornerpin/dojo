// The owner's turn opened a task for his request, so the rest goes on by itself: anyone who writes is served at the
// next step, the agent is asked whether the owner must know, then the job goes on where it stopped. Whole turns through `runV2Turn`; a loop stands for the clock.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
vi.mock('../../model.js', async (orig) => (await import('./helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../tools/index.js', async (orig) => {
  const real = await orig<typeof import('../../tools/index.js')>();
  const scripted = (await import('./helpers/scripted-turn.js')).toolsMock(real);
  // The tracker's tools are the real ones; every other tool only answers.
  return { ...scripted, executeTool: (...a: Parameters<typeof real.executeTool>) =>
    (a[1].name.startsWith('work_') ? real.executeTool(...a) : scripted.executeTool(a[0], a[1])) };
});
vi.mock('../../runtime.js', async () => (await import('./helpers/scripted-turn.js')).runtimeMock());
vi.mock('../../../memory/assembler.js', async () => (await import('./helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { runV2Turn } from '../loop.js';
import { nextOwed } from '../owed.js';
import { recordInboundMeta, type InboundMeta } from '../inbound-channel.js';
import { runMigrations } from '../../../db/migrations.js';
import { submitUserMessage } from '../../../gateway/routes/chat.js';
import { clearPlatformConfigCache } from '../../../config/platform.js';
import { resolveOrCreateConversation } from '../../../memory/conversations.js';
import { insertInboundMessageIfAbsent } from '../../../work/ask-title.js';
import { insertEngineEventIfAbsent } from '../../../memory/message-store.js';
import { listActivity } from '../../../services/activity.js';
import { activityRouter } from '../../../gateway/routes/activity.js';
import { runLadder } from '../../../work/done/ladder.js';
import { AGENT, db, freshDesk, model, toolsRun } from './helpers/scripted-turn.js';

const SAM = '+12025550142';
const ALEX = '+12025550143';
let n = 0;

beforeEach(() => {
  freshDesk(runMigrations);
  db().prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('imessage_approved_senders', ?)")
    .run(JSON.stringify([{ address: '+12025550100', name: 'Owner', is_primary: true }, { address: SAM, name: 'Sam' }, { address: ALEX, name: 'Alex' }]));
  clearPlatformConfigCache();
});

const step = (name: string, args: Record<string, unknown> = {}) => ({ id: `c-${++n}`, name, arguments: args });
const opensTheJob = (title = 'Find three plumbers') => ({ toolCalls: [step('work_open', { kind: 'task', title, goal: 'three names with numbers' })] });
const reminder = () => ({ toolCalls: [step('work_open', { kind: 'reminder', what: 'Call the plumber', when: '2099-01-01T09:00:00Z' })] });
const texts = (sender: string, content: string) => (): void => {
  const id = `in-${++n}`;
  const conversationId = resolveOrCreateConversation(AGENT, { channel: 'imessage', provider: 'imessage', counterpartyId: sender, threadRoot: null } as never);
  insertInboundMessageIfAbsent({ id, agentId: AGENT, role: 'user', content, conversationId, channel: 'imessage', senderId: sender, authorized: true });
  recordInboundMeta(id, { channel: 'imessage', accountKind: 'agent', authorized: true, sender, recipientAddress: sender, chatType: 'dm', relation: 'known_contact' } as InboundMeta);
};
/** Turns run while anything is owed, as the clock wakes them: what each served, and its scripted tools. */
async function runs(): Promise<string[]> {
  const seen: string[] = [];
  for (let i = 0; i < 12; i++) {
    const [first] = nextOwed(AGENT);
    if (!first) break;
    const before = toolsRun.length;
    db().prepare("UPDATE agents SET status = 'idle'").run();
    await runV2Turn(AGENT);
    seen.push([`${first.event?.originIntent ?? `${first.kind} ${first.rank}`}:`, ...toolsRun.slice(before)].join(' '));
  }
  return seen;
}
const lines = () => (db().prepare(`SELECT COALESCE(c.counterparty_id, 'dashboard') || ': ' || m.content AS line FROM messages m LEFT JOIN conversations c ON c.id = m.conversation_id
  WHERE m.role = 'assistant' AND m.lane = 'owner' AND m.content NOT LIKE '[{%' ORDER BY m.seq`).all() as Array<{ line: string }>).map((r) => r.line);
const jobTurns = () => (db().prepare(`SELECT w.title FROM work_events e JOIN work w ON w.id = e.work_id
  WHERE e.kind = 'claim_turn' AND json_extract(e.payload, '$.how') = 'job'`).all() as Array<{ title: string }>).map((r) => r.title);
const tasks = () => (db().prepare("SELECT title FROM work WHERE kind = 'task' ORDER BY rowid").all() as Array<{ title: string }>).map((r) => r.title);
const askOf = (words: string) => (db().prepare(`SELECT w.state FROM work w JOIN messages m ON w.root_id = m.id WHERE w.kind = 'ask' AND m.content = ?`).get(words) as { state: string }).state;
const ASKED = 'owner_should_know:';
const notNow = { content: '[no-reply]' };
const looksUp = (tool: string, during?: () => void) => ({ toolCalls: [step(tool, { query: 'plumbers' })], during });

describe("a person who writes while the owner's job runs", () => {
  it('is answered at the next step, the owner is told, and the job goes on where it stopped, each once', async () => {
    await submitUserMessage(AGENT, 'Find me three plumbers.');
    model.script.push(opensTheJob(), looksUp('web_search', texts(SAM, 'Water is coming in!')), { content: 'Shut off the water.' },
      { content: 'Sam says water is coming in at the office.' },      looksUp('web_fetch'), { content: 'The plumbers: A, B and C.' });
    expect(await runs()).toEqual(['person 1: web_search', 'person 2:', ASKED, 'job 3: web_fetch']);
    expect(lines()).toEqual([`${SAM}: Shut off the water.`, 'dashboard: Sam says water is coming in at the office.', 'owner: The plumbers: A, B and C.']);
    expect(tasks()).toEqual(['Find three plumbers']);
    expect(askOf('Find me three plumbers.')).toBe('done');
    // The reply to the texter is handed to the channel's sender, whose delivery closes that request.
    expect(db().prepare("SELECT recipient_id AS recipient, outcome FROM deliveries WHERE tool = 'auto-route'").all()).toEqual([{ recipient: SAM, outcome: 'pending' }]);
  });

  it('the owner who has just written goes before that question, and the question before an older event', async () => {
    await submitUserMessage(AGENT, 'Find me three plumbers.');
    insertEngineEventIfAbsent({ id: 'older', agentId: AGENT, content: '[Engine event] older', originIntent: 'completion_report', work: null });
    model.script.push(opensTheJob(), looksUp('web_search', texts(SAM, 'One?')),
      { content: 'Sam one.', during: () => { void submitUserMessage(AGENT, 'How far are you?'); } }, { content: 'Two of three.' }, notNow,
      { content: 'The plumbers: A, B and C.' }, notNow);
    expect(await runs()).toEqual(['person 1: web_search', 'person 2:', 'person 1:', ASKED, 'job 3:', 'completion_report:']);
  });

  it('two people who write in turn are each served, and the job makes its step in between', async () => {
    await submitUserMessage(AGENT, 'Find me three plumbers.');
    model.script.push(opensTheJob(), looksUp('web_search', texts(SAM, 'One?')), { content: 'Sam one.' }, notNow,
      looksUp('web_fetch', texts(ALEX, 'Two?')), { content: 'Alex two.' }, notNow, looksUp('read_file', texts(SAM, 'Three?')), { content: 'Sam three.' }, notNow,
      { content: 'The plumbers: A, B and C.' });
    expect(await runs()).toEqual(['person 1: web_search', 'person 2:', ASKED, 'job 3: web_fetch', 'person 2:', ASKED, 'job 3: read_file', 'person 2:', ASKED, 'job 3:']);
    expect(lines().filter((l) => l.startsWith('owner'))).toEqual(['owner: The plumbers: A, B and C.']);
  });

  it('who writes during the last step finds the answer sent, once', async () => {
    await submitUserMessage(AGENT, 'Find me three plumbers.');
    model.script.push(opensTheJob(), looksUp('web_search'), { content: 'The plumbers: A, B and C.', during: texts(SAM, 'One?') }, { content: 'Sam one.' }, notNow);
    expect(await runs()).toEqual(['person 1: web_search', 'person 2:', ASKED]);
    expect(lines()).toEqual(['owner: The plumbers: A, B and C.', `${SAM}: Sam one.`]);
  });

  it('the owner asking how it goes in the same chat is answered next, and the job goes on', async () => {
    await submitUserMessage(AGENT, 'Find me three plumbers.');
    model.script.push(opensTheJob(), looksUp('web_search', () => { void submitUserMessage(AGENT, 'How far are you?'); }), { content: 'Two of three.' },
      { content: 'The plumbers: A, B and C.' });
    expect(await runs()).toEqual(['person 1: web_search', 'person 1:', 'job 3:']);
    expect(lines()).toEqual(['owner: Two of three.', 'owner: The plumbers: A, B and C.']);
  });

  it('an answer waits on the owner only when the agent assigns him the question, and the reminder names that call', async () => {
    const his = () => listActivity({ filter: 'yours', q: '', before: null }).items.map((i) => i.asks!.questions);
    await submitUserMessage(AGENT, 'Find me three plumbers.');
    model.script.push(opensTheJob(), looksUp('web_search', () => { void submitUserMessage(AGENT, 'How far are you?'); }), { content: 'Two of three.' },
      { content: 'The plumbers: A, B and C.' });
    await runs();
    expect(his(), 'a finished answer').toEqual([]);
    await runLadder(Date.now() + 3_600_000);
    expect(db().prepare("SELECT content FROM messages WHERE content LIKE '%has been held since%'").pluck().all()).toEqual([expect.stringContaining('assigned_to="user"')]);
    model.script.push({ toolCalls: [step('work_open', { kind: 'task', assigned_to: 'user', title: 'Which one shall I call?' })] }, { content: 'Which one shall I call?' });
    await runs();
    expect(his()).toEqual([['Which one shall I call?']]);
    await activityRouter.request(`/${listActivity({ filter: 'yours', q: '', before: null }).items[0].id}/done`, { method: 'POST' });
    expect(db().prepare("SELECT hold_kind FROM work WHERE title = 'Find three plumbers'").pluck().get(), 'Done lets the job go on').toBeNull();
  });

  it.each(['How far are you?', 'Never mind.'])('the owner (%s) and another person write in one step: both are answered, then the job goes on', async (words) => {
    await submitUserMessage(AGENT, 'Find me three plumbers.');
    model.script.push(opensTheJob(), looksUp('web_search', () => { void submitUserMessage(AGENT, words); texts(SAM, 'One?')(); }),
      looksUp('read_file'), { content: 'To the owner.' }, { content: 'Sam one.' }, notNow, { content: 'The plumbers: A, B and C.' });
    expect(await runs()).toEqual(['person 1: web_search', 'person 1: read_file', 'person 2:', ASKED, 'job 3:']);
    expect(lines()).toEqual(['owner: To the owner.', `${SAM}: Sam one.`, 'owner: The plumbers: A, B and C.']);
    expect([askOf(words), askOf('Find me three plumbers.')]).toEqual(['done', 'done']);
  });

  it('a second job asked beside the first gives way too, and both go on afterwards, each once', async () => {
    await submitUserMessage(AGENT, 'Find me three plumbers.');
    model.script.push(opensTheJob(), looksUp('web_search', () => { void submitUserMessage(AGENT, 'Find me an electrician too.'); }),
      opensTheJob('Find an electrician'), looksUp('read_file', texts(SAM, 'One?')), { content: 'Sam one.' }, notNow,
      { content: 'First answer.' }, { content: 'Second answer.' });
    expect(await runs()).toEqual(['person 1: web_search', 'person 1: read_file', 'person 2:', ASKED, 'job 3:', 'job 3:']);
    expect(jobTurns().filter((t, i, all) => all.indexOf(t) === i).sort()).toEqual(['Find an electrician', 'Find three plumbers']);
    expect([askOf('Find me three plumbers.'), askOf('Find me an electrician too.')]).toEqual(['done', 'done']);
    expect(tasks()).toEqual(['Find three plumbers', 'Find an electrician']);
  });

  it('a reminder set in the same turn is not what goes on: the job is', async () => {
    await submitUserMessage(AGENT, 'Remind me to call on Friday, and find me three plumbers.');
    model.script.push(reminder(), opensTheJob(), looksUp('web_search', texts(SAM, 'One?')), { content: 'Sam one.' }, notNow, { content: 'The plumbers: A, B and C.' });
    expect(await runs()).toEqual(['person 1: web_search', 'person 2:', ASKED, 'job 3:']);
    expect(jobTurns()).toEqual(['Find three plumbers']);
  });

  it("another person's job gives way to a third person in the same way", async () => {
    texts(SAM, 'Find me three plumbers.')();
    model.script.push(opensTheJob(), looksUp('web_search', texts(ALEX, 'Two?')), { content: 'Alex two.' }, notNow, { content: 'The plumbers: A, B and C.' }, notNow);
    expect(await runs()).toEqual(['person 2: web_search', 'person 2:', ASKED, 'job 4:', ASKED]);
    expect(lines()).toEqual([`${ALEX}: Alex two.`, `${SAM}: The plumbers: A, B and C.`]);
  });

  it.each([
    ['opened no task', [], 0],
    ['only set a reminder', [reminder()], 1],
  ])('a question of the owner that %s is not cut', async (_name, opening, opened) => {
    await submitUserMessage(AGENT, 'Which plumber is nearest?');
    model.script.push(...opening, looksUp('web_search', texts(SAM, 'One?')), looksUp('web_fetch'), { content: 'A is.' }, { content: 'Sam one.' }, notNow);
    expect(await runs()).toEqual(['person 1: web_search web_fetch', 'person 2:', ASKED]);
    expect(lines()).toEqual(['owner: A is.', `${SAM}: Sam one.`]);
    expect(tasks()).toHaveLength(opened);
  });
});
