// What the owner types in the new-agent form is his first message to that agent: one row with his mark, shown once,
// one wake, and a request the agent's reply closes. Through `POST /api/agents` and the real turn.
import { beforeEach, expect, it, vi } from 'vitest';

const seen = vi.hoisted(() => ({ wakes: [] as unknown[][], frames: [] as Array<{ type: string; message?: { id: string; role: string } }> }));

vi.mock('../../../db/connection.js', async () => (await import('../../../agent/v2/__tests__/helpers/scripted-turn.js')).connectionMock());
vi.mock('../../../agent/model.js', async (orig) => (await import('../../../agent/v2/__tests__/helpers/scripted-turn.js')).modelMock(await orig()));
vi.mock('../../../agent/runtime.js', () => ({ getAgentRuntime: () => ({ handleMessage: async (...a: unknown[]) => { seen.wakes.push(a); }, getAgentUptime: () => 0 }) }));
vi.mock('../../../memory/assembler.js', async () => (await import('../../../agent/v2/__tests__/helpers/scripted-turn.js')).assemblerMock());
vi.mock('../../../memory/compaction.js', async (orig) => ({ ...(await orig<object>()), checkAndCompact: async () => ({ leafCreated: 0, tokensReclaimed: 0 }) }));
vi.mock('../../../memory/embeddings.js', async () => (await import('../../../agent/v2/__tests__/helpers/scripted-turn.js')).embeddingsMock());
vi.mock('../../../router/selector.js', () => ({ selectModel: () => null, logRouterDecision: () => {}, getSystemModel: () => null }));
vi.mock('../../../logger.js', async () => (await import('../../../agent/v2/__tests__/helpers/scripted-turn.js')).loggerMock());
vi.mock('../../ws.js', async (orig) => {
  const real = await orig<typeof import('../../ws.js')>();
  return { ...real, broadcast: (e: Parameters<typeof real.broadcast>[0]) => { seen.frames.push(e as never); real.broadcast(e); } };
});

import { runV2Turn } from '../../../agent/v2/loop.js';
import { db, freshDesk, model } from '../../../agent/v2/__tests__/helpers/scripted-turn.js';
import { runMigrations } from '../../../db/migrations.js';
import { agentsRouter } from '../agents.js';

const TYPED = 'Keep the pantry list up to date.';
const rows = (id: string, role: string) => db().prepare('SELECT id, content, channel, sender_id, inbound_meta FROM messages WHERE agent_id = ? AND role = ?')
  .all(id, role) as Array<{ id: string; content: string; channel: string | null; sender_id: string | null; inbound_meta: string | null }>;
const requests = (id: string) => (db().prepare("SELECT state FROM work WHERE agent_id = ? AND kind = 'ask'").all(id) as Array<{ state: string }>).map((r) => r.state);

async function recruit(): Promise<string> {
  const res = await agentsRouter.request('/', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Pantry Helper', systemPrompt: TYPED, modelId: 'm' }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { data: { id: string } }).data.id;
}

beforeEach(() => {
  freshDesk(runMigrations);
  seen.wakes.length = 0;
  seen.frames.length = 0;
});

it('is saved once with his mark, shown once, and wakes the agent once', async () => {
  const id = await recruit();
  const [first, ...more] = rows(id, 'user');
  expect(more).toEqual([]);
  expect(first).toMatchObject({ content: TYPED, channel: 'dashboard', sender_id: 'owner' });
  expect(JSON.parse(first.inbound_meta!)).toMatchObject({ channel: 'dashboard', relation: 'owner', authorized: true });
  expect(seen.frames.filter((f) => f.type === 'chat:message').map((f) => f.message!.id)).toEqual([first.id]);
  expect(seen.wakes).toEqual([[id, TYPED]]);
});

it('leaves the instructions row and the charter without his mark', async () => {
  const id = await recruit();
  expect(rows(id, 'system')).toEqual([expect.objectContaining({ content: TYPED, channel: null, sender_id: null, inbound_meta: null })]);
  expect(db().prepare('SELECT charter FROM agents WHERE id = ?').get(id)).toEqual({ charter: TYPED });
});

it('is a request the agent\'s reply closes', async () => {
  const id = await recruit();
  expect(requests(id)).toEqual(['open']);
  model.script.push({ content: 'The pantry list is up to date.' });
  await runV2Turn(id);
  expect(requests(id)).toEqual(['done']);
});
