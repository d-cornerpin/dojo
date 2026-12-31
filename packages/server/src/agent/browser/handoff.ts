// The requests for the owner's hand, each a task of his (`work/owner-task.ts`). The browser's keeps under the same id what
// the page needs, there only while it waits; the Mac's is that task alone, so it outlives a restart and ends with its
// question or its agent. When one ends the agent is told once, in the work it stopped in.
import { getDb } from '../../db/connection.js';
import { withUnit } from '../../db/unit.js';
import { getConfigValue, setConfigValue } from '../../config/config-value.js';
import { insertEngineEventIfAbsent, type EngineEventWork } from '../../memory/message-store.js';
import { outsideSpan } from '../../tools/external-content.js';
import { turnContext } from '../turn-context.js';
import { OWNER_ID } from '../../work/done/record.js';
import { endOwnerTask, openOwnerTask } from '../../work/owner-task.js';
import { OWNER_TASK } from '../../work/store.js';
import type { AgentBrowser } from './session.js';
import { label, origin } from './observe.js';

export interface OpenRequest { id: string; agentId: string; turn: number; reason: string; site: string; work: EngineEventWork; }
const FROM_MAC = '[SOURCE: AGENT NOTICE from Dojo Mac]';
export const requestKey = (agentId: string): string => `browser-request:${agentId}`;
export const openRequest = (agentId: string): OpenRequest | null => JSON.parse(getConfigValue(requestKey(agentId)) ?? 'null') as OpenRequest | null;

export function waitForOwner(s: AgentBrowser, reason: string): OpenRequest | undefined {
  const ctx = turnContext(s.agentId);
  if (!ctx?.turnNumber) return;
  const taskId = ctx.servedWork?.taskId ?? null;

  const question = label(reason, 240);
  const req = withUnit((): OpenRequest => {
    const r = {
      id: openOwnerTask({ agentId: s.agentId, question, taskId, hand: 'browser' }).id, agentId: s.agentId, turn: ctx.turnNumber!, reason: question, site: origin(s.active?.page.url() ?? ''),
      work: { taskId, runId: ctx.servedWork?.runId ?? null, rootKind: ctx.root?.kind ?? null, rootId: ctx.root?.id ?? null }
    };
    setConfigValue(requestKey(s.agentId), JSON.stringify(r));
    return r;
  });
  changed();
  return req;
}
export interface MacRequest { id: string; agentId: string; reason: string; turn: number | null; taskId: string | null; messageId: string; rootKind: string | null; rootId: string | null }
/** The open requests for his hand on the Mac, whichever agent made them. */
export const macRequests = (): MacRequest[] => getDb().prepare(`SELECT w.id, w.agent_id AS agentId, w.title AS reason, w.origin_turn AS turn, w.parent_id AS taskId, w.root_id AS messageId, t.root_kind AS rootKind, t.root_id AS rootId
  FROM work w LEFT JOIN turns t ON t.agent_id = w.agent_id AND t.turn_number = w.origin_turn
  WHERE w.root_kind = '${OWNER_TASK}' AND w.intent = 'mac' AND w.state = 'open' ORDER BY w.opened_at, w.rowid`).all() as MacRequest[];

/** Asks for his hand on the Mac, in the place of what this agent asked there before. */
export function handMacOver(agentId: string, reason: string): void {
  withUnit(() => {
    for (const r of macRequests()) if (r.agentId === agentId) endOwnerTask(r.id, 'agent', agentId, 'asked again');
    openOwnerTask({ agentId, question: label(reason, 240), taskId: turnContext(agentId)?.servedWork?.taskId ?? null, hand: 'mac' });
  });
  changed();
}
const MAC_ENDED = { returned: 'The owner gave the Mac back.', taken: 'The main agent ended your hand-over of the Mac.', over: 'Your hand-over of the Mac is over.' };
/** One he handed back is his to have ended, so Activity says Done; any other end is the engine's, for its agent. */
function endHandOver(id: string, agentId: string, how: string | undefined, reason: string): void {
  endOwnerTask(id, how === 'returned' ? 'owner' : 'agent', how === 'returned' ? OWNER_ID : agentId, reason);
}
/** Ends the request. With `how`, its agent is called to go on. */
export function endMacRequest(r: MacRequest, how?: keyof typeof MAC_ENDED): void {
  withUnit(() => {
    endHandOver(r.id, r.agentId, how, 'the Mac request ended');
    if (how) insertEngineEventIfAbsent({
      id: `browser-return:${r.id}`, agentId: r.agentId, originIntent: 'browser_return',
      work: { taskId: r.taskId, runId: r.rootKind === 'occurrence' ? r.rootId : null, rootKind: r.rootKind, rootId: r.rootId },
      content: `${FROM_MAC} ${MAC_ENDED[how]} Read mac_control state first, then go on with that work. Check what was done before you repeat anything. You had asked for: ${outsideSpan(r.reason)}.`
    });
  });
  changed();
  if (how) void wake(r.agentId).catch(() => { /* the durable inbox owns delivery */ });
}
/** What the request lent him whose end this event tells; null for any other event. */
export const returnedHand = (eventId: string | null | undefined): 'Mac' | 'browser' | null => !eventId?.startsWith('browser-return:') ? null
  : getDb().prepare('SELECT intent FROM work WHERE id = ?').pluck().get(eventId.slice('browser-return:'.length)) === 'mac' ? 'Mac' : 'browser';
/** He pressed Return at the message that asked for his hand on the Mac. */
export function returnMac(messageId: string): boolean {
  const r = macRequests().find((q) => q.messageId === messageId);
  if (r) endMacRequest(r, 'returned');
  return !!r;
}

/** The task waits for his hand: its request is open, or it was returned and the agent has not looked yet. */
export const waitsForHand = (agentId: string, taskId: string): boolean => openRequest(agentId)?.work.taskId === taskId || macRequests().some((r) => r.agentId === agentId && r.taskId === taskId) || !!getDb().prepare(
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
    endHandOver(r.id, agentId, how, 'the browser request ended');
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
  db.prepare(`UPDATE messages SET served_by_turn=NULL,content=CASE WHEN content LIKE '${FROM_MAC}%' THEN content ELSE ?||substr(content,instr(content,'You had asked for:')) END
     WHERE origin_intent='browser_return' AND swept_at IS NULL AND id LIKE 'browser-return:%'
     AND (served_by_turn IS NULL OR EXISTS(SELECT 1 FROM turns t WHERE t.agent_id=messages.agent_id
       AND t.turn_number=messages.served_by_turn AND (t.ended_at IS NULL OR t.exit_reason='terminated')
       AND coalesce(t.answered,0)=0 AND t.answer_message_id IS NULL))`).run(notice);
  for (const { key } of db.prepare("SELECT key FROM config WHERE key GLOB 'browser-request:*'").all() as { key: string; }[]) {
    endRequest(key.slice('browser-request:'.length), 'restarted');
  }
}
