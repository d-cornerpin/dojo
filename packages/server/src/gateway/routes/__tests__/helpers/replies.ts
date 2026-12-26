// A main agent, a working helper and an ended one, each with a message in its chat, and the send route.
import { chatRouter } from '../../chat.js';
import { insertMessage } from '../../../../memory/message-store.js';
import { freshDoneDb, doneDb } from '../../../../work/done/__tests__/helpers/done-db.js';
import { runMigrations } from '../../../../db/migrations.js';

const AT = 1_760_000_000_000;

export function seedReplies(): void {
  freshDoneDb();
  runMigrations();
  const agent = doneDb().prepare("INSERT INTO agents (id, name, status, config) VALUES (?, ?, ?, '{}')");
  agent.run('primary', 'Primary', 'idle');
  agent.run('helper', 'Scout', 'idle');
  agent.run('gone', 'Mira', 'terminated');
  const say = (id: string, agentId: string, role: 'user' | 'assistant', content: string): void => {
    insertMessage({ id, agentId, role, content, channel: 'dashboard' });
    doneDb().prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(AT, id);
  };
  say('asked', 'primary', 'assistant', 'Shall I book the "early" train?');
  say('not-shown', 'primary', 'assistant', 'I got stuck on that');
  say('his-own', 'primary', 'user', 'Plan the trip');
  say('from-a-working-helper', 'helper', 'assistant', 'Found two hotels');
  say('from-an-ended-helper', 'gone', 'assistant', 'The itinerary is ready');
}

export async function send(agentId: string, body: { content: string; replyTo: string }): Promise<{ status: number; id?: string; error?: string }> {
  const res = await chatRouter.request(`/${agentId}/messages`, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  const json = await res.json() as { data?: { messageId: string }; error?: string };
  return { status: res.status, id: json.data?.messageId, error: json.error };
}

export const row = (id: string) =>
  doneDb().prepare('SELECT content, inbound_meta FROM messages WHERE id = ?').get(id) as { content: string; inbound_meta: string | null };
