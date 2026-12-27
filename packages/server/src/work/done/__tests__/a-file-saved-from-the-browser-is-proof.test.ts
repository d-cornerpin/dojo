// A file the worker saved with `save_download` is a file it wrote: its hand-in may cite it.
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { browserPages } from '../../../agent/tools/__tests__/browser-pages.js';
import { MAIN } from '../../../agent/tools/__tests__/scratch-dojo.js';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const { act, open, ref } = await browserPages({
  '/': '<a download="statement.txt" href="/file">Statement</a>',
  '/file': (_req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Disposition': 'attachment' }); res.end('Balance 40'); },
});
const { executeTool, toolResultOf } = await import('../../../agent/tools/index.js');
const { getDb } = await import('../../../db/connection.js');
const call = async (name: string, args: Record<string, unknown>) => toolResultOf(await executeTool(MAIN, { id: `call-${name}`, name, arguments: args })).content;

it('is taken as proof of the task it was fetched for', async () => {
  await call('work_open', { kind: 'task', title: 'Fetch the statement', goal: 'The statement is saved on this Mac' });
  const task = getDb().prepare("SELECT id FROM work WHERE title = 'Fetch the statement'").pluck().get() as string;
  await act({ action: 'click', ref: ref(await open('/'), 'Statement') });
  await expect.poll(() => act({ action: 'downloads' })).toContain('ready');
  const download_id = (await act({ action: 'downloads' })).match(/\b(d[0-9a-f]{8})\b/)![1];
  const saved = path.join(process.env.HOME!, 'statement.txt');
  await act({ action: 'save_download', download_id, destination: saved });
  const said = await call('work_update', { action: 'hand_in', task_id: task, outcome: 'finished', proof: [{ kind: 'file', ref: saved }], note: 'The statement is saved.' });
  expect(said).not.toContain('never wrote');
  expect(getDb().prepare('SELECT state FROM work WHERE id = ?').pluck().get(task), said).toMatch(/handed_in|done/);
}, 30_000);
