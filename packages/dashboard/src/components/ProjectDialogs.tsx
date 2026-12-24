import { useState } from 'react';
import type { AgentDetail } from '@dojo/shared';
import * as api from '../lib/api';
import { isEnterNotComposing } from '../lib/enter-key';
import { Button, Dialog, Field, Note, Select, Icon } from './ui';

interface NewTask {
  title: string;
  description: string;
  priority: string;
  assignedTo: string;
}

export const CreateProjectModal = ({
  onClose,
  onCreate,
  agents,
}: {
  onClose: () => void;
  onCreate: () => void;
  agents: AgentDetail[];
}) => {
  const activeAgents = agents.filter(a => a.status !== 'terminated' && a.agentType !== 'archived');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [level, setLevel] = useState(1);
  const [tasks, setTasks] = useState<NewTask[]>([]);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskAssignee, setTaskAssignee] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const addTask = () => {
    if (!taskTitle.trim()) return;
    setTasks([...tasks, { title: taskTitle.trim(), description: '', priority: 'normal', assignedTo: taskAssignee }]);
    setTaskTitle('');
  };

  const removeTask = (index: number) => {
    setTasks(tasks.filter((_, i) => i !== index));
  };

  const handleCreate = async () => {
    if (!title.trim()) return;
    setSaving(true);
    setError(null);

    const result = await api.createProject({
      title: title.trim(),
      description: description.trim() || undefined,
      level,
      tasks: tasks.length > 0
        ? tasks.map((t, i) => ({
            title: t.title,
            description: t.description || undefined,
            priority: t.priority,
            assignedTo: t.assignedTo || undefined,
            stepNumber: i + 1,
          }))
        : undefined,
    });

    if (result.ok) {
      onCreate();
      onClose();
    } else {
      setError(result.error);
    }
    setSaving(false);
  };

  return (
    <Dialog title="New project" size="wide" locked={saving} closeOnBackdrop={false} onClose={onClose}>
        {error && (
          <Note kind="error" className="mb-4">
            {error}
          </Note>
        )}

        <div className="space-y-4">
          <Field label="Title">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Project title"
              aria-label="Title"
            />
          </Field>

          <Field label="Description">
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional"
              aria-label="Description"
              rows={3}
              className="w-full resize-none"
            />
          </Field>

          <Field label="How complex">
            <Select value={level} onChange={(e) => setLevel(Number(e.target.value))} aria-label="How complex">
              <option value={1}>Simple</option>
              <option value={2}>Medium</option>
              <option value={3}>Complex</option>
            </Select>
          </Field>

          {/* Task builder */}
          <div>
            <label className="t-field block mb-1.5">Tasks</label>
            {tasks.length > 0 && (
              <div className="space-y-1 mb-2">
                {tasks.map((t, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="t-value text-ink-3 w-6">{i + 1}.</span>
                    <span className="t-body text-ink flex-1 min-w-0 break-words">{t.title}</span>
                    <Select value={t.assignedTo} onChange={(e) => {
                        const updated = [...tasks];
                        updated[i] = { ...t, assignedTo: e.target.value };
                        setTasks(updated);
                      }} aria-label="Assign to">
                      <option value="">Unassigned</option>
                      {activeAgents.map((a) => (
                        <option key={a.id} value={a.id}>{a.name}</option>
                      ))}
                    </Select>
                    <Button kind="icon" small tip={`Remove ${t.title}`} onClick={() => removeTask(i)}><Icon name="x" small /></Button>
                  </div>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <input
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                placeholder="Add a task..."
                onKeyDown={(e) => isEnterNotComposing(e) && addTask()}
                aria-label="New task title"
                className="flex-1 min-w-0"
              />
              <Select value={taskAssignee} onChange={(e) => setTaskAssignee(e.target.value)} aria-label="Assign the new task to" className="!w-auto max-w-[180px]">
                <option value="">Unassigned</option>
                {activeAgents.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </Select>
              <Button onClick={addTask} disabled={!taskTitle.trim()}>
                Add
              </Button>
            </div>
          </div>
        </div>

        <div className="flex gap-3 justify-end mt-6">
          <Button kind="word" onClick={onClose}>Cancel</Button>
          <Button kind="main" busy={saving} onClick={handleCreate} disabled={saving || !title.trim()}>Create project</Button>
        </div>
    </Dialog>
  );
};

export const CloseProjectModal = ({
  projectId,
  projectTitle,
  openTasks,
  onClose,
  onClosed,
}: {
  projectId: string;
  projectTitle: string;
  openTasks: string[];
  onClose: () => void;
  onClosed: () => void;
}) => {
  const [status, setStatus] = useState<'complete' | 'cancelled'>('cancelled');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClose = async () => {
    setSaving(true);
    setError(null);
    const result = await api.closeProject(projectId, { status, reason: reason.trim() });
    if (result.ok) {
      onClosed();
    } else {
      setError(result.error);
    }
    setSaving(false);
  };

  return (
    <Dialog title={`Close project: ${projectTitle}`} size="wide" locked={saving} closeOnBackdrop={false} onClose={onClose}>
        {error && (
          <Note kind="error" className="mb-4">{error}</Note>
        )}

        <div className="t-body text-ink-2 mb-4">
          This also closes its open tasks ({openTasks.length}{openTasks.length > 0 && `: ${openTasks.join(', ')}`}). Each one records who closed it and why.
        </div>

        <div className="space-y-4">
          <Field label="How it ended">
            <Select value={status} onChange={e => setStatus(e.target.value as 'complete' | 'cancelled')} aria-label="How it ended">
              <option value="cancelled">Cancelled: it is not going ahead</option>
              <option value="complete">Done: all the work was finished</option>
            </Select>
          </Field>

          <Field label="Reason" help="A few words are needed.">
            <textarea
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="Why it is being closed"
              aria-label="Reason"
              rows={3}
              className="w-full resize-none"
            />
          </Field>
        </div>

        <div className="flex gap-3 justify-end mt-6">
          <Button kind="word" onClick={onClose}>Cancel</Button>
          <Button kind="main" busy={saving} onClick={handleClose} disabled={saving || reason.trim().length < 4}>Close project</Button>
        </div>
    </Dialog>
  );
};
