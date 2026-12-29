// The lists of what went out show sends only: filled fields neither stand among them nor push a real send off the end.
import { expect, it, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', async () => (await import('./helpers/ladder-world.js')).wsMock());
vi.mock('../../../agent/runtime.js', async () => (await import('./helpers/ladder-world.js')).runtimeMock());
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { getRecentOutbound, renderRecentOutboundBlock } from '../../../agent/v2/outbound-ledger.js';
import { recordAct } from '../../../agent/surface/receipt.js';
import { writeToolReceipt } from '../../../receipts/store.js';
import { freshBoard, call, PM, TASK, WORKER } from './helpers/decision-world.js';
import { doneDb } from './helpers/done-db.js';

const ID = 'abcd1234-0000-4000-8000-000000000000';

/** One mail, then six filled fields, all on the worker's task. */
function mailThenForm(): void {
  freshBoard();
  doneDb().prepare('UPDATE work SET id = ? WHERE id = ?').run(ID, TASK);
  writeToolReceipt({ agentId: WORKER, tool: 'gmail_send', tier: 1, verified: true, basis: 'provider-id', recipient: 'someone@example.com' });
  doneDb().prepare("UPDATE tool_receipts SET created_at = datetime('now', '-1 minute')").run();
  for (let i = 0; i < 6; i++) recordAct(WORKER, 'web_browse', 'type', [`textbox "Field ${i}"`]);
  doneDb().prepare('UPDATE tool_receipts SET task_id = ?').run(ID);
}

it('RECENT OUTBOUND keeps the mail and lists no field', () => {
  mailThenForm();
  const block = renderRecentOutboundBlock(getRecentOutbound(WORKER, 24, 5));
  expect(block).toContain('someone@example.com');
  expect(block?.split('\n')).toHaveLength(2);
});

it("a question about the task shows the worker its mail, not its fields", async () => {
  mailThenForm();
  const r = await call(PM, 'send_to_agent', { agent: WORKER, intent: 'QUESTION', payload: 'What did you send for abcd1234?' });
  expect(r.isError, r.content).toBe(false);
  const { content } = doneDb().prepare("SELECT content FROM messages WHERE agent_id = ? AND content LIKE '%What did you send%'").get(WORKER) as { content: string };
  expect(content).toContain('gmail_send verified (provider-id) → someone@example.com');
  expect(content).not.toContain('web_browse');
});
