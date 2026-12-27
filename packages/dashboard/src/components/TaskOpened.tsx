import { useEffect, useState } from 'react';
import type { AgentDetail, Task } from '@dojo/shared';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { formatDate } from '../lib/dates';
import { HOLD_WORDS, STATUS_WORDS } from '../lib/task-status';
import { Button, Question, Select } from './ui';

const DAY_NAMES_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const formatRepeat = (interval: number, unit: string, daysCSV: string | null = null): string => {
  if (unit === 'weekdays') {
    return interval === 1 ? 'Every weekday' : `Every ${interval} weekdays`;
  }
  if (unit === 'specific_days') {
    if (!daysCSV) return 'Every (no days selected)';
    const nums = daysCSV
      .split(',')
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
      .sort((a, b) => a - b);
    if (nums.length === 0) return 'Every (no days selected)';
    if (nums.length === 7) return 'Every day';
    if (nums.length === 5 && [1, 2, 3, 4, 5].every((n) => nums.includes(n))) return 'Every weekday';
    if (nums.length === 2 && nums.includes(0) && nums.includes(6)) return 'Every weekend';
    return `Every ${nums.map((n) => DAY_NAMES_SHORT[n]).join(', ')}`;
  }
  if (interval === 1) return `Every ${unit.replace(/s$/, '')}`;
  return `Every ${interval} ${unit}`;
};

/** How often a scheduled task runs, how many times it did, when next, and who made it. */
const scheduleWords = (task: Task): string => {
  if (!task.scheduleStatus || task.scheduleStatus === 'unscheduled') return '';
  const repeat = task.repeatInterval && task.repeatUnit && formatRepeat(task.repeatInterval, task.repeatUnit, task.repeatDaysOfWeek);
  const next = task.scheduleStatus === 'waiting' && !task.isPaused && task.nextRunAt && `Next: ${formatDate(task.nextRunAt)}`;
  return [repeat, task.runCount > 0 && `${task.runCount} ${task.runCount === 1 ? 'run' : 'runs'}`, next, task.madeBy].filter(Boolean).join('. ');
};

/** What the agent handed in, and the owner's yes or no to it, with his reason. */
export const TaskDecision = ({ task, onChanged, onUnsaved }: { task: Task; onChanged: () => void; onUnsaved?: (unsaved: boolean) => void }) => {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  if (task.status !== 'handed_in') return null;

  const decide = async (verdict: 'approve' | 'send_back') => {
    setBusy(true);
    const res = await api.decideTask(task.id, verdict, reason);
    if (res.ok) { onUnsaved?.(false); onChanged(); } else toast.error(res.error ?? 'That did not go through.');
    setBusy(false);
  };

  return (
    <div className="space-y-3">
      {task.handIn && (
        <div className="t-body whitespace-pre-wrap">
          <b className="t-field">{task.assignedToName ?? 'The agent'}, {task.handIn.outcome === 'finished' ? 'finished' : "can't be done"}:</b> {task.handIn.note}
          {task.handIn.proof.map((line, i) => <div key={i} className="t-desc mt-1">{i + 1}. {line}</div>)}
        </div>
      )}
      <input value={reason} onChange={(e) => { setReason(e.target.value); onUnsaved?.(e.target.value.trim() !== ''); }} placeholder="Reason, one line" aria-label="Reason for your decision" />
      <div className="flex flex-wrap gap-2">
        <Button kind="main" small disabled={busy || !reason.trim()} onClick={() => decide('approve')}>Approve</Button>
        <Button small disabled={busy || !reason.trim()} onClick={() => decide('send_back')}>Send back</Button>
      </div>
    </div>
  );
};

type Change = { status?: string; priority?: string; assignedTo?: string | null };

/** What stands under the title of an opened task card: the decision, the three things changed most, and the rest. */
export const TaskOpened = ({ task, agents, onDetails, onChanged }: {
  task: Task; agents: AgentDetail[]; onDetails: () => void; onChanged: () => void;
}) => {
  const toast = useToast();
  // What was picked shows at once; a refusal takes it back.
  const [picked, setPicked] = useState<Change>({});
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  useEffect(() => { setPicked({}); }, [task]);

  const act = async (call: Promise<{ ok: boolean; error?: string }>, refused: string) => {
    setBusy(true);
    const res = await call;
    setBusy(false);
    if (res.ok) return onChanged();
    setPicked({});
    toast.error(res.error || refused);
  };
  const change = (what: Change) => { setPicked(what); void act(api.updateTask(task.id, what), 'The change could not be saved.'); };

  const now = { status: task.hold ?? task.status, priority: task.priority, assignedTo: task.assignedTo, ...picked };
  const about = scheduleWords(task);

  return (
    <>
      {about && <p className="t-desc">{about}</p>}
      <TaskDecision task={task} onChanged={onChanged} />

      <div className="kcard__set">
        <label><span className="t-desc">Status</span>
          <Select plain aria-label="Status" disabled={busy} value={now.status} onChange={(e) => change({ status: e.target.value })}>
            <option value="on_deck">{STATUS_WORDS.on_deck}</option>
            <option value="in_progress">{STATUS_WORDS.in_progress}</option>
            <option value="paused">{HOLD_WORDS.paused}</option>
            <option value="blocked">{HOLD_WORDS.blocked}</option>
            {['handed_in', 'sent_back', 'fallen'].includes(task.status) && <option value={task.status} disabled>{STATUS_WORDS[task.status]}</option>}
            <option value="complete">{STATUS_WORDS.complete}</option>
            <option value="cancelled">{STATUS_WORDS.cancelled}</option>
          </Select>
        </label>
        <label><span className="t-desc">Priority</span>
          <Select plain aria-label="Priority" disabled={busy} value={now.priority} onChange={(e) => change({ priority: e.target.value })}>
            <option value="high">High</option>
            <option value="normal">Normal</option>
            <option value="low">Low</option>
          </Select>
        </label>
        <label><span className="t-desc">Agent</span>
          <Select plain aria-label="Agent" disabled={busy} value={now.assignedTo ?? ''} onChange={(e) => change({ assignedTo: e.target.value || null })}>
            <option value="">{task.assignedToGroup ? 'Squad' : 'Unassigned'}</option>
            {task.assignedTo && !agents.some((a) => a.id === task.assignedTo) && <option value={task.assignedTo}>{task.assigneeGone ? 'Ended agent' : task.assignedToName}</option>}
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </label>
      </div>

      {asking ? (
        <Question ask="Delete this task?" yes="Yes, delete" busy={busy} onCancel={() => setAsking(false)}
          onYes={() => { void act(api.deleteTask(task.id), 'The task could not be deleted.').then(() => setAsking(false)); }} />
      ) : (
        <div className="kcard__foot">
          <Button kind="word" small onClick={onDetails}>All details</Button>
          {task.repeatInterval && !task.isPaused && task.scheduleStatus === 'waiting' && (
            <Button kind="word" small disabled={busy} onClick={() => act(api.runTaskNow(task.id), 'It could not be started.')}>Run now</Button>
          )}
          {task.scheduleStatus === 'paused' && (
            <Button kind="word" small disabled={busy} onClick={() => act(api.resumeTask(task.id), 'It could not be resumed.')}>Resume</Button>
          )}
          <Button kind="danger" small onClick={() => setAsking(true)}>Delete</Button>
        </div>
      )}
    </>
  );
};
