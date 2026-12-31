// A message from another agent that is longer than one proof view is cut, and its end line still closes it
// before the engine's note that the view is cut.
import { it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async () => 'ran', isRunning: () => false }) }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { deliverA2AMessage } from '../../../agent/a2a-transport.js';
import { fenceEnd, fenceHead } from '../../../tools/external-content.js';
import { EXCERPT_BYTES } from '../file-facts.js';
import { doneDb } from './helpers/done-db.js';
import { freshBoard, call, WORKER, MAIN, PM } from './helpers/decision-world.js';

it('closes the other agent\'s words where the view is cut', async () => {
  freshBoard();
  const asked = await deliverA2AMessage({ intent: 'ASSIGN', threadId: 'thr-long', requiresResponse: true, payload: 'Draft a technique for each pattern.', toAgent: WORKER, fromAgent: MAIN });
  const sent = await call(WORKER, 'send_to_agent', { agent: MAIN, intent: 'COMPLETE', payload: 'A draft was saved for the invoices. '.repeat(300), thread_id: asked.threadId });
  expect(sent.isError, sent.content).toBe(false);
  const shown = (await call(PM, 'work_validate', { action: 'open_proof', task_id: asked.autoCreatedTaskId!, item: 0 })).content;
  const head = /\[EXTERNAL agent report ([0-9a-f]{8}) from /.exec(shown);
  expect(head, shown.slice(0, 600)).not.toBeNull();
  expect(shown).toMatch(new RegExp(`\\n\\[END EXTERNAL agent report ${head![1]}\\]\\n\\n\\[Engine note: only this view ends here`));

  // Wherever the cut falls near either line of the fence: an opening that is shown is closed before the note.
  const code = head![1], opening = fenceHead('agent report', code, 'ranger', true), end = fenceEnd('agent report', code);
  const cutAt = async (text: string) => {
    expect(doneDb().prepare("UPDATE messages SET content = ? WHERE content LIKE '%[EXTERNAL agent report%' OR content LIKE 'before%'").run(text).changes).toBeGreaterThan(0);
    return (await call(PM, 'work_validate', { action: 'open_proof', task_id: asked.autoCreatedTaskId!, item: 0 })).content;
  };
  const tail = '\n\n[Thread open]';
  for (let past = -2; past <= end.length + 3; past++) {   // characters of the end line's surroundings inside the view
    const body = 'x'.repeat(EXCERPT_BYTES - opening.length - 1 - past);
    const view = await cutAt(`${opening}\n${body}\n${end}${tail}`);
    expect(view.split('\n[Engine note:')[0], `end, ${past}`).toContain(`\n${end}`);
  }
  for (let past = 1; past <= opening.length + 3; past += 7) {
    const view = await cutAt(`${'before'.padEnd(EXCERPT_BYTES - past, '.')}${opening}\n${'x'.repeat(50)}\n${end}${tail}`);
    expect(view.split('\n[Engine note:')[0], `opening, ${past}`).toContain(`\n${end}`);
  }
});
