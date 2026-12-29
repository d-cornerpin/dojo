// The nightly learning batches: what each holds and which one a running turn serves. A leaf (reads rows only), so the
// file door and the technique tools ask the same question.

import { getDb } from '../db/connection.js';
import { getOwnerName, isTrainerAgent } from '../config/platform.js';
import { turnContext } from '../agent/turn-context.js';

/** One thing a batch asks the Trainer to learn from: a task that finished well again and again, or a lesson. */
export interface LearningItem { kind: 'practice' | 'lesson'; taskId: string | null; text: string }

/** What the batch under that thread held; empty when no list of it was kept. */
export function learningItems(threadId: string): LearningItem[] {
  const items = getDb().prepare('SELECT items FROM technique_learning_batches WHERE thread_id = ?').pluck().get(threadId) as string | undefined;
  return items ? JSON.parse(items) as LearningItem[] : [];
}

/** The batch the Trainer's running turn serves, by its thread: the engine's own message, or a turn that works on the
 *  task the batch opened. Every other turn serves none, work another agent gives on that thread included. */
export function learningBatchOf(agentId: string): string | null {
  const turn = isTrainerAgent(agentId) ? turnContext(agentId) : undefined;
  if (!turn) return null;
  return getDb().prepare(`SELECT thread_id FROM technique_learning_batches WHERE thread_id IN (
      SELECT a2a_thread_id FROM messages WHERE id = ? AND source_agent_id = 'system'
      UNION SELECT a2a_thread_id FROM work WHERE id IN (?, ?) AND requester_id = 'system')`)
    .pluck().get(turn.triggerMessageId ?? null, turn.servedWork?.taskId ?? null, turn.servedJob) as string | undefined ?? null;
}

/** What a learned technique says of itself wherever its steps reach an agent; empty for every other technique. */
export const learnedNote = (learnedFrom: string | null): string => (learnedFrom
  ? ` The Dojo learned this technique from past work. It yields to ${getOwnerName()}'s words, standing rules (USER.md and the vault) and own techniques: where they differ, those come first.` : '');

/** The engine's "drafts only", for a turn that serves a learning batch. */
export function nightlyDraftsOnlyRefusal(agentId: string, verb: string): string | null {
  if (!learningBatchOf(agentId)) return null;
  return `Refused: ${verb} is not allowed on the nightly learning batch. Save new drafts only (save_technique with publish: false); the owner decides what is published or changed.`;
}
