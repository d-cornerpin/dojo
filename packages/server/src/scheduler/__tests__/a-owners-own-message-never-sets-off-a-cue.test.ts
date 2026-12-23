// A words cue means "when someone else brings it up": the owner's own message never arms it, on any channel.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { InboundMeta } from '@dojo/shared';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { watchChainSettled } = await import('../runner.js');
const { insertMessage } = await import('../../memory/message-store.js');
const { recordInboundMeta } = await import('../../agent/v2/inbound-channel.js');

beforeAll(() => box.openBox());
afterAll(() => box.closeBox());

const cue = async (word: string): Promise<string> => {
  const made = await box.call('work_open', { kind: 'reminder', what: `Ask about ${word}`, watch: { kind: 'words', words: [word] } });
  return /task_id=([\w-]+)/.exec(made.content)![1]!;
};
/** An inbound message as its watcher records it: the meta the engine stamps decides who counts as "someone else". */
const mail = async (meta: InboundMeta, words: string): Promise<void> => {
  const { id } = insertMessage({ agentId: box.MAIN, role: 'user', content: words });
  recordInboundMeta(id, meta);
  await box.checkScheduledTasks();
  await watchChainSettled();
};

describe('the owner\'s own message never sets off a cue', () => {
  it('a message from the owner with the words makes no run', async () => {
    const id = await cue('landlord');
    await mail({ channel: 'sms', sender: 'landlord@example.com', relation: 'owner' }, 'Did the landlord write yet?');
    expect(box.runsOf(id)).toBe(0);
  });

  it('the same words from another sender arm the reminder and make one run', async () => {
    const id = await cue('plumber');
    await mail({ channel: 'sms', sender: 'plumber@example.com' }, 'Did the plumber write yet?');
    expect(box.runsOf(id)).toBe(1);
  });
});
