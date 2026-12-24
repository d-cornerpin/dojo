// A watch reads its command's own output: a person's message arriving while it runs does not hand the command to
// the background, so nothing but the output is ever compared or stored.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran' }) }));
const box = await import('./helpers/missed-runs-box.js');
const { watchChainSettled } = await import('../runner.js');
const { noteArrivalWhileBusy } = await import('../../agent/shared-state.js');
const { openAsk } = await import('../../work/store.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slow-watch-'));
const [hold, started, go] = ['hold', 'started', 'go'].map((f) => path.join(dir, f)) as [string, string, string];
beforeAll(() => box.openBox());
afterAll(() => { box.closeBox(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('a watched command is read whole while a message arrives', () => {
  it('starts no run for an unchanged output', async () => {
    box.at('2026-03-02T12:00:00Z');
    const made = await box.call('work_open', {
      kind: 'task', title: 'Slow watch', goal: 'tell me when it changes',
      watch: { kind: 'command', script: `if [ -f '${hold}' ]; then touch '${started}'; while [ ! -f '${go}' ] && [ -d '${dir}' ]; do sleep 0.05; done; fi; echo same` },
      scheduled_start: '2026-03-02T12:00', repeat_interval: 10, repeat_unit: 'minutes', allow_duplicate: true,
    });
    expect(made.isError, made.content).toBeFalsy();
    const id = /task_id=([\w-]+)/.exec(made.content)![1]!;

    fs.writeFileSync(hold, '');
    box.at('2026-03-02T12:10:00Z');
    await box.checkScheduledTasks();
    await vi.waitFor(() => expect(fs.existsSync(started)).toBe(true));
    box.db().prepare("INSERT INTO conversations (id, agent_id, channel, counterparty_id) VALUES ('conv-1', ?, 'dashboard', 'owner')").run(box.MAIN);
    box.db().prepare("INSERT INTO messages (id, agent_id, role, content, lane, conversation_id, channel, created_at) VALUES ('msg-1', ?, 'user', 'and thanks', 'owner', 'conv-1', 'dashboard', ?)")
      .run(box.MAIN, Date.now());
    openAsk({ agentId: box.MAIN, messageId: 'msg-1', conversationId: 'conv-1', requesterId: 'owner', openedAt: Date.now(), title: 'and thanks' });
    noteArrivalWhileBusy(box.MAIN);
    setTimeout(() => fs.writeFileSync(go, ''), 300);
    await watchChainSettled();

    expect(box.runsOf(id)).toBe(0);
  });
});
