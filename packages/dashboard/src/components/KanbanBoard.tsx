import { useRef, useState, type ReactNode } from 'react';
import type { AgentDetail, Task } from '@dojo/shared';
import { usePhone } from '../hooks/useViewport';
import { TaskCard } from './TaskCard';
import { columnKeyForStatus, COLUMN_WORDS, FINISHED_COLUMNS, LIVE_COLUMNS, type KanbanColumnKey } from '../lib/task-status';
import { Button, Row } from './ui';

/** A place a dragged card can be let go on: a column, or a word standing for a column out of sight. */
export const DropPlace = ({ column, className, onDrop, children }: {
  column: KanbanColumnKey; className: string; onDrop: (taskId: string, column: KanbanColumnKey) => void; children: ReactNode;
}) => {
  const [over, setOver] = useState(false);
  return (
    <div
      className={className}
      data-over={over}
      onDragEnter={() => setOver(true)}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const taskId = e.dataTransfer.getData('text/plain');
        if (taskId) onDrop(taskId, column);
      }}
    >
      {children}
    </div>
  );
};

// Per-column order: Open soonest-to-run first, Working and the waiting columns oldest first,
// Done latest-completed first, Closed newest first.
type Cmp = (a: Task, b: Task) => number;

const NULL_TAIL = '\uffff'; // any real ISO timestamp sorts BEFORE this string.
const asc = (av: string | null, bv: string | null): number => {
  const a = av ?? NULL_TAIL;
  const b = bv ?? NULL_TAIL;
  return a.localeCompare(b);
};
const desc = (av: string | null, bv: string | null): number => {
  const a = av ?? '';
  const b = bv ?? '';
  return b.localeCompare(a);
};

const SORT_BY_COLUMN: Record<KanbanColumnKey, Cmp> = {
  on_deck: (a, b) =>
    asc(a.nextRunAt, b.nextRunAt) ||
    asc(a.scheduledStart, b.scheduledStart) ||
    asc(a.createdAt, b.createdAt),
  in_progress: (a, b) => asc(a.updatedAt, b.updatedAt),
  handed_in: (a, b) => asc(a.updatedAt, b.updatedAt),
  sent_back: (a, b) => asc(a.updatedAt, b.updatedAt),
  complete: (a, b) => desc(a.completedAt, b.completedAt) || desc(a.updatedAt, b.updatedAt),
  fallen: (a, b) => desc(a.updatedAt, b.updatedAt),
};

interface KanbanBoardProps {
  columns: readonly KanbanColumnKey[];
  tasks: Task[];
  agents: AgentDetail[];
  openTaskId: string | null;
  onToggle: (taskId: string) => void;
  onDetails: () => void;
  onChanged: () => void;
  onMove: (taskId: string, column: KanbanColumnKey) => void;
  onDrag?: (dragging: boolean) => void;
  /** The server pages older finished tasks; their columns offer the page before. */
  onShowOlder?: () => void;
}

export const KanbanBoard = ({ columns, tasks, agents, openTaskId, onToggle, onDetails, onChanged, onMove, onDrag, onShowOlder }: KanbanBoardProps) => {
  const phone = usePhone();
  // Open on a phone at the start: where work is in progress or held, else the first group with tasks. The person's own folds win.
  const start = useRef<KanbanColumnKey[]>([]);
  const [folds, setFolds] = useState<Partial<Record<KanbanColumnKey, boolean>>>({});
  if (!start.current.length) start.current = [LIVE_COLUMNS, FINISHED_COLUMNS].flatMap((group) => {
    const having = (some: Task[]) => group.filter((column) => some.some((t) => columnKeyForStatus(t.status) === column));
    const busy = having(tasks.filter((t) => t.status === 'in_progress' || t.hold));
    return busy.length ? busy : having(tasks).slice(0, 1);
  });
  return <div className="kanban">
    {columns.map((column) => {
      const mine = tasks.filter((t) => columnKeyForStatus(t.status) === column).sort(SORT_BY_COLUMN[column]);
      const open = folds[column] ?? (start.current.includes(column) || mine.some((t) => t.id === openTaskId));
      return (
        <DropPlace key={column} column={column} className="kcol" onDrop={onMove}>
          {phone
            ? <Row title name={COLUMN_WORDS[column]} control={<span className="badge">{mine.length}</span>} open={open} onToggle={() => setFolds({ ...folds, [column]: !open })} />
            : <h3 className="kcol__title t-label"><span>{COLUMN_WORDS[column]}</span> {mine.length}</h3>}
          {/* Folded cards stay mounted, with whatever is typed in them. */}
          <div className="kcol__tasks" hidden={phone && !open}>
            {mine.map((task) => (
              <TaskCard key={task.id} task={task} agents={agents} open={task.id === openTaskId} onToggle={() => onToggle(task.id)}
                onDetails={onDetails} onChanged={onChanged} onDrag={onDrag} />
            ))}
            {onShowOlder && <Button small className="self-start" onClick={onShowOlder}>Show older</Button>}
          </div>
        </DropPlace>
      );
    })}
  </div>;
};
