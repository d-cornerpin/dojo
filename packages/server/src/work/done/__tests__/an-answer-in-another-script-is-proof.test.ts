// A message in Japanese or Russian is an answer, not an empty status update: it proves the hand-in.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/done-db.js')).connectionMock());
vi.mock('../../../gateway/ws.js', () => ({ broadcast: () => {}, stampPersistedRow: (e: unknown) => e }));
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });



import { freshBoard, call, deliveredToOwner, stateOf, WORKER, TASK } from './helpers/decision-world.js';

describe('an answer in another script is proof', () => {
  for (const words of ['報告書は十二の章があります。合計は三ページ目です。', 'В отчёте двенадцать разделов, итоги на третьей странице.']) {
    it(words, async () => {
      freshBoard();
      const d = deliveredToOwner(WORKER, words);
      const r = await call(WORKER, 'work_update', { action: 'hand_in', task_id: TASK, outcome: 'finished', proof: [{ kind: 'delivery', ref: d }], note: 'Report sent to the owner' });
      expect(r.content).not.toMatch(/status claim/);
      expect(stateOf()).toBe('handed_in');
    });
  }
});
