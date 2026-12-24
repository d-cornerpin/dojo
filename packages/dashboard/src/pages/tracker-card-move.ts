// Tracker: moving a card to another column. The card moves at once; if the server refuses, only
// THAT card goes back (other cards may have been updated by agents meanwhile) and the owner is told why.
// Sent back is the owner's decision and needs his reason: the card opens where he writes it.

import type { Dispatch, SetStateAction } from 'react';
import type { Task } from '@dojo/shared';
import * as api from '../lib/api';
import { columnKeyForStatus, type KanbanColumnKey } from '../lib/task-status';

export const cardMover = (
  tasks: Task[],
  setTasks: Dispatch<SetStateAction<Task[]>>,
  showError: (message: string) => void,
  askWhy: (taskId: string) => void,
) => async (taskId: string, column: KanbanColumnKey) => {
  const before = tasks.find((t) => t.id === taskId);
  if (!before || columnKeyForStatus(before.status) === column) return;
  if (column === 'sent_back') return before.status === 'handed_in' ? askWhy(taskId) : showError('Only a task that was handed in can be sent back.');
  // The owner's drop on Closed is his cancel (the server records it so); show that at once.
  const shown: Task['status'] = column === 'fallen' ? 'cancelled' : column;
  setTasks((prev) =>
    prev.map((t) => (t.id === taskId ? { ...t, status: shown, updatedAt: new Date().toISOString() } : t)),
  );

  const result = await api.updateTask(taskId, { status: column });
  if (!result.ok) {
    setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, status: before.status, updatedAt: before.updatedAt } : t)));
    showError(result.error ?? 'That move was not allowed.');
  }
};
