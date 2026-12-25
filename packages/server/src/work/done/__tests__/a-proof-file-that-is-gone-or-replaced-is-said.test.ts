// A file cited as proof and then removed cannot be opened, so it cannot be approved; one replaced since the
// hand-in opens with a line saying so.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

import { freshBoard, call, stateOf, eventCount, PM, MAIN, TASK } from './helpers/decision-world.js';

/** The main agent writes a file for its task and hands it in. */
async function handedInFile(): Promise<string> {
  freshBoard(MAIN);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dojo-proof-')), 'report.txt');
  const wrote = await call(MAIN, 'file_write', { path: file, content: 'the first totals' });
  expect(wrote.isError, wrote.content).toBe(false);
  const r = await call(MAIN, 'work_update', { action: 'hand_in', task_id: TASK, outcome: 'finished', proof: [{ kind: 'file', ref: file }], note: 'Written' });
  expect(r.isError, r.content).toBe(false);
  return file;
}
const open = () => call(PM, 'work_validate', { action: 'open_proof', task_id: TASK, item: 0 });
const approve = () => call(PM, 'work_validate', { action: 'decide', task_id: TASK, verdict: 'approve', reason: 'Looks done' });

describe('a proof file that is gone or replaced is said', () => {
  it('a removed file answers as an error, is not recorded as opened, and cannot be approved', async () => {
    fs.rmSync(await handedInFile());
    const r = await open();
    expect(r.isError).toBe(true);
    expect(r.content).toContain('send_back');
    expect(eventCount('proof_opened')).toBe(0);
    expect((await approve()).isError).toBe(true);
    expect(stateOf()).toBe('handed_in');
  });

  it('a replaced file opens with a line saying it changed', async () => {
    const file = await handedInFile();
    expect((await open()).content).not.toContain('has changed');
    fs.writeFileSync(file, 'other totals');
    const r = await open();
    expect(r.content).toContain('has changed since it was handed in');
    expect(r.content).toContain('other totals');
  });
});
