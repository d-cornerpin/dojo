// A message shows its attachments and what its turn shared, each file once, with a link that opens it; a file that is
// gone from the disk is said to be.
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../db/connection.js', async () => (await import('./helpers/activity-dojo.js')).connectionMock());
vi.mock('../../gateway/ws.js', async () => (await import('./helpers/activity-dojo.js')).socketMock());

import fs from 'node:fs';
import path from 'node:path';
import { homeDir } from '../../home.js';
const { MAIN, freshDojo, list, turn } = await import('./helpers/activity-dojo.js');
const { openTurnContext, endTurnContext } = await import('../../agent/turn-context.js');
const { queueCanvasDoc, queueLinkArtifact, queueScreenChip } = await import('../../agent/pending-attachments.js');
const { registerSharedFile, sharedFileIdOf } = await import('../../agent/tools/util.js');
const { agentUploadDir } = await import('../../gateway/upload-store.js');
beforeEach(freshDojo);

it('lists each once and names the missing one', async () => {
  const dir = fs.mkdtempSync(path.join(homeDir(), 'activity-'));
  const uploads = agentUploadDir(MAIN)!;
  fs.mkdirSync(uploads, { recursive: true });
  const [plan, photo] = [path.join(dir, 'plan.docx'), path.join(uploads, 'photo.png')];
  for (const f of [plan, photo]) fs.writeFileSync(f, 'x');
  const url = registerSharedFile(MAIN, plan, 1)!;
  const fileId = sharedFileIdOf(url)!;
  const base = { mimeType: 'x', size: 1, category: 'unknown' as const };
  openTurnContext(MAIN).turnNumber = 1;
  queueCanvasDoc(MAIN, { ...base, fileId, filename: 'plan.docx', path: plan, openInCanvas: true });
  queueLinkArtifact(MAIN, plan, { url });
  queueLinkArtifact(MAIN, path.join(dir, 'scratch.txt'), { size: 1 });
  queueScreenChip(MAIN);
  endTurnContext(MAIN);
  await turn({ by: 'nothing', says: 'The plan', files: [{ ...base, fileId: 'u1', filename: 'photo.png', path: photo }] });
  await turn({ by: 'nothing', says: 'No file' });

  const files = async () => (await list('?filter=files')).items.map((i) => i.files);
  expect(await files()).toEqual([[
    { name: 'photo.png', url: '/api/upload/file/main/photo.png', path: photo, missing: false },
    { name: 'plan.docx', url: `/api/upload/download/${fileId}`, path: plan, missing: false },
  ]]);
  fs.rmSync(plan);
  expect((await files())[0].map((f) => f.missing)).toEqual([false, true]);
});

it('shows two files of one name, and a file with its upload copy once', async () => {
  const dir = fs.mkdtempSync(path.join(homeDir(), 'activity-'));
  const uploads = agentUploadDir(MAIN)!;
  fs.mkdirSync(uploads, { recursive: true });
  const [may, june, copy] = [path.join(dir, 'may/report.md'), path.join(dir, 'june/report.md'), path.join(uploads, 'stamp-report.md')];
  for (const [f, words] of [[may, 'May'], [june, 'June, longer'], [copy, 'May']]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, words); }
  openTurnContext(MAIN).turnNumber = 1;
  for (const f of [may, june]) queueCanvasDoc(MAIN, { fileId: sharedFileIdOf(registerSharedFile(MAIN, f, 1))!, filename: 'report.md', mimeType: 'text/markdown', size: fs.statSync(f).size, path: f, category: 'text' });
  queueLinkArtifact(MAIN, may, { url: registerSharedFile(MAIN, may, 1)! });
  endTurnContext(MAIN);
  await turn({ by: 'nothing', says: 'Two reports', files: [{ fileId: 'u1', filename: 'report.md', path: copy, size: 3, mimeType: 'text/markdown', category: 'text' }] });
  expect((await list()).items[0].files.map((f) => [f.name, f.path])).toEqual([['report.md', copy], ['report.md', june]]);
});
