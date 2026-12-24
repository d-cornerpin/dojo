import { useState } from 'react';
import type { AgentDetail, Task } from '@dojo/shared';
import { DORMANT_MS } from '@dojo/shared';
import { useEscape } from '../lib/escape';
import { formatDateShort, formatTimeSince, formatWhen, parseUtc } from '../lib/dates';
import { HOLD_WORDS, terminalOutcomeLabel } from '../lib/task-status';
import { TaskOpened } from './TaskOpened';
import { Icon } from './ui';

interface TaskCardProps {
  task: Task;
  agents: AgentDetail[];
  open: boolean;
  /** A click opens the card in place; a second one, or Escape, closes it. */
  onToggle: () => void;
  onDetails: () => void;
  onChanged: () => void;
  onDrag?: (dragging: boolean) => void;
}

/** What about a task needs a look, the most pressing first; red only when the work is blocked. */
const alertsOf = (task: Task): Array<{ words: string; red?: boolean }> => {
  const alerts: Array<{ words: string; red?: boolean }> = [];
  const until = task.pausedUntil ? ` until ${formatWhen(task.pausedUntil)}` : '';
  if (task.hold) alerts.push({ red: task.hold === 'blocked', words: `${HOLD_WORDS[task.hold]}${task.hold === 'paused' ? until : ''}${task.holdReason ? `: ${task.holdReason}` : ''}` });
  // A finished schedule also carries the pause flag.
  if (!task.hold && task.isPaused && task.scheduleStatus !== 'completed') alerts.push({ words: `Schedule paused${until}` });
  if (task.assigneeGone) alerts.push({ words: 'Agent no longer exists' });
  const movedAt = parseUtc(task.lastMovedAt);
  if (!task.hold && task.status === 'in_progress' && movedAt && Date.now() - movedAt.getTime() >= DORMANT_MS) alerts.push({ words: `No activity since ${formatDateShort(task.lastMovedAt)}` });
  return alerts;
};

export const TaskCard = ({ task, agents, open, onToggle, onDetails, onChanged, onDrag }: TaskCardProps) => {
  const [dragging, setDragging] = useState(false);
  useEscape(open, onToggle);

  const drag = (on: boolean) => { setDragging(on); onDrag?.(on); };
  const alerts = alertsOf(task);
  const working = task.status === 'in_progress' && agents.some((a) => a.id === task.assignedTo && a.status === 'working');
  const outcome = terminalOutcomeLabel(task.status);
  const who = task.assignedTo ? task.assignedToName ?? task.assignedTo : task.assignedToGroup ? 'Squad' : 'Unassigned';
  const waits = task.scheduleStatus === 'waiting' && task.nextRunAt;

  return (
    <article
      className={`card kcard ${open ? 'card--open' : ''}`}
      data-dragging={dragging}
      draggable={!open}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', task.id);
        e.dataTransfer.effectAllowed = 'move';
        // The browser gives up a drag whose page changes in the same moment.
        setTimeout(() => drag(true));
      }}
      onDragEnd={() => setTimeout(() => drag(false))}
      onClick={open ? undefined : onToggle}
    >
      <div className="kcard__top">
        <button type="button" className="kcard__title t-title" aria-expanded={open} onClick={(e) => { e.stopPropagation(); onToggle(); }}>{task.title}</button>
        {task.priority === 'high' && !open && <span role="img" aria-label="High priority" data-tip="High priority" className="kcard__flag"><Icon name="flag" small /></span>}
      </div>

      {(open ? alerts : alerts.slice(0, 1)).map(({ words, red }) => (
        <div key={words} className={`kcard__line t-desc ${red ? 'text-error-ink' : 'text-warn-ink'}`}>
          <Icon name="alert" small /><span className={open ? '' : 'truncate'} data-tip={words}>{words}</span>
        </div>
      ))}

      {open ? (
        <TaskOpened task={task} agents={agents} onDetails={onDetails} onChanged={onChanged} />
      ) : !alerts.length && (
        <div className="kcard__line t-desc">
          {working && <span className="dot dot--busy" role="img" aria-label="Working now" data-tip="Working now" />}
          <span className="truncate" data-tip={who}>{who}</span>
          <span className="kcard__when">
            {waits && task.repeatUnit && <Icon name="repeat" small />}
            {waits ? formatWhen(task.nextRunAt) : `${outcome ? `${outcome}, ` : ''}${formatTimeSince(task.completedAt ?? task.updatedAt)}`}
          </span>
        </div>
      )}
    </article>
  );
};
