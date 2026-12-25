// The Tracker's pieces as the page mounts them, and the ways a person reaches what is in them.
import { useState } from 'react';
import { fireEvent, screen } from '@testing-library/react';
import type { AgentDetail, Task } from '@dojo/shared';
import { TaskCard } from '../../components/TaskCard';
import { KanbanBoard } from '../../components/KanbanBoard';
import { FINISHED_COLUMNS, LIVE_COLUMNS, type KanbanColumnKey } from '../../lib/task-status';

const nothing = () => {};

/** One card that opens and closes as it does on the board. */
export const Card = ({ task, agents = [], startOpen = false, onChanged = nothing, onToggled = nothing }: {
  task: Task; agents?: AgentDetail[]; startOpen?: boolean; onChanged?: () => void; onToggled?: () => void;
}) => {
  const [open, setOpen] = useState(startOpen);
  return <TaskCard task={task} agents={agents} open={open} onToggle={() => { onToggled(); setOpen(!open); }} onDetails={nothing} onChanged={onChanged} />;
};

/** All six columns at once, so that one drop can go anywhere. */
const EVERY = [...LIVE_COLUMNS, ...FINISHED_COLUMNS];
export const Board = ({ tasks, columns = EVERY, onMove = nothing }: { tasks: Task[]; columns?: readonly KanbanColumnKey[]; onMove?: (taskId: string, column: KanbanColumnKey) => void }) => (
  <KanbanBoard columns={columns} tasks={tasks} agents={[]} openTaskId={null}
    onToggle={nothing} onDetails={nothing} onChanged={nothing} onMove={onMove} />
);

export const dropOnto = (column: string, taskId: string) =>
  fireEvent.drop(screen.getByText(column, { selector: '.kcol__title span' }).closest('.kcol')!, { dataTransfer: { getData: () => taskId } });

/** The project picker beside the page's title: its button's words are the project in view. */
export const projectPicker = () => document.querySelector<HTMLElement>('.phead [aria-haspopup="menu"]')!;
export const pickProject = (entry: string) => {
  fireEvent.click(projectPicker());
  fireEvent.click([...screen.getByRole('menu').querySelectorAll('button')].find((b) => b.textContent === entry)!);
};
