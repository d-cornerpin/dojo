// The one open request for the owner's hand in the browser: one row per agent, there only while it waits. Activity marks
// the message of its turn. When it ends the agent is told once, in the work it stopped in.
import { randomUUID } from 'node:crypto';
import { getDb } from '../../db/connection.js';
import { withUnit } from '../../db/unit.js';
import { getConfigValue, setConfigValue } from '../../config/config-value.js';
import { insertEngineEventIfAbsent, type EngineEventWork } from '../../memory/message-store.js';
import { outsideSpan } from '../../tools/external-content.js';
import { turnContext } from '../turn-context.js';
import { clearHold, setHold, holdOf } from '../../work/done/hold.js';
import type { AgentBrowser } from './session.js';
import { label, origin } from './observe.js';

export interface OpenRequest { hold?: string; id: string; agentId: string; turn: number; reason: string; site: string; work: EngineEventWork; }
export const requestKey = (agentId: string): string => `browser-request:${agentId}`;
export const openRequest = (agentId: string): OpenRequest | null => JSON.parse(getConfigValue(requestKey(agentId)) ?? 'null') as OpenRequest | null;

export function waitForOwner(s: AgentBrowser, reason: string): OpenRequest | undefined {
  const ctx = turnContext(s.agentId);
  if (!ctx?.turnNumber) return;
  const taskId = ctx.servedWork?.taskId ?? null;

  const req: OpenRequest = {
    id: randomUUID(), agentId: s.agentId, turn: ctx.turnNumber, reason: label(reason, 240), site: origin(s.active?.page.url() ?? ''),
    work: { taskId, runId: ctx.servedWork?.runId ?? null, rootKind: ctx.root?.kind ?? null, rootId: ctx.root?.id ?? null }
  };
  withUnit(() => {
    if (taskId && !holdOf(taskId)) {
      const reason = 'The browser waits for the owner: ' + req.reason;
      if (setHold(taskId, 'paused', reason, s.agentId).ok) req.hold = reason;
    }
    setConfigValue(requestKey(s.agentId), JSON.stringify(req));
  });
  changed();
  return req;
}
/** The task waits on the browser: its request is open, or its page came back and the agent has not looked yet. */
export const waitsOnBrowser = (agentId: string, taskId: string): boolean => openRequest(agentId)?.work.taskId === taskId || !!getDb().prepare(
  "SELECT 1 FROM messages WHERE agent_id = ? AND task_id = ? AND origin_intent = 'browser_return' AND served_by_turn IS NULL AND swept_at IS NULL").get(agentId, taskId);
function changed() {
  void import('../../gateway/ws.js').then(({ broadcast }) => broadcast({ type: 'activity:changed' })).catch(() => { });
}
async function wake(agentId: string) {
  const { engineMayWake } = await import('../agent-status.js');
  if (engineMayWake(agentId)) await (await import('../runtime.js')).getAgentRuntime().handleMessage(agentId, '');
}

const ENDED = {
  closed: 'The browser closed before Return. Tell the owner the page is gone. Check earlier effects before starting again.',
  returned: 'The owner gave the browser back. Read web_browse state first, then go on with that work. Do not repeat a submission or assume the sign-in worked.',
  chat: 'The owner wrote in chat and you took the browser back. Go on with that work if it is not finished; do not repeat a submission. If the owner is still needed, use hand_over again.',
  restarted: 'The Dojo restarted while the owner was asked, and the page is gone. Check whether it was submitted before you open it again.',
};
/** Ends the request; true when there was one. With `how`, the agent is told, in the work it stopped in. */
export function endRequest(agentId: string, how?: keyof typeof ENDED): boolean {
  const r = openRequest(agentId);
  if (!r) return false;
  withUnit(() => {
    getDb().prepare('DELETE FROM config WHERE key = ?').run(requestKey(agentId));
    if (r.work.taskId && r.hold && holdOf(r.work.taskId)?.reason === r.hold) clearHold(r.work.taskId, agentId);
    if (how) insertEngineEventIfAbsent({
      id: `browser-return:${r.id}`, agentId, originIntent: 'browser_return', work: r.work,
      content: `[SOURCE: AGENT NOTICE from Dojo browser] ${ENDED[how]} You had asked for: ${outsideSpan(r.reason)} (${outsideSpan(r.site)}).`
    });
  });
  changed();
  if (how && how !== 'restarted') void wake(agentId).catch(() => { /* the durable inbox owns delivery */ });
  return true;
}
// Boot only, before the inbox sweep. Keep the original event id, work and retry budget.
// Reclaim only interrupted, unanswered turns. An ordinary Stop or a delivered result stays final.
export function recoverBrowserRequests() {
  const db = getDb();
  const notice = '[SOURCE: AGENT NOTICE from Dojo browser] The Dojo restarted and the old page is gone. Check earlier effects before reopening it. ';
  db.prepare(`UPDATE messages SET served_by_turn=NULL,content=?||substr(content,instr(content,'You had asked for:'))
     WHERE origin_intent='browser_return' AND swept_at IS NULL AND id LIKE 'browser-return:%'
     AND (served_by_turn IS NULL OR EXISTS(SELECT 1 FROM turns t WHERE t.agent_id=messages.agent_id
       AND t.turn_number=messages.served_by_turn AND (t.ended_at IS NULL OR t.exit_reason='terminated')
       AND coalesce(t.answered,0)=0 AND t.answer_message_id IS NULL))`).run(notice);
  for (const { key } of db.prepare("SELECT key FROM config WHERE key GLOB 'browser-request:*'").all() as { key: string; }[]) {
    endRequest(key.slice('browser-request:'.length), 'restarted');
  }
}
