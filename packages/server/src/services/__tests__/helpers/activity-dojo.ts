// A Dojo with a main agent, a helper and a Healer, whose turns are written as the engine writes them. Every test
// file mocks the connection and the socket itself (vi.mock is hoisted per file).
import Database from 'better-sqlite3';
import type { ActivityItem, ActivityPage, ActivitySummary } from '@dojo/shared';

export const world: { db: Database.Database | null; frames: string[] } = { db: null, frames: [] };
export const connectionMock = () => ({ getDb: () => world.db!, getReadOnlyDb: () => world.db!, getDbPath: () => ':memory:', closeDb: () => {} });
export const socketMock = () => ({ broadcast: (e: { type: string }) => { world.frames.push(e.type); }, onBroadcast: () => () => {}, stampPersistedRow: () => 'stamped' });

export const MAIN = 'main', HELPER = 'helper', HEALER = 'healer';

export async function freshDojo(): Promise<void> {
  const { runMigrations } = await import('../../../db/migrations.js');
  const { clearPlatformConfigCache } = await import('../../../config/platform.js');
  world.db = new Database(':memory:');
  runMigrations();
  const add = world.db.prepare("INSERT INTO agents (id, name, status, config) VALUES (?, ?, 'idle', '{}')");
  add.run(MAIN, 'Main Desk'); add.run(HELPER, 'Travel Desk'); add.run(HEALER, 'Healer');
  world.db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('primary_agent_id', ?), ('healer_agent_id', ?)").run(MAIN, HEALER);
  clearPlatformConfigCache();
  world.frames.length = 0;
}

interface Turn { agent?: string; by: 'owner' | 'contact' | 'nothing' | (string & {}); says: string; channel?: string; recorded?: boolean; files?: object[]; at?: number }

/** One turn: what started it, what the agent said last, and whether the answer was recorded. Returns the message id. */
export async function turn({ agent = MAIN, by, says, channel = 'dashboard', recorded = true, files, at }: Turn): Promise<string> {
  const store = await import('../../../memory/message-store.js');
  const { startTurn, finalizeTurn } = await import('../../../agent/v2/turn-record.js');
  const { resolveOrCreateConversation } = await import('../../../memory/conversations.js');
  const person = by === 'owner' || by === 'contact';
  const conversationId = person ? resolveOrCreateConversation(agent, { channel, provider: null, counterpartyId: by, threadRoot: null }) : null;
  const asked = person
    ? store.insertMessage({ agentId: agent, role: 'user', content: 'Could you look at this?', channel, senderId: by, conversationId,
      inboundMeta: JSON.stringify({ channel, accountKind: 'agent', authorized: true, relation: by === 'owner' ? 'owner' : 'known_contact' }) }).id : null;
  const event = person || by === 'nothing' ? null : store.insertEngineEvent({ agentId: agent, content: 'due', originIntent: by, work: null }).id;
  const n = startTurn({ agentId: agent, kind: person ? 'user' : event ? 'engine' : null, subjectKind: person ? 'conv' : event ? 'engine_event' : 'none',
    subjectId: event, rootKind: by === 'scheduler' ? 'occurrence' : null, rootId: null, sourceMessageId: asked, convKey: null });
  const { id } = store.insertMessage({ agentId: agent, role: 'assistant', content: says, turnNumber: n, conversationId, attachments: files && JSON.stringify(files) });
  if (at) world.db!.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(at, id);
  finalizeTurn(agent, n, 'answered', recorded, recorded ? id : null);
  return id;
}

const ask = async (path: string, body?: object): Promise<{ status: number; data: unknown }> => {
  const { activityRouter } = await import('../../../gateway/routes/activity.js');
  const res = await activityRouter.request(path, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, data: (await res.json() as { data: unknown }).data };
};
export const list = async (query = ''): Promise<ActivityPage> => (await ask(`/${query}`)).data as ActivityPage;
export const texts = async (query = ''): Promise<string[]> => (await list(query)).items.map((i: ActivityItem) => i.text);
export const summary = async (): Promise<ActivitySummary> => (await ask('/summary')).data as ActivitySummary;
export const post = async (path: 'seen' | 'greeted', body: object): Promise<number> => (await ask(`/${path}`, body)).status;
export const item = (id: string) => ask(`/${id}`);
