// The project manager's view, chosen by what the turn is about: its pinned memories, a short tail of its
// conversation, the file of the task an agent's message is about, and the present turn (its trigger and its own
// rows). Review reports and proof reads of other turns never come back: the board records what they decided.
// A look's view is here too: its rules, its page and its pinned memories, and nothing of the conversation.
import type { Message } from '@dojo/shared';
import { getOwnerName, isPMAgent } from '../config/platform.js';
import { pinnedContextSection } from '../vault/retrieval.js';
import { turnContext as liveTurnContext } from '../agent/turn-context.js';
import { patienceBoundMs } from '../tracker/assignee-patience.js';
import { answeredThread, tiedTask } from '../work/done/who-decides.js';
import { workFile } from '../work/project-file.js';
import type { PromptTurnContext } from '../prompt/assembler.js';
import { boardAgentRows } from './store.js';
import { contextOverflowSince } from './compaction.js';
import { onCall } from '../agent/v2/turn-address.js';
import { summariesInView } from './dag.js';
import { renderSummariesLane, truncateSummariesLane } from './summaries-lane.js';

/** Which view the agent's context is built as: the PM's memory is its board, a look's turn is its own page,
 *  a phone call's turn is the call itself, the rest are conversations. */
export function chosenView(agentId: string, turnContext?: PromptTurnContext): 'conversation' | 'board' | 'look' | 'call' {
  if (isPMAgent(agentId)) return 'board';
  if (turnContext?.engineIntent === 'look') return 'look';
  return onCall(agentId) ? 'call' : 'conversation';
}

export interface BoardViewParts { pinned: string; tail: Message[]; file: string; present: Message[]; room: number; rules?: string; summary?: string }

/** The parts in trim priority, kept longest first: the present turn, the file, the pinned memories, the tail. */
export function pmViewParts(
  agentId: string, turnContext: PromptTurnContext | undefined, contentBudget: number, block: number,
): BoardViewParts {
  const live = liveTurnContext(agentId);
  const trigger = turnContext?.engineEventKeepFullId ?? live?.triggerMessageId ?? null;
  const { tail, present } = boardAgentRows(agentId, block, live?.turnNumber ?? null, trigger);
  // For one patience bound after a forced pass the view fits half its budget, so the retry assembles a smaller one.
  const forced = contextOverflowSince(agentId, Date.now() - patienceBoundMs(agentId));
  const room = forced ? Math.floor(contentBudget / 2) : contentBudget;
  const thread = answeredThread(agentId) ?? turnContext?.counterparty?.threadId ?? null;
  const task = turnContext?.counterparty?.kind === 'agent' ? tiedTask(agentId, thread) : null;
  const file = task ? `The task this message is about, [${task}]:${workFile(task, Math.floor(room / 4))}` : '';
  return { pinned: pinnedContextSection(agentId).section, tail, file, present, room };
}

/** The rules a look sends with its page; a function because they name the owner. */
export const lookRules = (): string => {
  const owner = getOwnerName();
  return `[LOOKS: ${owner}'s switch lets you act on your own.] A look is your own time to think about ${owner}'s world. `
    + `It is not a message from ${owner}, and nothing you write here reaches them unless you raise it. `
    + `Below: what changed since your last look, and beside each change the older things it brings back, then a few older memories to look at again. `
    + `Judge them the way you judge anything that reaches you. `
    + `Nobody on this page is waiting on you: prepare a draft for anyone who should hear back, tell ${owner} what you would send, to whom and why, `
    + `and send it when ${owner} says so. On a look you write only to ${owner}, and not to others through a helper, a task or a promise either. `
    + `If nothing is worth doing, end with [no-reply].`;
};

/** A look's view: its rules, its pinned memories, and the rows of its own turn. The conversation's tail and the
 *  task's file are not part of a look; its room is the whole content budget. */
export function lookViewParts(
  agentId: string, turnContext: PromptTurnContext | undefined, contentBudget: number, block: number,
): BoardViewParts {
  const live = liveTurnContext(agentId);
  const trigger = turnContext?.engineEventKeepFullId ?? live?.triggerMessageId ?? null;
  const { present } = boardAgentRows(agentId, block, live?.turnNumber ?? null, trigger);
  return { pinned: pinnedContextSection(agentId).section, tail: [], file: '', present, room: contentBudget, rules: lookRules() };
}

/** A call's view: its rules, its pinned memories, the newest summary of everything else and the rows of this call.
 *  The other conversations stay stored, not in view. Async for the Project Only check the vault lane applies too. */
export async function callViewParts(
  agentId: string, turnContext: PromptTurnContext | undefined, contentBudget: number, block: number,
): Promise<BoardViewParts> {
  const live = liveTurnContext(agentId);
  const trigger = turnContext?.engineEventKeepFullId ?? live?.triggerMessageId ?? null;
  const { tail, present } = boardAgentRows(agentId, block, live?.turnNumber ?? null, trigger, live?.conversationId ?? null);
  // A Project Only turn sees no standing pins: the same rule the vault lane applies.
  const { turnSharing } = await import('../services/channel-safe-senders.js');
  const pinned = turnSharing(agentId)?.sharing_level === 'project_only' ? '' : pinnedContextSection(agentId).section;
  // The newest top-level note stands in for the other conversations, held to the share a task's file gets in the PM's view.
  const share = Math.floor(contentBudget / 4);
  const newest = summariesInView(agentId).at(-1);
  const render = newest ? renderSummariesLane([newest], agentId, share) : null;
  const kept = render ? truncateSummariesLane(render, share) : null;
  const summary = (kept?.messages ?? []).map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
  return {
    pinned, tail, file: '', present, room: contentBudget, summary,
    rules: 'This is a phone call. This view holds this call, your newest summary and your pinned memories. '
      + 'Your other conversations are stored: history_search or recall_recent_thread finds them when the caller asks.',
  };
}
