// A document the owner was shown in the canvas stands in Activity with the message that brought it, once however often it
// was changed, and with no chip on the reply; a file he was not shown does not.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
const { scratchDojo, MAIN, HELPER } = await import('./scratch-dojo.js');
const { home, text } = await scratchDojo('activity-files', { 'work/made.png': 'png', 'work/old.md': '# Old\n' });
const { getDb } = await import('../../../db/connection.js');
const { openTurnContext, endTurnContext } = await import('../../turn-context.js');
const { drainPendingAttachments } = await import('../../pending-attachments.js');
const { getCurrentCanvas, setCurrentCanvas } = await import('../../canvas-state.js');
const { settleLook } = await import('../../../services/look/look.js');
const { composeTurnDeliverySummary } = await import('../../../tracker/task-stamps.js');
const { list, turn, world } = await import('../../../services/__tests__/helpers/activity-dojo.js');

const at = (name: string) => path.join(home, 'work', name);
const lastTurn = (): number => getDb().prepare('SELECT COALESCE(MAX(turn_number), 0) FROM turns').pluck().get() as number;
beforeEach(() => {
  world.db = getDb();
  getDb().exec('DELETE FROM messages; DELETE FROM turns; DELETE FROM turn_artifacts');
  setCurrentCanvas(MAIN, null); setCurrentCanvas(HELPER, null);
});

/** A scheduled turn runs the calls and says its last word; the files under that message in Activity. */
async function brought(agent: string, ...calls: Array<[string, Record<string, unknown>]>) {
  const turnNumber = lastTurn() + 1;
  openTurnContext(agent).turnNumber = turnNumber;
  for (const [tool, args] of calls) expect(await text(agent, tool, args)).not.toMatch(/^Error|BLOCKED/);
  const chips = drainPendingAttachments(agent).map((a) => a.filename);
  endTurnContext(agent);
  await turn({ agent, by: 'scheduler', says: 'I made you a trip plan' });
  return { files: (await list('?filter=files')).items.flatMap((i) => i.files), chips, turnNumber };
}

it.each([[MAIN], [HELPER]])('a document %s wrote and changed twice comes once, opens, and leaves no chip', async (agent) => {
  const { files, chips, turnNumber } = await brought(agent, ['file_write', { path: at('trip.md'), content: '# Trip\n' }],
    ['file_append', { path: at('trip.md'), content: 'Train at nine\n' }],
    ['file_patch', { path: at('trip.md'), patches: [{ search: 'nine', replace: 'ten' }] }]);
  expect(files).toEqual([{ name: 'trip.md', path: at('trip.md'), missing: false, url: expect.stringMatching(/\/api\/upload\/download\/[\w-]+$/) }]);
  expect(chips).toEqual([]);
  expect(composeTurnDeliverySummary(agent, turnNumber), 'showing it is no handover').not.toContain('trip.md');
});

it('a document still open from an earlier run comes again when it is changed', async () => {
  await brought(MAIN, ['file_write', { path: at('weekly.md'), content: '# One\n' }]);
  getDb().exec('DELETE FROM messages; DELETE FROM turn_artifacts');
  expect((await brought(MAIN, ['file_write', { path: at('weekly.md'), content: '# Two\n' }])).files.map((f) => f.name)).toEqual(['weekly.md']);
});

it('a Word document, a spreadsheet and a PDF made on this Mac come', async () => {
  const { files } = await brought(HELPER, ['office_create_word_document', { filename: 'plan.docx', content: [{ type: 'paragraph', text: 'Trip' }] }],
    ['office_create_spreadsheet', { filename: 'costs.xlsx', sheets: [{ name: 'A', rows: [['Train', 40]] }] }],
    ['pdf_create', { filename: 'ticket.pdf', content: [{ type: 'paragraph', text: 'Seat twelve' }] }]);
  expect(files.map((f) => f.name)).toEqual(['plan.docx', 'costs.xlsx', 'ticket.pdf']);
});

it('a presentation made on this Mac comes, though no canvas shows it', async () => {
  const { files, chips } = await brought(HELPER, ['office_create_presentation', { filename: 'trip deck', slides: [{ layout: 'title', title: 'Trip' }] }]);
  expect(files).toEqual([{ name: 'trip_deck.pptx', path: expect.stringMatching(/trip_deck\.pptx$/), missing: false, url: expect.stringMatching(/\/api\/upload\/download\/[\w-]+$/) }]);
  expect(chips).toEqual([]);
  expect(getCurrentCanvas(HELPER)).toBeNull();
});

it('a look that told him on the dashboard brings its document', async () => {
  const turnNumber = lastTurn() + 1;
  openTurnContext(MAIN).turnNumber = turnNumber;
  await text(MAIN, 'file_write', { path: at('look.md'), content: '# Seen\n' });
  expect(await text(MAIN, 'raise', { decision: 'tell', channel: 'dashboard', topic: 'The boiler is due', why: 'its service ends in May' })).toContain('as your reply');
  endTurnContext(MAIN);
  await turn({ agent: MAIN, by: 'look', says: 'The boiler is due; I wrote down the dates' });
  settleLook(MAIN, turnNumber, getDb().prepare("SELECT id FROM messages WHERE origin_intent = 'look'").pluck().get() as string);
  expect((await list()).items.map((i) => [i.text, i.files.map((f) => f.name)])).toEqual([['The boiler is due; I wrote down the dates', ['look.md']]]);
});

it('a picture shown in the canvas comes', async () => {
  expect((await brought(MAIN, ['canvas_render', { path: at('made.png') }])).files.map((f) => f.name)).toEqual(['made.png']);
});

it('a file he was not shown stays out', async () => {
  fs.mkdirSync(at(''), { recursive: true });
  expect((await brought(MAIN, ['file_write', { path: at('run.log'), content: 'step 1\n' }], ['file_read', { path: at('old.md') }])).files).toEqual([]);
});

it('a raise out of a turn that answers someone else brings the documents of that turn', async () => {
  Object.assign(openTurnContext(MAIN), { turnNumber: 1, address: { kind: 'person', isOwner: false, routed: true, deliveryChannel: 'sms', name: 'Contact' } });
  await text(MAIN, 'file_write', { path: at('found.md'), content: '# Found\n' });
  expect(await text(MAIN, 'raise', { decision: 'tell', channel: 'dashboard', topic: 'The permit', why: 'it ends soon', message: 'The permit ends on Friday', needs_reply: false })).not.toMatch(/^Error/);
  endTurnContext(MAIN);
  expect((await list()).items.map((i) => [i.text, i.files.map((f) => f.name)])).toEqual([['The permit ends on Friday', ['found.md']]]);
});
