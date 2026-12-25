import { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import type { Task, AgentDetail } from '@dojo/shared';
import * as api from '../lib/api';
import { formatDate, formatShortDateTime } from '../lib/dates';
import { useToast } from '../hooks/useToast';
import { TaskDecision } from './TaskOpened';
import { entryWords, statusWords, whoWords } from '../lib/task-status';
import { TaskRunHistory } from './TaskRunHistory';
import { TaskScheduleForm, scheduleBody, type ScheduleConfig } from './TaskScheduleForm';
import { Button, Dialog, Loading, Note } from './ui';

/** All details of a task: what its opened card does not say. */
export const TaskDetailPanel = ({
  task,
  agents,
  allTasks,
  onClose,
  onUpdate,
}: {
  task: Task;
  agents: AgentDetail[];
  allTasks: Task[];
  onClose: () => void;
  onUpdate: () => void;
}) => {
  const toast = useToast();
  const [noteInput, setNoteInput] = useState('');
  const [reasonTyped, setReasonTyped] = useState(false);
  const [scheduleChanged, setScheduleChanged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [logEntries, setLogEntries] = useState<api.TaskLogEntry[]>([]);
  const [logLoading, setLogLoading] = useState(false);

  // Load the structured audit log for this task.
  useEffect(() => {
    let cancelled = false;
    setLogLoading(true);
    api.getTaskLog(task.id, { limit: 50 }).then((res) => {
      if (cancelled) return;
      if (res.ok) setLogEntries(res.data);
      setLogLoading(false);
    });
    return () => { cancelled = true; };
  }, [task.id, task.updatedAt]);

  const handleAddNote = async () => {
    if (!noteInput.trim()) return;
    setSaving(true);
    // User observations go into task_log as entries, not the legacy tasks.notes column.
    const result = await api.addTaskObservation(task.id, noteInput.trim());
    if (result.ok) {
      setNoteInput((now) => (now === noteInput ? '' : now));
      // Refresh the task_log feed.
      const logRes = await api.getTaskLog(task.id, { limit: 50 });
      if (logRes.ok) setLogEntries(logRes.data);
      onUpdate();
    } else {
      toast.error(result.error ?? 'That did not go through.');
    }
    setSaving(false);
  };

  return (
    <Dialog title={task.title} size="wide" locked={saving} unsaved={noteInput.trim() !== '' || reasonTyped || scheduleChanged} onClose={onClose}>
        <div className="space-y-6">
          {task.status === 'complete' && <Link to={`/techniques/new?task=${task.id}`} className="btn btn--quiet btn--s">Save as technique</Link>}

          {/* Description */}
          {task.description && (
            <div>
              <h3 className="t-label mb-1.5">Description</h3>
              <p className="t-body text-ink-2 whitespace-pre-wrap">{task.description}</p>
            </div>
          )}

          {/* Goal, result and evidence: what a decider reads before deciding. */}
          {task.goal && (
            <div>
              <h3 className="t-label mb-1.5">Goal</h3>
              <p className="t-body text-ink whitespace-pre-wrap">{task.goal}</p>
            </div>
          )}
          {task.result && (
            <div>
              <h3 className="t-label mb-1.5">Result</h3>
              <p className="t-body text-ink whitespace-pre-wrap">{task.result}</p>
            </div>
          )}
          {task.evidence.length > 0 && (
            <div>
              <h3 className="t-label mb-1.5">Evidence</h3>
              <div className="space-y-1.5">
                {task.evidence.map(({ kind, ...rest }, i) => (
                  <p key={i} className="t-desc text-ink-2 whitespace-pre-wrap">
                    <b className="mr-2">{kind}</b>
                    {Object.entries(rest).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' / ') || '(no detail)'}
                  </p>
                ))}
              </div>
            </div>
          )}

          <TaskDecision task={task} onChanged={onUpdate} onUnsaved={setReasonTyped} />

          {/* Dependencies */}
          {task.dependsOn.length > 0 && (
            <div>
              <h3 className="t-label mb-1.5">Waits for</h3>
              <div className="space-y-1">
                {task.dependsOn.map((depId) => {
                  const depTask = allTasks.find(t => t.id === depId);
                  return (
                    <div key={depId} className="t-body text-ink-2">
                      {depTask ? `${depTask.title} (${statusWords(depTask.status)})` : 'A task not shown here'}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Schedule, editable */}
          <ScheduleEditor task={task} onUpdate={onUpdate} onUnsaved={setScheduleChanged} />

          {/* Run History */}
          {task.scheduleStatus && task.scheduleStatus !== 'unscheduled' && task.runCount > 0 && (
            <div>
              <h3 className="t-label mb-1.5">Past runs</h3>
              <TaskRunHistory taskId={task.id} />
            </div>
          )}

          {/* Meta */}
          <div className="t-desc text-ink-3 space-y-1">
            {task.stepNumber && (
              <div>Step {task.stepNumber}{task.totalSteps ? ` of ${task.totalSteps}` : ''}</div>
            )}
            <div>{task.madeBy}</div>
            {task.watch && <div>{task.watch}</div>}
            <div>Created: {formatDate(task.createdAt)}</div>
            <div>Updated: {formatDate(task.updatedAt)}</div>
            {task.completedAt && <div>Completed: {formatDate(task.completedAt)}</div>}
            {task.assignedTo && <Link to={`/agents/${task.assignedTo}`} className="link">Open agent</Link>}
          </div>

          {/* Activity log: task_log entries, newest first. */}
          <div>
            <h3 className="t-label mb-1.5">Activity</h3>
            {logLoading ? (
              <Loading />
            ) : logEntries.length === 0 ? (
              <div className="t-desc mt-1.5">Nothing yet.</div>
            ) : (
              <div className="mb-3 max-h-72 overflow-y-auto space-y-2">
                {logEntries.map((e) => {
                  const k = e.entryKind === 'reject' ? 'text-error-ink' : 'text-ink';
                  return (
                    <div key={e.id} className="t-desc text-ink-2 border-l-2 border-hair pl-2 break-words">
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <span className="text-ink-2">{formatDate(e.createdAt)}</span>
                        <span className="text-ink-2">{whoWords(e.fromEntity, (id) => agents.find((a) => a.id === id)?.name)}</span>
                        <span className={`font-medium ${k}`}>{entryWords(e.entryKind)}</span>
                        {e.fromStatus && e.toStatus && (
                          <span className="text-ink-2">{statusWords(e.fromStatus)} → {statusWords(e.toStatus)}</span>
                        )}
                      </div>
                      {e.actionTaken && <div className="text-ink-2 mt-0.5">{e.actionTaken}</div>}
                      {e.reason && <div className="text-ink-2 italic mt-0.5">reason: {e.reason}</div>}
                      {e.note && <div className="text-ink mt-1 whitespace-pre-wrap">{e.note}</div>}
                    </div>
                  );
                })}
              </div>
            )}
            <textarea
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder="Add a note..."
              aria-label="Add a note"
              rows={3}
              className="w-full resize-none"
            />
            <Button small onClick={handleAddNote} disabled={saving || !noteInput.trim()} className="mt-2">
              Add note
            </Button>
            {task.notes && (
              <details className="mt-3">
                <summary className="t-desc text-ink-2 cursor-pointer">Earlier notes</summary>
                <pre className="t-desc text-ink-2 whitespace-pre-wrap mt-2">{task.notes}</pre>
              </details>
            )}
          </div>
        </div>
    </Dialog>
  );
};

export const ScheduleEditor = ({ task, onUpdate, onUnsaved }: { task: Task; onUpdate: () => void; onUnsaved?: (unsaved: boolean) => void }) => {
  const [schedule, setSchedule] = useState<ScheduleConfig>({
    scheduledStart: task.scheduledStart,
    repeatInterval: task.repeatInterval,
    repeatUnit: task.repeatUnit,
    repeatEndType: task.repeatEndType ?? 'never',
    repeatEndValue: task.repeatEndValue ?? null,
    repeatDaysOfWeek: task.repeatDaysOfWeek ?? null,
    anchorTime: task.anchorTime ?? null,
  });
  const newest = useRef(schedule);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const handleChange = (config: ScheduleConfig) => {
    setSchedule(config);
    newest.current = config;
    setDirty(true);
    onUnsaved?.(true);
    setSaveError(null);
  };

  const handleSave = async () => {
    setSaving(true);
    const body = schedule.scheduledStart ? scheduleBody(schedule) : { scheduled_start: null };

    setSaveError(null);
    const res = await api.updateTask(task.id, body as Parameters<typeof api.updateTask>[1]);
    setSaving(false);
    if (!res.ok) {
      // The server refused the schedule: keep the owner's edit on screen and
      // show why, instead of discarding it and reloading the old one.
      setSaveError(res.error);
      return;
    }
    // A change made while the save ran is still unsaved.
    if (newest.current === schedule) {
      setDirty(false);
      onUnsaved?.(false);
    }
    onUpdate();
  };

  return (
    <div>
      <h3 className="t-label mb-1.5">Schedule</h3>
        <TaskScheduleForm value={schedule} onChange={handleChange} taskId={task.id} preview={dirty && !saveError} />

        {task.scheduleStatus && task.scheduleStatus !== 'unscheduled' && (
          <div className="mt-3 pt-3 border-t border-hair space-y-1 t-desc">
            {task.nextRunAt && (
              <div className="flex justify-between text-ink-2">
                <span>Next run</span>
                <span>{formatShortDateTime(task.nextRunAt)}</span>
              </div>
            )}
            <div className="flex justify-between text-ink-2">
              <span>Status</span>
              <span className="capitalize">
                {task.isPaused ? 'Paused' : task.scheduleStatus}
              </span>
            </div>
            <div className="flex justify-between text-ink-2">
              <span>Runs so far</span>
              <span>{task.runCount}</span>
            </div>
          </div>
        )}

        {dirty && (
          <>
            {saveError && <Note kind="error" className="mt-2 mb-3">{saveError}</Note>}
            <Button kind="main" busy={saving} onClick={handleSave} className="mt-3 w-full">Save schedule</Button>
          </>
        )}
    </div>
  );
};
