// The project manager's view, chosen by what the turn is about: its pinned memories, a short tail of its
// conversation, the file of the task an agent's message is about, and the present turn (its trigger and its own
// rows). Review reports and proof reads of other turns never come back: the board records what they decided.
import type { Message } from '@dojo/shared';
import { isPMAgent } from '../config/platform.js';
import { pinnedContextSection } from '../vault/retrieval.js';
import { turnContext as liveTurnContext } from '../agent/turn-context.js';
import { patienceBoundMs } from '../tracker/assignee-patience.js';
import { answeredThread, tiedTask } from '../work/done/who-decides.js';
import { workFile } from '../work/project-file.js';
import type { PromptTurnContext } from '../prompt/assembler.js';
import { boardAgentRows } from './store.js';
import { contextOverflowSince } from './compaction.js';

/** Which view the agent's context is built as: the PM's memory is its board; the rest are conversations. */
export function chosenView(agentId: string, turnContext?: PromptTurnContext): 'conversation' | 'board' | 'look' {
  return isPMAgent(agentId) ? 'board' : 'conversation';
}

export interface BoardViewParts { pinned: string; tail: Message[]; file: string; present: Message[]; room: number; rules?: string }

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
