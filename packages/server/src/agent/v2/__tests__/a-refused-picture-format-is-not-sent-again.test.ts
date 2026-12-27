// A picture whose format the model refuses is left out of the next try: the person is answered, a later question too,
// and the model keeps its sight. Through the real runtime, recovery and assembler, with only the model scripted.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../db/connection.js', async () => (await import('./helpers/scripted-turn.js')).connectionMock());
const { calls } = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('../../model.js', async (orig) => ({
  ...(await orig<object>()), getContextWindow: () => 200000,
  callModel: async (p: { agentId: string; messages: unknown }) => {
    turnContext(p.agentId)!.dialledModelId = 'm';
    calls.push(JSON.stringify(p.messages));
    if (calls.at(-1)!.includes('"type":"image"')) {
      const message = '400 unsupported image format';
      throw new AgentError(message, p.agentId, { code: 'MODEL_CALL_FAILED', provider: classifyProviderError({ status: 400, message }) });
    }
    return { content: `Answer ${calls.length}.`, toolCalls: [], inputTokens: 1, outputTokens: 1, stopReason: 'end_turn' };
  },
}));
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('./helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('./helpers/scripted-turn.js')).loggerMock());

import { AGENT, db, freshDesk } from './helpers/scripted-turn.js';
import { runMigrations } from '../../../db/migrations.js';
import { insertMessage } from '../../../memory/message-store.js';
import { getAgentRuntime } from '../../runtime.js';
import { turnContext } from '../../turn-context.js';
import { AgentError } from '../../errors.js';
import { classifyProviderError } from '../../provider-error.js';
import { recoveryRunStreak } from '../../shared-state.js';

let dir: string;
beforeEach(() => {
  freshDesk(runMigrations);
  db().prepare(`UPDATE models SET capabilities = '["tools","vision"]'`).run();
  db().prepare(`INSERT INTO conversations (id, agent_id, channel, provider, counterparty_id, created_at) VALUES ('conv', ?, 'dashboard', NULL, 'owner', datetime('now'))`).run(AGENT);
  dir = fs.mkdtempSync(path.join(process.env.DOJO_TEST_HOME_ROOT || os.tmpdir(), 'refused-format-'));
  calls.length = 0;
  recoveryRunStreak.clear();
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

function asks(id: string, content: string, file?: string): void {
  insertMessage({ id, agentId: AGENT, role: 'user', content, channel: 'dashboard', senderId: 'owner', conversationId: 'conv',
    inboundMeta: JSON.stringify({ channel: 'dashboard', relation: 'owner' }) });
  if (file) {
    const at = path.join(dir, file);
    fs.writeFileSync(at, 'a picture');
    db().prepare('UPDATE messages SET attachments = ? WHERE id = ?')
      .run(JSON.stringify([{ fileId: file, filename: file, mimeType: 'image/png', size: 9, path: at, category: 'image' }]), id);
  }
  void getAgentRuntime().handleMessage(AGENT, '');
}
const answered = (id: string) => vi.waitFor(() => {
  expect(db().prepare("SELECT state FROM work WHERE kind = 'ask' AND root_id = ?").get(id)).toEqual({ state: 'done' });
}, { timeout: 8000, interval: 50 });

it('the next try goes without the picture, and a later question is answered at once', async () => {
  asks('photo', 'What is on this photo?', 'yard.png');
  await answered('photo');
  expect(calls).toHaveLength(2);
  expect(calls[0]).toContain('"type":"image"');
  expect(calls[1]).toContain('of a format it does not take');

  asks('sum', 'What is 2 + 2?');
  await answered('sum');
  expect(calls).toHaveLength(3);
  expect(db().prepare("SELECT capabilities FROM models WHERE id = 'm'").get()).toEqual({ capabilities: '["tools","vision"]' });
}, 20_000);
