import { normalizeTaskStatus } from '../../../../tracker/task-status-words.js';

// Whether a status argument means the task is active or waiting (never a terminal or paused one).
export function isAdvancingStatusArg(rawStatus: unknown): boolean {
  const status = normalizeTaskStatus(rawStatus);
  return status === 'in_progress' || status === 'on_deck';
}
